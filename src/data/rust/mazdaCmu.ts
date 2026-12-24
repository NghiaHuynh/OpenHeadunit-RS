export const MAZDA_CARGO_TOML = `[package]
name = "ohu-mazda"
version.workspace = true
edition.workspace = true
license.workspace = true

[[bin]]
name = "ohu-mazda"
path = "src/main.rs"

[features]
default = ["openssl"]
openssl = []

[dependencies]
bytes.workspace = true
ohu-crypto = { path = "../ohu-crypto" }
ohu-media = { path = "../ohu-media" }
ohu-proto = { path = "../ohu-proto" }
ohu-transport = { path = "../ohu-transport" }
prost.workspace = true
tokio.workspace = true
`;

export const MAZDA_HANDSHAKE_RS = `//! Máy trạng thái bắt tay Android Auto (Version -> TLS -> Auth -> ServiceDiscovery -> ChannelOpen).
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
`;

export const MAZDA_GST_SINK_RS = `//! Đẩy trực tiếp H.264 Annex-B từ ohu-media vào bộ giải mã phần cứng VPU trên NXP i.MX6
//! thông qua tiến trình GStreamer (imxvpudec/imxv4l2sink hoặc vpudec/mfw_v4lsink).
//! Tự động khởi động lại pipeline nếu gặp lỗi BrokenPipe (ví dụ chuyển từ camera lùi về).

use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};

pub const CMU_WIDTH: u32 = 800;
pub const CMU_HEIGHT: u32 = 480;
pub const CMU_TARGET_FPS: u32 = 60;

pub fn has_gst_plugin(name: &str) -> bool {
    for bin in ["gst-inspect-1.0", "gst-inspect-0.10", "gst-inspect"] {
        if let Ok(st) = Command::new(bin)
            .arg(name)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
        {
            if st.success() {
                return true;
            }
        }
    }
    false
}

pub fn select_pipeline() -> (&'static str, String) {
    if has_gst_plugin("imxvpudec") && has_gst_plugin("imxv4l2sink") {
        (
            "gst-launch-1.0",
            "fdsrc fd=0 ! h264parse ! imxvpudec ! imxv4l2sink sync=false force-aspect-ratio=false".into(),
        )
    } else if has_gst_plugin("vpudec") && has_gst_plugin("mfw_v4lsink") {
        (
            "gst-launch",
            format!(
                "fdsrc fd=0 ! video/x-h264,width={CMU_WIDTH},height={CMU_HEIGHT},framerate={CMU_TARGET_FPS}/1 ! vpudec low-latency=true framedrop=true ! mfw_v4lsink sync=false"
            ),
        )
    } else {
        (
            "gst-launch-1.0",
            "fdsrc fd=0 ! h264parse ! fakesink sync=false".into(),
        )
    }
}

pub struct GStreamerVpuSink {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    pub bin: &'static str,
    pub pipeline: String,
    pub restarts: u32,
}

impl GStreamerVpuSink {
    pub fn start() -> std::io::Result<Self> {
        let (bin, pipeline) = select_pipeline();
        let mut sink = Self {
            child: None,
            stdin: None,
            bin,
            pipeline,
            restarts: 0,
        };
        sink.spawn_inner()?;
        Ok(sink)
    }

    fn spawn_inner(&mut self) -> std::io::Result<()> {
        let mut child = Command::new(self.bin)
            .arg("-q")
            .args(self.pipeline.split_whitespace())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()?;
        self.stdin = child.stdin.take();
        self.child = Some(child);
        Ok(())
    }

    /// Ghi 1 gói H.264 Annex-B (đã qua cổng SPS/PPS + IDR).
    /// Tự khởi động lại nếu pipe đứt; trả Ok(true) khi vừa restart để session xin lại IDR.
    pub fn write_h264(&mut self, annex_b: &[u8]) -> std::io::Result<bool> {
        if let Some(stdin) = self.stdin.as_mut() {
            if stdin.write_all(annex_b).is_ok() {
                return Ok(false);
            }
        }
        self.restart()?;
        if let Some(stdin) = self.stdin.as_mut() {
            stdin.write_all(annex_b)?;
        }
        Ok(true)
    }

    pub fn restart(&mut self) -> std::io::Result<()> {
        self.stop();
        self.restarts += 1;
        self.spawn_inner()
    }

    pub fn stop(&mut self) {
        self.stdin.take();
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for GStreamerVpuSink {
    fn drop(&mut self) {
        self.stop();
    }
}
`;

