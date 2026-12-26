export const MEDIA_AUDIO_RING_RS = `//! Bộ đệm vòng lock-free SPSC cho PCM âm thanh (Media 48kHz stereo / Guidance 16kHz mono).
//! Tách luồng đọc I/O khỏi luồng phát real-time AAudio/AudioTrack để triệt tiêu khựng do GC.

use ringbuf::{
    traits::{Consumer, Observer, Producer, Split},
    HeapRb,
};

#[derive(Debug, Clone, Copy)]
pub struct AudioFormat {
    pub sample_rate: u32,
    pub channels: u16,
    pub bytes_per_sample: u16,
}

impl AudioFormat {
    pub const MEDIA_48K_STEREO: Self = Self {
        sample_rate: 48_000,
        channels: 2,
        bytes_per_sample: 2,
    };

    pub const GUIDANCE_16K_MONO: Self = Self {
        sample_rate: 16_000,
        channels: 1,
        bytes_per_sample: 2,
    };

    pub const fn bytes_per_ms(self) -> usize {
        (self.sample_rate as usize * self.channels as usize * self.bytes_per_sample as usize) / 1000
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct AudioStats {
    pub pushed_bytes: u64,
    pub dropped_bytes: u64,
    pub underrun_events: u64,
}

pub struct AudioRing {
    producer: ringbuf::HeapProd<u8>,
    consumer: ringbuf::HeapCons<u8>,
    capacity: usize,
    prebuffer_bytes: usize,
    primed: bool,
    pub stats: AudioStats,
}

impl AudioRing {
    /// Gợi ý: buffer_ms = 120ms, prebuffer_ms = 30ms giúp êm tiếng ngay cả trên Wi-Fi.
    pub fn for_format(fmt: AudioFormat, buffer_ms: usize, prebuffer_ms: usize) -> Self {
        let capacity = (fmt.bytes_per_ms() * buffer_ms).max(4096);
        let prebuffer_bytes = (fmt.bytes_per_ms() * prebuffer_ms).min(capacity / 2);
        let rb = HeapRb::<u8>::new(capacity);
        let (producer, consumer) = rb.split();
        Self {
            producer,
            consumer,
            capacity,
            prebuffer_bytes,
            primed: false,
            stats: AudioStats::default(),
        }
    }

    pub fn push_pcm(&mut self, pcm: &[u8]) -> usize {
        let written = self.producer.push_slice(pcm);
        self.stats.pushed_bytes += written as u64;
        if written < pcm.len() {
            self.stats.dropped_bytes += (pcm.len() - written) as u64;
        }
        if !self.primed && self.consumer.occupied_len() >= self.prebuffer_bytes {
            self.primed = true;
        }
        written
    }

    pub fn pop_pcm(&mut self, out: &mut [u8]) -> usize {
        if !self.primed {
            out.fill(0);
            return 0;
        }
        let read = self.consumer.pop_slice(out);
        if read < out.len() {
            out[read..].fill(0);
            self.stats.underrun_events += 1;
            if read == 0 {
                self.primed = false;
            }
        }
        read
    }

    pub fn occupied_len(&self) -> usize {
        self.consumer.occupied_len()
    }

    pub fn is_primed(&self) -> bool {
        self.primed
    }

    /// Đọc đúng đủ 1 period PCM (không chèn byte 0 giả khi chưa đủ mẫu),
    /// giúp ALSA aplay nhận luồng nhịp đều và tránh tiếng click/lẹt xẹt.
    pub fn pop_exact(&mut self, out: &mut [u8]) -> usize {
        if !self.primed || self.consumer.occupied_len() < out.len() {
            return 0;
        }
        self.consumer.pop_slice(out)
    }

    pub fn fill_ratio(&self) -> f32 {
        if self.capacity == 0 {
            return 0.0;
        }
        self.consumer.occupied_len() as f32 / self.capacity as f32
    }

    pub fn clear(&mut self) {
        self.consumer.clear();
        self.primed = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_prebuffer_before_playing() {
        let mut ring = AudioRing::for_format(AudioFormat::MEDIA_48K_STEREO, 120, 20);
        let mut out = vec![1u8; 512];
        assert_eq!(ring.pop_pcm(&mut out), 0);
        assert!(out.iter().all(|&b| b == 0));

        let payload = vec![0x42u8; AudioFormat::MEDIA_48K_STEREO.bytes_per_ms() * 25];
        ring.push_pcm(&payload);
        assert_eq!(ring.pop_pcm(&mut out), 512);
        assert!(out.iter().all(|&b| b == 0x42));
    }
}
`;

