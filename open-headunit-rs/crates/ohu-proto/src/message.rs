//! Mã thông điệp AAP và hàm đóng/mở payload (2 byte big-endian message_id + protobuf).

use bytes::{BufMut, Bytes, BytesMut};
use prost::Message;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u16)]
pub enum ControlMessageId {
    VersionRequest = 0x0001,
    VersionResponse = 0x0002,
    SslHandshake = 0x0003,
    AuthComplete = 0x0004,
    ServiceDiscoveryRequest = 0x0005,
    ServiceDiscoveryResponse = 0x0006,
    ChannelOpenRequest = 0x0007,
    ChannelOpenResponse = 0x0008,
    PingRequest = 0x000B,
    PingResponse = 0x000C,
    NavFocusRequest = 0x000D,
    NavFocusResponse = 0x000E,
    ShutdownRequest = 0x000F,
    ShutdownResponse = 0x0010,
    AudioFocusRequest = 0x0012,
    AudioFocusNotification = 0x0013,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u16)]
pub enum MediaMessageId {
    MediaWithTimestamp = 0x0000,
    MediaData = 0x0001,
    SetupRequest = 0x8000,
    Start = 0x8001,
    Stop = 0x8002,
    SetupResponse = 0x8003,
    Ack = 0x8004,
    VideoFocusNotification = 0x8008,
}

pub fn split_message_id(payload: &[u8]) -> Option<(u16, &[u8])> {
    if payload.len() < 2 {
        return None;
    }
    let id = u16::from_be_bytes([payload[0], payload[1]]);
    Some((id, &payload[2..]))
}

pub fn encode_protobuf_message<M: Message>(msg_id: u16, msg: &M) -> Bytes {
    let mut buf = BytesMut::with_capacity(2 + msg.encoded_len());
    buf.put_u16(msg_id);
    msg.encode(&mut buf).expect("protobuf encode into BytesMut");
    buf.freeze()
}

pub fn encode_media_timestamp(timestamp_us: u64, data: &[u8]) -> Bytes {
    let mut buf = BytesMut::with_capacity(10 + data.len());
    buf.put_u16(MediaMessageId::MediaWithTimestamp as u16);
    buf.put_u64(timestamp_us);
    buf.extend_from_slice(data);
    buf.freeze()
}