export const MAZDA_ALSA_SINK_RS = `//! Đầu ra âm thanh PCM cho Mazda Connect CMU150 qua ALSA (aplay).
//! Không cần header C libasound khi biên dịch chéo armv7, giảm tối đa lỗi toolchain.

use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};

pub struct AlsaAudioSink {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    sample_rate: u32,
    channels: u16,
}

impl AlsaAudioSink {
    pub fn start(sample_rate: u32, channels: u16, device: &str) -> std::io::Result<Self> {
        let mut child = Command::new("aplay")
            .args([
                "-q",
                "-D", device,
                "-t", "raw",
                "-f", "S16_LE",
                "-r", &sample_rate.to_string(),
                "-c", &channels.to_string(),
                "--buffer-time=45000", // 45ms ưu tiên mượt trên RAM 1GB
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let stdin = child.stdin.take();
        Ok(Self {
            child: Some(child),
            stdin,
            sample_rate,
            channels,
        })
    }

    pub fn write_pcm(&mut self, pcm: &[u8]) -> std::io::Result<()> {
        if pcm.is_empty() {
            return Ok(());
        }
        if let Some(stdin) = self.stdin.as_mut() {
            stdin.write_all(pcm)?;
        }
        Ok(())
    }

    pub fn format_label(&self) -> String {
        format!("{}Hz {}ch S16_LE", self.sample_rate, self.channels)
    }
}

impl Drop for AlsaAudioSink {
    fn drop(&mut self) {
        self.stdin.take();
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}
`;

export const MAZDA_INPUT_EVDEV_RS = `//! Ánh xạ sự kiện cảm ứng (800x480) và nút xoay Commander Knob từ Linux /dev/input/event*.
//! Định dạng chuẩn Linux struct input_event (32-bit ARMv7 = 16 bytes: sec, usec, type, code, value).

use std::fs::File;
use std::io::Read;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MazdaInputEvent {
    TouchDown { x: i32, y: i32 },
    TouchMove { x: i32, y: i32 },
    TouchUp { x: i32, y: i32 },
    CommanderKey(i32), // Ánh xạ sang mã phím Android KEYCODE_*
}

const EV_KEY: u16 = 0x01;
const EV_REL: u16 = 0x02;
const EV_ABS: u16 = 0x03;

const ABS_MT_POSITION_X: u16 = 0x35;
const ABS_MT_POSITION_Y: u16 = 0x36;
const BTN_TOUCH: u16 = 0x14A;
const REL_WHEEL: u16 = 0x08;

/// Đọc 1 struct input_event 16 byte trên kiến trúc ARMv7 32-bit (little-endian).
#[cfg(target_pointer_width = "32")]
pub fn read_raw_event(file: &mut File) -> std::io::Result<Option<(u16, u16, i32)>> {
    let mut buf = [0u8; 16];
    let n = file.read(&mut buf)?;
    if n < 16 {
        return Ok(None);
    }
    let ev_type = u16::from_le_bytes([buf[8], buf[9]]);
    let ev_code = u16::from_le_bytes([buf[10], buf[11]]);
    let ev_val = i32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]);
    Ok(Some((ev_type, ev_code, ev_val)))
}

#[cfg(target_pointer_width = "64")]
pub fn read_raw_event(file: &mut File) -> std::io::Result<Option<(u16, u16, i32)>> {
    let mut buf = [0u8; 24];
    let n = file.read(&mut buf)?;
    if n < 24 {
        return Ok(None);
    }
    let ev_type = u16::from_le_bytes([buf[16], buf[17]]);
    let ev_code = u16::from_le_bytes([buf[18], buf[19]]);
    let ev_val = i32::from_le_bytes([buf[20], buf[21], buf[22], buf[23]]);
    Ok(Some((ev_type, ev_code, ev_val)))
}

#[derive(Default)]
pub struct TouchMapper {
    pub last_x: i32,
    pub last_y: i32,
}

impl TouchMapper {
    /// Chuẩn hóa tọa độ thô từ panel cảm ứng sang đúng 800x480 và map phím Commander Knob.
    pub fn decode(&mut self, ev_type: u16, ev_code: u16, ev_val: i32) -> Option<MazdaInputEvent> {
        match ev_type {
            EV_ABS => {
                if ev_code == ABS_MT_POSITION_X {
                    self.last_x = ev_val.clamp(0, 800);
                } else if ev_code == ABS_MT_POSITION_Y {
                    self.last_y = ev_val.clamp(0, 480);
                }
                Some(MazdaInputEvent::TouchMove { x: self.last_x, y: self.last_y })
            }
            EV_KEY if ev_code == BTN_TOUCH => {
                if ev_val > 0 {
                    Some(MazdaInputEvent::TouchDown { x: self.last_x, y: self.last_y })
                } else {
                    Some(MazdaInputEvent::TouchUp { x: self.last_x, y: self.last_y })
                }
            }
            EV_REL if ev_code == REL_WHEEL => {
                // Xoay núm Commander -> DPAD_RIGHT (22) / DPAD_LEFT (21)
                Some(MazdaInputEvent::CommanderKey(if ev_val > 0 { 22 } else { 21 }))
            }
            EV_KEY if ev_val == 1 => {
                // Enter (28) -> DPAD_CENTER (23), Esc/Back (1) -> BACK (4), Home (102) -> HOME (3)
                let mapped = match ev_code {
                    28 => 23,
                    1 => 4,
                    102 => 3,
                    _ => return None,
                };
                Some(MazdaInputEvent::CommanderKey(mapped))
            }
            _ => None,
        }
    }
}
`;