export const MEDIA_VIDEO_SINK_RS = `//! Phân loại, tách riêng SPS/PPS (csd-0/csd-1) và cổng chặn IDR cho H.264/HEVC.
//! Khắc phục trực tiếp nguyên nhân gây màn hình đen trên VPU Rockchip / MediaTek / Allwinner:
//!  1. Không đẩy P-frame vào decoder trước khi có đủ SPS + PPS + IDR đầu tiên.
//!  2. Tách riêng SPS và PPS để Kotlin nạp thẳng vào MediaFormat (csd-0 / csd-1).
//!  3. Lưu cache để phát lại tức thì khi Surface được tạo lại (ví dụ thoát camera lùi).

use bytes::{Bytes, BytesMut};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoCodec {
    H264,
    Hevc,
}

#[derive(Debug, Clone)]
pub struct VideoPacket {
    pub timestamp_us: u64,
    pub is_config: bool,
    pub is_keyframe: bool,
    pub annex_b: Bytes,
}

#[derive(Default)]
pub struct CodecConfigCache {
    pub sps: Option<Bytes>,
    pub pps: Option<Bytes>,
    pub vps: Option<Bytes>, // chỉ dùng cho HEVC
    pub awaiting_idr: bool,
    pub frames_received: u64,
    pub keyframes_received: u64,
    pub dropped_before_idr: u64,
}

impl CodecConfigCache {
    pub fn new() -> Self {
        Self {
            awaiting_idr: true,
            ..Default::default()
        }
    }

    /// Đã đủ dữ liệu cấu hình để khởi tạo MediaCodec (csd-0 / csd-1) an toàn chưa.
    pub fn has_h264_csd(&self) -> bool {
        self.sps.is_some() && self.pps.is_some()
    }

    /// Gọi khi Android bắn surfaceDestroyed / surfaceCreated (ví dụ chuyển từ camera lùi về).
    /// Bắt buộc chờ IDR mới để tránh màn hình đen hoặc vỡ khối màu.
    pub fn reset_for_surface_recreate(&mut self) {
        self.awaiting_idr = true;
    }

    /// Đưa một gói Annex-B vào cổng lọc. Trả Some(VideoPacket) chỉ khi an toàn để đẩy vào VPU.
    pub fn ingest_gated(&mut self, codec: VideoCodec, timestamp_us: u64, data: Bytes) -> Option<VideoPacket> {
        let normalized = ensure_annex_b_start_code(data);
        let mut is_config = false;
        let mut is_keyframe = false;

        for_each_annex_b_nal(&normalized, |nal| {
            if nal.is_empty() {
                return;
            }
            match codec {
                VideoCodec::H264 => match nal[0] & 0x1F {
                    7 => {
                        self.sps = Some(with_start_code(nal));
                        is_config = true;
                    }
                    8 => {
                        self.pps = Some(with_start_code(nal));
                        is_config = true;
                    }
                    5 => is_keyframe = true,
                    _ => {}
                },
                VideoCodec::Hevc => match (nal[0] >> 1) & 0x3F {
                    32 => {
                        self.vps = Some(with_start_code(nal));
                        is_config = true;
                    }
                    33 => {
                        self.sps = Some(with_start_code(nal));
                        is_config = true;
                    }
                    34 => {
                        self.pps = Some(with_start_code(nal));
                        is_config = true;
                    }
                    19 | 20 => is_keyframe = true,
                    _ => {}
                },
            }
        });

        self.frames_received += 1;
        if is_keyframe {
            self.keyframes_received += 1;
        }

        // Chặn mọi P-frame lẻ trước khi VPU nhận đủ SPS/PPS + IDR đầu tiên.
        if self.awaiting_idr {
            if is_keyframe && self.sps.is_some() && self.pps.is_some() {
                self.awaiting_idr = false;
            } else if !is_config {
                self.dropped_before_idr += 1;
                return None;
            }
        }

        Some(VideoPacket {
            timestamp_us,
            is_config,
            is_keyframe,
            annex_b: normalized,
        })
    }

    /// Tương thích ngược với các caller cũ không dùng cổng lọc.
    pub fn ingest(&mut self, codec: VideoCodec, timestamp_us: u64, data: Bytes) -> VideoPacket {
        let normalized = ensure_annex_b_start_code(data);
        let (is_config, is_keyframe) = match codec {
            VideoCodec::H264 => classify_h264(&normalized),
            VideoCodec::Hevc => classify_hevc(&normalized),
        };
        if is_config && codec == VideoCodec::H264 {
            for_each_annex_b_nal(&normalized, |nal| {
                if !nal.is_empty() {
                    match nal[0] & 0x1F {
                        7 => self.sps = Some(with_start_code(nal)),
                        8 => self.pps = Some(with_start_code(nal)),
                        _ => {}
                    }
                }
            });
        }
        if is_keyframe {
            self.keyframes_received += 1;
            self.awaiting_idr = false;
        }
        self.frames_received += 1;
        VideoPacket {
            timestamp_us,
            is_config,
            is_keyframe,
            annex_b: normalized,
        }
    }
}

fn with_start_code(nal: &[u8]) -> Bytes {
    let mut out = BytesMut::with_capacity(4 + nal.len());
    out.extend_from_slice(&[0, 0, 0, 1]);
    out.extend_from_slice(nal);
    out.freeze()
}

fn ensure_annex_b_start_code(data: Bytes) -> Bytes {
    if start_code_len(&data).is_some() {
        data
    } else {
        with_start_code(&data)
    }
}

/// Duyệt từng NAL trong gói Annex-B không cấp phát heap (0 Vec alloc mỗi khung hình).
pub fn for_each_annex_b_nal<'a>(data: &'a [u8], mut on_nal: impl FnMut(&'a [u8])) {
    let mut current_start: Option<usize> = None;
    let mut i = 0usize;
    while i + 3 <= data.len() {
        let sc_len = if i + 4 <= data.len() && data[i..i + 4] == [0, 0, 0, 1] {
            4
        } else if data[i..i + 3] == [0, 0, 1] {
            3
        } else {
            i += 1;
            continue;
        };
        if let Some(start) = current_start {
            if start < i {
                on_nal(&data[start..i]);
            }
        }
        current_start = Some(i + sc_len);
        i += sc_len;
    }
    if let Some(start) = current_start {
        if start < data.len() {
            on_nal(&data[start..]);
        }
    }
}

/// Tách một gói Annex-B có thể chứa ghép SPS + PPS + IDR thành từng NAL riêng.
pub fn split_annex_b_nals(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    for_each_annex_b_nal(data, |nal| out.push(nal));
    out
}

fn start_code_len(data: &[u8]) -> Option<usize> {
    if data.starts_with(&[0, 0, 0, 1]) {
        Some(4)
    } else if data.starts_with(&[0, 0, 1]) {
        Some(3)
    } else {
        None
    }
}

pub fn classify_h264(data: &[u8]) -> (bool, bool) {
    let Some(off) = start_code_len(data) else {
        return (false, false);
    };
    if off >= data.len() {
        return (false, false);
    }
    let nal = data[off] & 0x1F;
    (nal == 7 || nal == 8, nal == 5)
}

pub fn classify_hevc(data: &[u8]) -> (bool, bool) {
    let Some(off) = start_code_len(data) else {
        return (false, false);
    };
    if off >= data.len() {
        return (false, false);
    }
    let nal = (data[off] >> 1) & 0x3F;
    let is_config = matches!(nal, 32 | 33 | 34);
    let is_keyframe = matches!(nal, 19 | 20);
    (is_config, is_keyframe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_sps_pps_and_gates_until_idr() {
        let mut cache = CodecConfigCache::new();
        // P-frame đến trước -> phải bị chặn để không làm treo OMX decoder
        let p_frame = Bytes::from_static(&[0, 0, 0, 1, 0x41, 0x9A]);
        assert!(cache.ingest_gated(VideoCodec::H264, 1, p_frame).is_none());
        assert_eq!(cache.dropped_before_idr, 1);

        // Gói SPS + PPS gộp chung
        let csd = Bytes::from_static(&[0, 0, 0, 1, 0x67, 0x42, 0xE0, 0x1F, 0, 0, 0, 1, 0x68, 0xCE, 0x3C]);
        assert!(cache.ingest_gated(VideoCodec::H264, 2, csd).is_some());
        assert!(cache.has_h264_csd());

        // IDR mở cổng
        let idr = Bytes::from_static(&[0, 0, 0, 1, 0x65, 0x88, 0x84]);
        let pkt = cache.ingest_gated(VideoCodec::H264, 3, idr).expect("IDR opens gate");
        assert!(pkt.is_keyframe);
        assert!(!cache.awaiting_idr);
    }
}
`;

