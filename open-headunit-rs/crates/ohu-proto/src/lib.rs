//! Lõi giao thức Android Auto (AAP): kênh, framing zero-copy và thông điệp Protobuf.

pub mod frame;
pub mod message;

pub mod pb {
    include!(concat!(env!("OUT_DIR"), "/aap.control.rs"));
}

/// Các ID kênh mặc định trong phiên chiếu Android Auto.
pub mod channel {
    pub const CONTROL: u8 = 0;
    pub const INPUT: u8 = 1;
    pub const SENSOR: u8 = 2;
    pub const VIDEO: u8 = 3;
    pub const AUDIO_MEDIA: u8 = 4;
    pub const AUDIO_SPEECH: u8 = 5;
    pub const AUDIO_SYSTEM: u8 = 6;
    pub const MICROPHONE: u8 = 7;
    pub const BLUETOOTH: u8 = 8;
    pub const NAVIGATION: u8 = 9;
}

pub use frame::{
    encode_frame, split_and_encode, try_decode_frame, CodecError, FrameAssembler, FrameFlags,
    RawFrame, BASE_HEADER_LEN, MAX_FRAGMENT_PAYLOAD, MAX_PAYLOAD_LEN,
};
pub use message::{ControlMessageId, MediaMessageId};