export const MAZDA_MAIN_RS = `//! Daemon Rust hoàn chỉnh cho Mazda Connect CMU150 (Firmware 59.00.545 4A N).
//! Ghép trọn vẹn:
//!   - ohu-transport (TCP 5277 Wi-Fi / Headunit Server)
//!   - ohu-crypto    (TLS 1.2 non-blocking)
//!   - handshake.rs  (Version -> TLS -> Auth -> ServiceDiscovery 800x480@60 -> VideoFocus)
//!   - ohu-media     (Cổng lọc SPS/PPS + IDR + AudioRing lock-free 48kHz)
//!   - gst_sink.rs   (GStreamer VPU cứng i.MX6 + tự restart khi thoát camera lùi)
//!   - alsa_sink.rs  (aplay PCM 48kHz stereo, 0 phụ thuộc header C)
//!   - input_evdev.rs (Cảm ứng 800x480 & núm xoay Commander Knob)

mod alsa_sink;
mod gst_sink;
mod handshake;
mod input_evdev;

use alsa_sink::AlsaAudioSink;
use bytes::BytesMut;
use gst_sink::{has_gst_plugin, select_pipeline, GStreamerVpuSink, CMU_HEIGHT, CMU_TARGET_FPS, CMU_WIDTH};
use handshake::{HandshakeStage, MazdaHandshake};
use ohu_crypto::tls::ChannelCipher;
use ohu_media::session::{HeadunitSession, OutboundAction};
use ohu_media::video_sink::VideoCodec;
use ohu_proto::{try_decode_frame, FrameAssembler};
use ohu_transport::tcp::WirelessTcp;

fn read_available_mem_kb() -> Option<u64> {
    let meminfo = std::fs::read_to_string("/proc/meminfo").ok()?;
    for line in meminfo.lines() {
        if line.starts_with("MemAvailable:") || line.starts_with("MemFree:") {
            return line.split_whitespace().nth(1)?.parse::<u64>().ok();
        }
    }
    None
}

fn print_diagnostics() {
    let (bin, pipe) = select_pipeline();
    println!("OpenHeadunit RS — Mazda Connect CMU150 (armv7-unknown-linux-gnueabihf)");
    println!("Cấu hình mục tiêu: {CMU_WIDTH}x{CMU_HEIGHT}@{CMU_TARGET_FPS}fps (H.264) · Firmware 59.00.545 4A N");
    if let Some(kb) = read_available_mem_kb() {
        println!("RAM trống hiện tại: {:.1} MiB", kb as f64 / 1024.0);
    }
    println!(
        "Plugin VPU: imxvpudec={}, vpudec={}, mfw_v4lsink={}, imxv4l2sink={}",
        has_gst_plugin("imxvpudec"),
        has_gst_plugin("vpudec"),
        has_gst_plugin("mfw_v4lsink"),
        has_gst_plugin("imxv4l2sink"),
    );
    println!("Pipeline tự chọn: {bin} -q {pipe}");
}

async fn run_tcp_session<C: ChannelCipher>(addr: &str, mut cipher: C) -> Result<(), Box<dyn std::error::Error>> {
    println!("[OHU-MAZDA] Đang kết nối tới {addr}...");
    let mut tcp = WirelessTcp::connect_with_retry(addr, 5).await?;
    let mut hs = MazdaHandshake::default();
    let mut session = HeadunitSession::new(VideoCodec::H264);
    let mut asm = FrameAssembler::default();
    let mut video_sink = GStreamerVpuSink::start()?;
    let mut audio_sink = AlsaAudioSink::start(48_000, 2, "default").ok();

    if let Some(a) = audio_sink.as_ref() {
        println!("[OHU-MAZDA] Âm thanh ALSA sẵn sàng ({})", a.format_label());
    }

    // Bắt đầu bắt tay AAP v1.6
    let ver_req = hs.build_version_request();
    tcp.write_all(&ver_req).await?;

    let mut rx_buf = BytesMut::with_capacity(64 * 1024);
    let mut dec_buf = Vec::with_capacity(32 * 1024);
    let mut pcm_buf = vec![0u8; 3840]; // 20ms stereo 48kHz

    loop {
        let n = tcp.read_into(&mut rx_buf).await?;
        if n == 0 {
            println!("[OHU-MAZDA] Điện thoại đã ngắt kết nối.");
            break;
        }

        while let Some(raw) = try_decode_frame(&mut rx_buf)? {
            // 1. Giai đoạn bắt tay Control (Version -> TLS -> ServiceDiscovery)
            if hs.stage != HandshakeStage::Ready && raw.channel == ohu_proto::channel::CONTROL {
                if let Some((_ch, _flags, full)) = asm.push(raw)? {
                    let replies = hs.on_control_payload(&full, &mut cipher)?;
                    for pkt in replies {
                        tcp.write_all(&pkt).await?;
                    }
                }
                continue;
            }

            // 2. Giai đoạn chiếu thực tế (Video / Audio / Ping)
            let mut decoded_frame = raw;
            if decoded_frame.flags.is_encrypted() {
                dec_buf.clear();
                cipher.decrypt(&decoded_frame.payload, &mut dec_buf)?;
                decoded_frame.payload = bytes::Bytes::copy_from_slice(&dec_buf);
            }

            for action in session.handle_raw_frame(decoded_frame)? {
                match action {
                    OutboundAction::SendWireBytes(out) => tcp.write_all(&out).await?,
                    OutboundAction::VideoFrame(pkt) => {
                        let restarted = video_sink.write_h264(&pkt.annex_b)?;
                        if restarted {
                            let req = session.on_surface_recreated();
                            tcp.write_all(&req).await?;
                        }
                    }
                    OutboundAction::CodecConfigReady { .. } => {}
                    OutboundAction::RequestShutdown => return Ok(()),
                }
            }

            if let Some(a) = audio_sink.as_mut() {
                let got = session.audio_media.pop_pcm(&mut pcm_buf);
                if got > 0 {
                    let _ = a.write_pcm(&pcm_buf[..got]);
                }
            }
        }
    }

    Ok(())
}

#[tokio::main(flavor = "current_thread")] // 1 luồng sự kiện duy nhất -> tiết kiệm RAM trên i.MX6 1GB
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    print_diagnostics();

    if args.iter().any(|a| a == "--check" || a == "--diag") {
        return;
    }

    if let Some(pos) = args.iter().position(|a| a == "--addr") {
        let addr = args.get(pos + 1).map(|s| s.as_str()).unwrap_or("192.168.53.100:5277");
        #[cfg(feature = "openssl")]
        {
            match ohu_crypto::tls::OpenSslCipher::new_client() {
                Ok(cipher) => {
                    if let Err(e) = run_tcp_session(addr, cipher).await {
                        eprintln!("[OHU-MAZDA] Lỗi phiên: {e}");
                    }
                }
                Err(e) => eprintln!("[OHU-MAZDA] Không khởi tạo được OpenSSL: {e}"),
            }
        }
        #[cfg(not(feature = "openssl"))]
        {
            let _ = addr;
            eprintln!("[OHU-MAZDA] Lưu ý: build không bật OpenSSL; hãy dùng TLS backend openssl-sys.");
        }
        return;
    }

    println!("Cách dùng: ohu-mazda --check | ohu-mazda --addr <IP_DIEN_THOAI>:5277");
}
`;