export const MEDIA_SESSION_RS = `//! Máy trạng thái phiên HeadunitSession gom framing, audio ring, video CSD/IDR gate & control.
//! Dùng chung trực tiếp giữa Android JNI (ohu-jni) và Linux/Raspberry Pi CLI (ohu-cli).

use crate::audio_ring::{AudioFormat, AudioRing};
use crate::video_sink::{CodecConfigCache, VideoCodec, VideoPacket};
use bytes::{Bytes, BytesMut};
use ohu_proto::{
    channel,
    message::{encode_protobuf_message, split_message_id, ControlMessageId, MediaMessageId},
    pb::{PingRequest, PingResponse, Pointer, TouchEvent, VideoFocusNotification},
    split_and_encode, FrameAssembler,
};
use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionState {
    Idle,
    Handshake,
    Active,
    Disconnected,
}

#[derive(Debug, Clone)]
pub enum OutboundAction {
    SendWireBytes(Bytes),
    CodecConfigReady { sps: Bytes, pps: Bytes },
    VideoFrame(VideoPacket),
    RequestShutdown,
}

pub struct HeadunitSession {
    pub state: SessionState,
    assembler: FrameAssembler,
    pub audio_media: AudioRing,
    pub audio_guidance: AudioRing,
    pub video_cache: CodecConfigCache,
    pub codec: VideoCodec,
    pending_video: VecDeque<VideoPacket>,
    queue_video: bool,
    last_sent_csd: bool,
    tx_scratch: BytesMut,
}

impl HeadunitSession {
    pub fn new(codec: VideoCodec) -> Self {
        Self {
            state: SessionState::Idle,
            assembler: FrameAssembler::default(),
            audio_media: AudioRing::for_format(AudioFormat::MEDIA_48K_STEREO, 140, 32),
            audio_guidance: AudioRing::for_format(AudioFormat::GUIDANCE_16K_MONO, 120, 20),
            video_cache: CodecConfigCache::new(),
            codec,
            pending_video: VecDeque::with_capacity(16),
            queue_video: true,
            last_sent_csd: false,
            tx_scratch: BytesMut::with_capacity(32 * 1024),
        }
    }

    /// Tắt hàng đợi pending_video cho daemon stream thẳng (như ohu-mazda) để tránh clone & giữ khung hình thừa.
    pub fn set_queue_video(&mut self, enabled: bool) {
        self.queue_video = enabled;
        if !enabled {
            self.pending_video.clear();
        }
    }

    pub fn cached_sps(&self) -> Option<&[u8]> {
        self.video_cache.sps.as_deref()
    }

    pub fn cached_pps(&self) -> Option<&[u8]> {
        self.video_cache.pps.as_deref()
    }

    /// Gọi ngay khi Android bắn surfaceDestroyed / surfaceCreated (ví dụ thoát camera lùi).
    /// Xóa hàng đợi frame cũ, bật lại cổng chặn IDR và trả về gói VideoFocus yêu cầu phone gửi keyframe mới.
    pub fn on_surface_recreated(&mut self) -> Bytes {
        self.pending_video.clear();
        self.video_cache.reset_for_surface_recreate();
        self.build_video_focus_request()
    }

    /// Đóng gói VideoFocusNotification(PROJECTED) buộc Android Auto phát ngay SPS/PPS + IDR.
    pub fn build_video_focus_request(&mut self) -> Bytes {
        let focus = VideoFocusNotification {
            focus: 1, // PROJECTED
            unsolicited: Some(true),
        };
        let encoded = encode_protobuf_message(MediaMessageId::VideoFocusNotification as u16, &focus);
        self.tx_scratch.clear();
        let _ = split_and_encode(channel::VIDEO, true, false, &encoded, 16_384, &mut self.tx_scratch);
        self.tx_scratch.split().freeze()
    }

    /// Rút gói video đã qua cổng lọc SPS/PPS + IDR để đẩy sang ResilientVideoDecoder.
    pub fn pop_video_frame(&mut self) -> Option<VideoPacket> {
        self.pending_video.pop_front()
    }

    /// Đưa từng raw frame đã giải mã từ transport vào phiên (tái sử dụng buffer \`actions\` để tránh cấp phát mỗi frame).
    pub fn handle_raw_frame_into(
        &mut self,
        raw: ohu_proto::RawFrame,
        actions: &mut Vec<OutboundAction>,
    ) -> Result<(), ohu_proto::CodecError> {
        actions.clear();
        let Some((ch, _flags, payload)) = self.assembler.push(raw)? else {
            return Ok(());
        };

        match ch {
            channel::CONTROL => self.handle_control(&payload, actions),
            channel::VIDEO => self.handle_video(payload, actions),
            channel::AUDIO_MEDIA => {
                if let Some((_id, body)) = split_message_id(&payload) {
                    let pcm = if body.len() > 8 { &body[8..] } else { body };
                    self.audio_media.push_pcm(pcm);
                }
            }
            channel::AUDIO_SPEECH | channel::AUDIO_SYSTEM => {
                if let Some((_id, body)) = split_message_id(&payload) {
                    let pcm = if body.len() > 8 { &body[8..] } else { body };
                    self.audio_guidance.push_pcm(pcm);
                }
            }
            _ => {}
        }

        Ok(())
    }

    /// Đưa từng raw frame đã giải mã từ transport vào phiên (tương thích caller cũ như ohu-jni).
    pub fn handle_raw_frame(
        &mut self,
        raw: ohu_proto::RawFrame,
    ) -> Result<Vec<OutboundAction>, ohu_proto::CodecError> {
        let mut actions = Vec::new();
        self.handle_raw_frame_into(raw, &mut actions)?;
        Ok(actions)
    }

    fn handle_control(&mut self, payload: &[u8], actions: &mut Vec<OutboundAction>) {
        let Some((msg_id, body)) = split_message_id(payload) else {
            return;
        };

        if msg_id == ControlMessageId::PingRequest as u16 {
            use prost::Message;
            if let Ok(req) = PingRequest::decode(body) {
                let resp = PingResponse {
                    timestamp: req.timestamp,
                    data: req.data,
                };
                let encoded = encode_protobuf_message(ControlMessageId::PingResponse as u16, &resp);
                self.tx_scratch.clear();
                if split_and_encode(channel::CONTROL, true, true, &encoded, 16_384, &mut self.tx_scratch).is_ok() {
                    actions.push(OutboundAction::SendWireBytes(self.tx_scratch.split().freeze()));
                }
            }
        } else if msg_id == ControlMessageId::ShutdownRequest as u16 {
            self.state = SessionState::Disconnected;
            actions.push(OutboundAction::RequestShutdown);
        }
    }

    fn handle_video(&mut self, payload: Bytes, actions: &mut Vec<OutboundAction>) {
        if payload.len() < 2 {
            return;
        }
        let msg_id = u16::from_be_bytes([payload[0], payload[1]]);
        let (ts, raw_nal) = if msg_id == MediaMessageId::MediaWithTimestamp as u16 && payload.len() > 10 {
            let t = u64::from_be_bytes(payload[2..10].try_into().unwrap());
            (t, payload.slice(10..))
        } else if msg_id == MediaMessageId::MediaData as u16 && payload.len() > 2 {
            (0, payload.slice(2..))
        } else {
            return;
        };

        if let Some(pkt) = self.video_cache.ingest_gated(self.codec, ts, raw_nal) {
            if !self.last_sent_csd && self.video_cache.has_h264_csd() {
                if let (Some(sps), Some(pps)) = (self.video_cache.sps.clone(), self.video_cache.pps.clone()) {
                    self.last_sent_csd = true;
                    actions.push(OutboundAction::CodecConfigReady { sps, pps });
                }
            }
            if self.queue_video {
                // Giữ hàng đợi nhỏ để ưu tiên độ trễ thấp khi VPU chậm tạm thời.
                if self.pending_video.len() >= 12 {
                    self.pending_video.clear();
                    self.video_cache.reset_for_surface_recreate();
                    actions.push(OutboundAction::SendWireBytes(self.build_video_focus_request()));
                    return;
                }
                self.pending_video.push_back(pkt.clone());
            }
            actions.push(OutboundAction::VideoFrame(pkt));
        }
    }

    /// Tạo gói cảm ứng Protobuf sẵn sàng đẩy xuống USB/Wi-Fi.
    pub fn build_touch_packet(&mut self, action: i32, x: i32, y: i32, pointer_id: i32) -> Bytes {
        let ev = TouchEvent {
            pointer_action: action,
            pointers: vec![Pointer { x, y, pointer_id }],
            action_index: Some(0),
        };
        let encoded = encode_protobuf_message(0x8001, &ev);
        self.tx_scratch.clear();
        let _ = split_and_encode(channel::INPUT, true, false, &encoded, 16_384, &mut self.tx_scratch);
        self.tx_scratch.split().freeze()
    }
}
`;
