//! Đọc/ghi & ghép mảnh frame AAP không sao chép payload bằng bytes::Bytes.

use bytes::{Buf, BufMut, Bytes, BytesMut};
use std::collections::HashMap;
use thiserror::Error;

pub const BASE_HEADER_LEN: usize = 4;
pub const EXTENDED_TOTAL_LEN_SIZE: usize = 4;
/// Kích thước mảnh tối đa chuẩn cho bulk USB / Wi-Fi (16 KiB).
pub const MAX_FRAGMENT_PAYLOAD: usize = 16 * 1024;
/// Chặn tấn công/lỗi bit khiến bộ nhớ cấp phát bùng nổ.
pub const MAX_PAYLOAD_LEN: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameFlags(pub u8);

impl FrameFlags {
    pub const FIRST: u8 = 0x01;
    pub const LAST: u8 = 0x02;
    pub const CONTROL: u8 = 0x04;
    pub const ENCRYPTED: u8 = 0x08;

    pub const fn single(encrypted: bool, control: bool) -> Self {
        let mut v = Self::FIRST | Self::LAST;
        if encrypted {
            v |= Self::ENCRYPTED;
        }
        if control {
            v |= Self::CONTROL;
        }
        Self(v)
    }

    pub fn is_first(self) -> bool {
        (self.0 & Self::FIRST) != 0
    }

    pub fn is_last(self) -> bool {
        (self.0 & Self::LAST) != 0
    }

    pub fn is_control(self) -> bool {
        (self.0 & Self::CONTROL) != 0
    }