export const MAZDA_BUILD_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

# Biên dịch chéo binary Rust siêu gọn cho Mazda Connect CMU150 (NXP i.MX6, ARMv7-A, NEON)
TARGET="armv7-unknown-linux-gnueabihf"
export RUSTFLAGS="-C target-cpu=cortex-a9 -C target-feature=+neon -C link-arg=-s"

if ! command -v cross >/dev/null 2>&1; then
  rustup target add "$TARGET"
  CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABIHF_LINKER=arm-linux-gnueabihf-gcc \\
    cargo build --release --target "$TARGET" -p ohu-mazda
else
  cross build --release --target "$TARGET" -p ohu-mazda
fi

OUT="target/$TARGET/release/ohu-mazda"
ls -lh "$OUT"
echo "Hoàn tất! Binary Linux ARMv7 nằm tại: $OUT"
`;

export const MAZDA_INSTALL_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

# Cài đặt an toàn binary ohu-mazda vào phân vùng dữ liệu bền vững trên Mazda Connect CMU150.
# KHÔNG ghi đè thư mục hệ thống /jci để giữ an toàn tuyệt đối cho firmware 59.00.545 4A N.

CMU_IP="\${1:-192.168.53.1}"
CMU_USER="\${2:-root}"
BIN_PATH="target/armv7-unknown-linux-gnueabihf/release/ohu-mazda"
REMOTE_DIR="/tmp/mnt/data_persist/dev/bin"

if [[ ! -f "$BIN_PATH" ]]; then
  echo "Chưa có binary $BIN_PATH — hãy chạy ./mazda/build-mazda-cmu.sh trước."
  exit 1
fi

ssh "$CMU_USER@$CMU_IP" "mkdir -p $REMOTE_DIR"
scp "$BIN_PATH" "$CMU_USER@$CMU_IP:$REMOTE_DIR/ohu-mazda"
ssh "$CMU_USER@$CMU_IP" "chmod +x $REMOTE_DIR/ohu-mazda && $REMOTE_DIR/ohu-mazda --check"
echo "Đã cài và chạy kiểm tra phần cứng thành công."
`;

