//! Máy trạng thái bắt tay Android Auto (Version -> TLS -> Auth -> ServiceDiscovery -> ChannelOpen).
//! Cấu hình sẵn đúng thông số màn hình & âm thanh của Mazda Connect CMU150 (800x480@60, H.264).

use bytes::{Bytes, BytesMut};
use ohu_crypto::tls::ChannelCipher;
use ohu_proto::{
    channel,
    message::{encode_protobuf_message, split_message_id, ControlMessageId, MediaMessageId},
    pb::{AudioConfig, InputConfig, Service, ServiceDiscoveryResponse, VideoConfig, VideoFocusNotification},
    split_and_encode,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandshakeStage {
    AwaitingVersionResponse,
    TlsHandshake,
    AwaitingServiceDiscovery,
    Ready,
}

pub struct MazdaHandshake {
    pub stage: HandshakeStage,
    tx_buf: BytesMut,
    tls_out: Vec<u8>,
}

impl Default for MazdaHandshake {
    fn default() -> Self {
        Self {
            stage: HandshakeStage::AwaitingVersionResponse,
            tx_buf: BytesMut::with_capacity(16 * 1024),
            tls_out: Vec::with_capacity(16 * 1024),
        }
    }
}

impl MazdaHandshake {
    /// Bước 1: gửi VersionRequest (AAP v1.6) ngay khi vừa mở kết nối USB/TCP.
    pub fn build_version_request(&mut self) -> Bytes {
        let mut payload = [0u8; 6];
        payload[0..2].copy_from_slice(&(ControlMessageId::VersionRequest as u16).to_be_bytes());
        payload[2..4].copy_from_slice(&1u16.to_be_bytes()); // major
        payload[4..6].copy_from_slice(&6u16.to_be_bytes()); // minor
        self.tx_buf.clear();
        let _ = split_and_encode(channel::CONTROL, false, true, &payload, 16_384, &mut self.tx_buf);
        self.tx_buf.split().freeze()
    }

    /// Xử lý các bản tin Control trong giai đoạn bắt tay.
    /// Trả về danh sách gói wire AAP cần gửi lại điện thoại.
    pub fn on_control_payload<C: ChannelCipher>(
        &mut self,
        plaintext: &[u8],
        cipher: &mut C,
    ) -> Result<Vec<Bytes>, String> {
        let mut replies = Vec::new();
        let Some((msg_id, body)) = split_message_id(plaintext) else {
            return Ok(replies);
        };

        if msg_id == ControlMessageId::VersionResponse as u16 {
            self.stage = HandshakeStage::TlsHandshake;
            self.tls_out.clear();
            let done = cipher
                .handshake_step(&[], &mut self.tls_out)
                .map_err(|e| format!("TLS init error: {e}"))?;
            if !self.tls_out.is_empty() {
                replies.push(self.wrap_ssl_handshake(&self.tls_out.clone()));
            }
            if done {
                self.stage = HandshakeStage::AwaitingServiceDiscovery;
                replies.push(self.build_auth_complete());
            }
        } else if msg_id == ControlMessageId::SslHandshake as u16 {
            self.tls_out.clear();
            let done = cipher
                .handshake_step(body, &mut self.tls_out)
                .map_err(|e| format!("TLS step error: {e}"))?;
            if !self.tls_out.is_empty() {
                replies.push(self.wrap_ssl_handshake(&self.tls_out.clone()));
            }
            if done {
                self.stage = HandshakeStage::AwaitingServiceDiscovery;
                replies.push(self.build_auth_complete());
            }
        } else if msg_id == ControlMessageId::ServiceDiscoveryRequest as u16 {
            replies.push(self.build_service_discovery_response());
            self.stage = HandshakeStage::Ready;
        } else if msg_id == ControlMessageId::ChannelOpenRequest as u16 {
            // Chấp nhận mở kênh hợp lệ (status OK = 0).
            replies.push(self.build_channel_open_response(channel::CONTROL));
            if self.stage == HandshakeStage::Ready {
                replies.push(self.build_video_focus_projected());
            }
        }

        Ok(replies)
    }

    fn wrap_ssl_handshake(&mut self, data: &[u8]) -> Bytes {
        let mut msg = Vec::with_capacity(2 + data.len());
        msg.extend_from_slice(&(ControlMessageId::SslHandshake as u16).to_be_bytes());
        msg.extend_from_slice(data);
        self.tx_buf.clear();
        let _ = split_and_encode(channel::CONTROL, false, true, &msg, 16_384, &mut self.tx_buf);
        self.tx_buf.split().freeze()
    }

    fn build_auth_complete(&mut self) -> Bytes {
        // 0x0004 + status OK (0x08 0x00)
        let msg = [0x00, 0x04, 0x08, 0x00];
        self.tx_buf.clear();
        let _ = split_and_encode(channel::CONTROL, false, true, &msg, 16_384, &mut self.tx_buf);
        self.tx_buf.split().freeze()
    }

    fn build_service_discovery_response(&mut self) -> Bytes {
        let resp = ServiceDiscoveryResponse {
            head_unit_name: Some("Mazda Connect CMU150".into()),
            car_model: Some("Mazda".into()),
            car_year: Some("2017".into()),
            head_unit_make: Some("JCI".into()),
            head_unit_software_version: Some("59.00.545-rs".into()),
            services: vec![
                Service {
                    id: channel::VIDEO as i32,
                    video_config: Some(VideoConfig {
                        codec_resolution: 1, // 800x480
                        frame_rate: 1,       // 60fps
                        margin_width: Some(0),
                        margin_height: Some(0),
                        density: Some(140),
                        real_density: Some(140),
                    }),
                    audio_config: None,
                    input_config: None,
                },
                Service {
                    id: channel::AUDIO_MEDIA as i32,
                    video_config: None,
                    audio_config: Some(AudioConfig {
                        sample_rate: 48_000,
                        bit_depth: 16,
                        channel_count: 2,
                    }),
                    input_config: None,
                },
                Service {
                    id: channel::AUDIO_SPEECH as i32,
                    video_config: None,
                    audio_config: Some(AudioConfig {
                        sample_rate: 16_000,
                        bit_depth: 16,
                        channel_count: 1,
                    }),
                    input_config: None,
                },
                Service {
                    id: channel::INPUT as i32,
                    video_config: None,
                    audio_config: None,
                    input_config: Some(InputConfig {
                        // DPAD / Back / Home / Media / Rotary
                        keycodes_supported: vec![19, 20, 21, 22, 23, 3, 4, 85, 87, 88],
                        touch_width: Some(800),
                        touch_height: Some(480),
                    }),
                },
            ],
        };
        let encoded = encode_protobuf_message(ControlMessageId::ServiceDiscoveryResponse as u16, &resp);
        self.tx_buf.clear();
        let _ = split_and_encode(channel::CONTROL, true, true, &encoded, 16_384, &mut self.tx_buf);
        self.tx_buf.split().freeze()
    }

    fn build_channel_open_response(&mut self, ch: u8) -> Bytes {
        // 0x0008 + Status OK (0x08 0x00)
        let msg = [0x00, 0x08, 0x08, 0x00];
        self.tx_buf.clear();
        let _ = split_and_encode(ch, true, true, &msg, 16_384, &mut self.tx_buf);
        self.tx_buf.split().freeze()
    }

    fn build_video_focus_projected(&mut self) -> Bytes {
        let focus = VideoFocusNotification {
            focus: 1, // PROJECTED
            unsolicited: Some(true),
        };
        let encoded = encode_protobuf_message(MediaMessageId::VideoFocusNotification as u16, &focus);
        self.tx_buf.clear();
        let _ = split_and_encode(channel::VIDEO, true, false, &encoded, 16_384, &mut self.tx_buf);
        self.tx_buf.split().freeze()
    }
}
