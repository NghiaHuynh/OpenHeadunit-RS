//! Phân loại, tách riêng SPS/PPS (csd-0/csd-1) và cổng chặn IDR cho H.264/HEVC.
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