export const MAZDA_GUIDE_MD = `# Báo cáo đánh giá & Hướng dẫn Mazda Connect CMU150 (59.00.545 4A N)

## 1. Phần cứng xác nhận từ ảnh thực tế
- **Hệ thống:** Mazda Connect thế hệ 1 (CMU150, JCI/Visteon)
- **Firmware:** \`59.00.545 4A N\` (Fail Safe \`59.00.545\`)
- **SoC:** NXP/Freescale i.MX6 (\`armv7-unknown-linux-gnueabihf\`, Cortex-A9 + NEON + VPU H.264)
- **RAM:** ~1 GB dùng chung · **Màn hình:** 800×480
- **OS:** Embedded Linux (KHÔNG phải Android, KHÔNG cài được APK)

## 2. Đánh giá thẳng thắn 3 phương án
| Tiêu chí | Hub USB chính hãng Mazda | Mazda AIO Tweaks (Linux) | Tự build \`ohu-mazda\` (Rust) |
| --- | --- | --- | --- |
| Mượt & ổn định | Rất cao (gốc hãng) | Khá | Tốt nếu hoàn tất kiểm thử VPU |
| Cần mở Serial UART (fw 59.00.545) | Không | Có | Có |
| Rủi ro lỗi/treo đầu | Rất thấp | Trung bình | Trung bình–Cao khi đang debug |
| Nút xoay Commander & Camera lùi | Đầy đủ gốc | Cần cấu hình | Đã viết ánh xạ \`evdev\`, cần test thực tế |
| Công sức tự làm | Rất thấp | Trung bình | Cao (cần Linux PC + debug trên xe) |

## 3. Hạng mục đã hoàn thiện & hạng mục cần kiểm thử trên xe thật
- **Đã viết đủ mã nguồn Rust:** Framing AAP zero-copy, cổng SPS/PPS + IDR, \`MazdaHandshake\` (800×480@60), \`GStreamerVpuSink\`, \`AlsaAudioSink\`, \`TouchMapper\` evdev, \`WirelessTcp\` và script biên dịch chéo.
- **Bắt buộc làm trên máy tính & xe thật trước khi chạy hằng ngày:**
  1. Biên dịch bằng \`cross\` hoặc \`arm-linux-gnueabihf-gcc\` và xác nhận \`cargo test --workspace\`.
  2. Mở SSH/autorun qua Serial UART trên firmware \`59.00.545\`.
  3. Nạp chứng chỉ client TLS hợp lệ cho Android Auto nếu điện thoại yêu cầu xác thực chặt.
  4. Kiểm tra thực tế \`gst-inspect\` (\`vpudec\` / \`imxvpudec\`), đường dẫn \`/dev/input/event*\` và thứ tự layer hiển thị JCI để không bị giao diện gốc đè lên hình chiếu.
`;

