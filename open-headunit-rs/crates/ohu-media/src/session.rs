//! Máy trạng thái phiên HeadunitSession gom framing, audio ring, video CSD/IDR gate & control.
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

    /// Đưa từng raw frame đã giải mã từ transport vào phiên (tái sử dụng buffer `actions` để tránh cấp phát mỗi frame).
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