    pub fn is_encrypted(self) -> bool {
        (self.0 & Self::ENCRYPTED) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawFrame {
    pub channel: u8,
    pub flags: FrameFlags,
    pub total_len: Option<u32>,
    pub payload: Bytes,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CodecError {
    #[error("Kích thước payload vượt ngưỡng an toàn: {0} bytes")]
    PayloadTooLarge(usize),
    #[error("Nhận mảnh giữa/cuối khi chưa có mảnh FIRST trên kênh {0}")]
    MissingFirstFragment(u8),
    #[error("Độ dài ghép thực tế ({got}) không khớp total_len ({expected}) trên kênh {channel}")]
    FragmentLengthMismatch {
        channel: u8,
        expected: usize,
        got: usize,
    },
}

/// Bóc tách 1 frame AAP từ BytesMut. Trả Ok(None) nếu chưa đủ dữ liệu trên luồng.
pub fn try_decode_frame(src: &mut BytesMut) -> Result<Option<RawFrame>, CodecError> {
    if src.len() < BASE_HEADER_LEN {
        return Ok(None);
    }

    let channel = src[0];
    let flags = FrameFlags(src[1]);
    let payload_len = u16::from_be_bytes([src[2], src[3]]) as usize;

    if payload_len > MAX_PAYLOAD_LEN {
        return Err(CodecError::PayloadTooLarge(payload_len));
    }

    let has_total_len = flags.is_first() && !flags.is_last();
    let header_len = if has_total_len {
        BASE_HEADER_LEN + EXTENDED_TOTAL_LEN_SIZE
    } else {
        BASE_HEADER_LEN
    };

    if src.len() < header_len + payload_len {
        src.reserve(header_len + payload_len - src.len());
        return Ok(None);
    }

    src.advance(BASE_HEADER_LEN);
    let total_len = if has_total_len {
        Some(src.get_u32())
    } else {
        None
    };

    // O(1) zero-copy slice view.
    let payload = src.split_to(payload_len).freeze();

    Ok(Some(RawFrame {
        channel,
        flags,
        total_len,
        payload,
    }))
}

/// Ghi 1 frame đơn vào buffer tái sử dụng.
pub fn encode_frame(
    channel: u8,
    flags: FrameFlags,
    total_len: Option<u32>,
    payload: &[u8],
    dst: &mut BytesMut,
) -> Result<(), CodecError> {
    if payload.len() > u16::MAX as usize {
        return Err(CodecError::PayloadTooLarge(payload.len()));
    }
    let extra = if total_len.is_some() { 4 } else { 0 };
    dst.reserve(BASE_HEADER_LEN + extra + payload.len());
    dst.put_u8(channel);
    dst.put_u8(flags.0);
    dst.put_u16(payload.len() as u16);
    if let Some(total) = total_len {
        dst.put_u32(total);
    }
    dst.extend_from_slice(payload);
    Ok(())
}

/// Tự động chia gói lớn thành nhiều mảnh AAP (tối đa max_frag byte/mảnh).
pub fn split_and_encode(
    channel: u8,
    encrypted: bool,
    control: bool,
    payload: &[u8],
    max_frag: usize,
    dst: &mut BytesMut,
) -> Result<usize, CodecError> {
    if payload.len() > MAX_PAYLOAD_LEN {
        return Err(CodecError::PayloadTooLarge(payload.len()));
    }
    let chunk_size = max_frag.clamp(64, MAX_FRAGMENT_PAYLOAD);
    if payload.len() <= chunk_size {
        encode_frame(
            channel,
            FrameFlags::single(encrypted, control),
            None,
            payload,
            dst,
        )?;
        return Ok(1);
    }

    let chunks: Vec<&[u8]> = payload.chunks(chunk_size).collect();
    let count = chunks.len();
    for (idx, chunk) in chunks.iter().enumerate() {
        let mut f = 0u8;
        if idx == 0 {
            f |= FrameFlags::FIRST;
        }
        if idx + 1 == count {
            f |= FrameFlags::LAST;
        }
        if control {
            f |= FrameFlags::CONTROL;
        }
        if encrypted {
            f |= FrameFlags::ENCRYPTED;
        }
        let total = if idx == 0 {
            Some(payload.len() as u32)
        } else {
            None
        };
        encode_frame(channel, FrameFlags(f), total, chunk, dst)?;
    }
    Ok(count)
}

#[derive(Default)]
struct ChannelState {
    buf: BytesMut,
    expected_total: usize,
}

/// Bộ ghép mảnh đa kênh song song (video + audio + control không giẫm nhau).
#[derive(Default)]
pub struct FrameAssembler {
    channels: HashMap<u8, ChannelState>,
}

impl FrameAssembler {
    pub fn push(&mut self, frame: RawFrame) -> Result<Option<(u8, FrameFlags, Bytes)>, CodecError> {
        if frame.flags.is_first() && frame.flags.is_last() {
            return Ok(Some((frame.channel, frame.flags, frame.payload)));
        }

        if frame.flags.is_first() {
            let total = frame.total_len.unwrap_or(0) as usize;
            if total > MAX_PAYLOAD_LEN {
                return Err(CodecError::PayloadTooLarge(total));
            }
            let entry = self.channels.entry(frame.channel).or_default();
            entry.buf.clear();
            entry.buf.reserve(total);
            entry.expected_total = total;
            entry.buf.extend_from_slice(&frame.payload);
            return Ok(None);
        }

        let Some(entry) = self.channels.get_mut(&frame.channel) else {
            return Err(CodecError::MissingFirstFragment(frame.channel));
        };
        let new_len = entry.buf.len() + frame.payload.len();
        if new_len > MAX_PAYLOAD_LEN {
            self.channels.remove(&frame.channel);
            return Err(CodecError::PayloadTooLarge(new_len));
        }
        entry.buf.extend_from_slice(&frame.payload);

        if frame.flags.is_last() {
            let expected = entry.expected_total;
            let got = entry.buf.len();
            if expected > 0 && got != expected {
                self.channels.remove(&frame.channel);
                return Err(CodecError::FragmentLengthMismatch {
                    channel: frame.channel,
                    expected,
                    got,
                });
            }
            let payload = entry.buf.split().freeze();
            self.channels.remove(&frame.channel);
            return Ok(Some((frame.channel, frame.flags, payload)));
        }

        Ok(None)
    }

    pub fn clear(&mut self) {
        self.channels.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_single_and_fragmented() {
        let mut wire = BytesMut::new();
        let big_idr: Vec<u8> = (0..40_000).map(|i| (i % 251) as u8).collect();
        let frags = split_and_encode(3, true, false, &big_idr, 16_384, &mut wire).unwrap();
        assert_eq!(frags, 3);

        let mut asm = FrameAssembler::default();
        let mut out = None;
        while let Some(frame) = try_decode_frame(&mut wire).unwrap() {
            if let Some(done) = asm.push(frame).unwrap() {
                out = Some(done);
            }
        }
        let (ch, _flags, data) = out.expect("reassembled frame");
        assert_eq!(ch, 3);
        assert_eq!(&data[..], &big_idr[..]);
    }

    #[test]
    fn rejects_orphan_continuation() {
        let mut asm = FrameAssembler::default();
        let bad = RawFrame {
            channel: 4,
            flags: FrameFlags(FrameFlags::LAST),
            total_len: None,
            payload: Bytes::from_static(b"oops"),
        };
        assert_eq!(asm.push(bad), Err(CodecError::MissingFirstFragment(4)));
    }
}