export const GITHUB_WORKFLOW_MAZDA_YML = `name: Build Mazda Connect ELF (ARMv7)

on:
  push:
    branches: [ main, master ]
    tags: [ 'v*' ]
  pull_request:
  workflow_dispatch:

jobs:
  test-host:
    name: Run Rust Unit Tests
    runs-on: ubuntu-latest
    steps:
      - name: Checkout source
        uses: actions/checkout@v4

      - name: Install protoc & OpenSSL deps
        run: sudo apt-get update && sudo apt-get install -y protobuf-compiler pkg-config libssl-dev perl make

      - name: Setup Rust toolchain
        uses: dtolnay/rust-toolchain@stable

      - name: Run workspace tests
        run: cargo test -p ohu-proto -p ohu-crypto -p ohu-media

  build-mazda-elf:
    name: Cross-compile ohu-mazda (armv7 ELF)
    runs-on: ubuntu-latest
    needs: test-host
    steps:
      - name: Checkout source
        uses: actions/checkout@v4

      - name: Install ARMv7 cross toolchain & protoc
        run: |
          sudo apt-get update
          sudo apt-get install -y \\
            protobuf-compiler \\
            gcc-arm-linux-gnueabihf \\
            g++-arm-linux-gnueabihf \\
            libc6-dev-armhf-cross \\
            pkg-config \\
            perl \\
            make

      - name: Setup Rust ARMv7 target
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: armv7-unknown-linux-gnueabihf

      - name: Build release ELF for NXP i.MX6 (Cortex-A9 + NEON)
        env:
          CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABIHF_LINKER: arm-linux-gnueabihf-gcc
          CC_armv7_unknown_linux_gnueabihf: arm-linux-gnueabihf-gcc
          CXX_armv7_unknown_linux_gnueabihf: arm-linux-gnueabihf-g++
          AR_armv7_unknown_linux_gnueabihf: arm-linux-gnueabihf-ar
          RUSTFLAGS: "-C target-cpu=cortex-a9 -C target-feature=+neon -C link-arg=-s"
        run: cargo build --release --target armv7-unknown-linux-gnueabihf -p ohu-mazda

      - name: Verify real ARMv7 ELF binary
        run: |
          BIN="target/armv7-unknown-linux-gnueabihf/release/ohu-mazda"
          ls -lh "$BIN"
          file "$BIN"
          sha256sum "$BIN" > "$BIN.sha256"

      - name: Upload ohu-mazda ELF artifact
        uses: actions/upload-artifact@v4
        with:
          name: ohu-mazda-armv7-elf
          path: |
            target/armv7-unknown-linux-gnueabihf/release/ohu-mazda
            target/armv7-unknown-linux-gnueabihf/release/ohu-mazda.sha256
          if-no-files-found: error
`;
