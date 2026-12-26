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
//! Tối ưu chuyên biệt cho Mazda Connect CMU150 (800x480@60, RAM 1GB):
//!   - Mở rộng pipe kernel Linux lên 256 KiB (F_SETPIPE_SZ) tránh chặn khi burst IDR.
//!   - Ghi scatter-gather bằng IoSlice (write_vectored) để bơm lại SPS/PPS mà không copy buffer.
//!   - Tự khởi động lại khi đứt pipe (thoát camera lùi) kèm rate-limit chống fork-bomb.
//!   - Cho phép ghi đè pipeline/device bằng biến môi trường OHU_GST_BIN, OHU_GST_PIPELINE, OHU_V4L_DEV.

use std::io::{self, IoSlice, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

pub const CMU_WIDTH: u32 = 800;
pub const CMU_HEIGHT: u32 = 480;
pub const CMU_TARGET_FPS: u32 = 60;
pub const VPU_PIPE_BYTES: i32 = 256 * 1024;
const RESTART_COOLDOWN: Duration = Duration::from_millis(250);
const MAX_RESTARTS_IN_WINDOW: u32 = 6;
const RESTART_WINDOW: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct VpuPipelineSpec {
    pub bin: String,
    pub args: Vec<String>,
    pub uses_hw_vpu: bool,
    pub v4l_device: Option<String>,
}

impl VpuPipelineSpec {
    pub fn display_command(&self) -> String {
        format!("{} -q {}", self.bin, self.args.join(" "))
    }
}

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

pub fn probe_vpu_nodes() -> Vec<&'static str> {
    ["/dev/mxc_vpu", "/dev/video16", "/dev/video17", "/dev/video18"]
        .into_iter()
        .filter(|p| Path::new(p).exists())
        .collect()
}

fn detect_v4l_device() -> Option<String> {
    if let Ok(dev) = std::env::var("OHU_V4L_DEV") {
        let trimmed = dev.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    // Trên i.MX6 Mazda Connect, overlay video thường nằm ở /dev/video17 (hoặc /dev/video16).
    for candidate in ["/dev/video17", "/dev/video16"] {
        if Path::new(candidate).exists() {
            return Some(candidate.to_string());
        }
    }
    None
}

pub fn select_pipeline_spec() -> VpuPipelineSpec {
    let v4l_device = detect_v4l_device();

    // Cho phép tinh chỉnh trực tiếp trên xe mà không phải biên dịch lại binary.
    if let Ok(custom) = std::env::var("OHU_GST_PIPELINE") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            let bin = std::env::var("OHU_GST_BIN")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "gst-launch-1.0".into());
            let args = trimmed.split_whitespace().map(|s| s.to_string()).collect();
            return VpuPipelineSpec {
                bin,
                args,
                uses_hw_vpu: true,
                v4l_device,
            };
        }
    }

    if has_gst_plugin("imxvpudec") && has_gst_plugin("imxv4l2sink") {
        let mut args: Vec<String> = [
            "fdsrc",
            "fd=0",
            "is-live=true",
            "do-timestamp=false",
            "blocksize=16384",
            "!",
            "h264parse",
            "config-interval=-1",
            "!",
            "video/x-h264,stream-format=byte-stream,alignment=au",
            "!",
            "imxvpudec",
            "!",
            "imxv4l2sink",
            "sync=false",
            "qos=false",
            "enable-last-sample=false",
            "force-aspect-ratio=false",
            "overlay-top=0",
            "overlay-left=0",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        args.push(format!("overlay-width={CMU_WIDTH}"));
        args.push(format!("overlay-height={CMU_HEIGHT}"));
        if let Some(ref dev) = v4l_device {
            args.push(format!("device={dev}"));
        }
        VpuPipelineSpec {
            bin: "gst-launch-1.0".into(),
            args,
            uses_hw_vpu: true,
            v4l_device,
        }
    } else if has_gst_plugin("vpudec") && has_gst_plugin("mfw_v4lsink") {
        let mut args: Vec<String> = vec![
            "fdsrc".into(),
            "fd=0".into(),
            "is-live=true".into(),
            "blocksize=16384".into(),
            "!".into(),
            format!(
                "video/x-h264,width={CMU_WIDTH},height={CMU_HEIGHT},framerate={CMU_TARGET_FPS}/1"
            ),
            "!".into(),
            "vpudec".into(),
            "low-latency=true".into(),
            "framedrop=true".into(),
            "frame-plus=1".into(),
            "!".into(),
            "mfw_v4lsink".into(),
            "sync=false".into(),
            "qos=false".into(),
            "axis-top=0".into(),
            "axis-left=0".into(),
            format!("disp-width={CMU_WIDTH}"),
            format!("disp-height={CMU_HEIGHT}"),
        ];
        if let Some(ref dev) = v4l_device {
            args.push(format!("device={dev}"));
        }
        VpuPipelineSpec {
            bin: "gst-launch".into(),
            args,
            uses_hw_vpu: true,
            v4l_device,
        }
    } else {
        let fallback_bin = if Command::new("gst-launch-1.0")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
        {
            "gst-launch-1.0"
        } else {
            "gst-launch"
        };
        VpuPipelineSpec {
            bin: fallback_bin.into(),
            args: [
                "fdsrc",
                "fd=0",
                "blocksize=16384",
                "!",
                "h264parse",
                "!",
                "fakesink",
                "sync=false",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            uses_hw_vpu: false,
            v4l_device,
        }
    }
}

/// Tương thích hàm cũ cho phần diagnostics.
pub fn select_pipeline() -> (String, String) {
    let spec = select_pipeline_spec();
    (spec.bin, spec.args.join(" "))
}

#[cfg(target_os = "linux")]
fn enlarge_pipe_buffer(stdin: &ChildStdin, size_bytes: i32) {
    use std::os::unix::io::AsRawFd;
    const F_SETPIPE_SZ: i32 = 1031;
    extern "C" {
        fn fcntl(fd: i32, cmd: i32, arg: i32) -> i32;
    }
    // Bỏ qua an toàn nếu kernel cũ hoặc quyền giới hạn không cho tăng kích thước pipe.
    let _ = unsafe { fcntl(stdin.as_raw_fd(), F_SETPIPE_SZ, size_bytes) };
}

#[cfg(not(target_os = "linux"))]
fn enlarge_pipe_buffer(_stdin: &ChildStdin, _size_bytes: i32) {}

/// Ghi scatter-gather (SPS + PPS + khung hình H.264) trực tiếp vào pipe không tạo buffer nối mới.
fn write_csd_and_frame<'a>(
    stdin: &mut ChildStdin,
    sps: Option<&'a [u8]>,
    pps: Option<&'a [u8]>,
    annex_b: &'a [u8],
) -> io::Result<()> {
    let mut slices = [IoSlice::new(&[]), IoSlice::new(&[]), IoSlice::new(&[])];
    let mut count = 0usize;
    let mut total = 0usize;
    if let Some(s) = sps {
        if !s.is_empty() {
            slices[count] = IoSlice::new(s);
            count += 1;
            total += s.len();
        }
    }
    if let Some(p) = pps {
        if !p.is_empty() {
            slices[count] = IoSlice::new(p);
            count += 1;
            total += p.len();
        }
    }
    if !annex_b.is_empty() {
        slices[count] = IoSlice::new(annex_b);
        count += 1;
        total += annex_b.len();
    }
    if count == 0 {
        return Ok(());
    }
    if count == 1 {
        return stdin.write_all(&slices[0]);
    }
    let written = stdin.write_vectored(&slices[..count])?;
    if written == total {
        return Ok(());
    }
    if written == 0 {
        return Err(io::Error::new(io::ErrorKind::WriteZero, "pipe ghi 0 byte"));
    }
    // Xử lý phần còn lại nếu pipe kernel chỉ nhận một phần (tránh làm hỏng stream H.264).
    let mut skip = written;
    for part in [sps, pps, Some(annex_b)].into_iter().flatten() {
        if part.is_empty() {
            continue;
        }
        if skip >= part.len() {
            skip -= part.len();
            continue;
        }
        stdin.write_all(&part[skip..])?;
        skip = 0;
    }
    Ok(())
}

pub struct GStreamerVpuSink {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    pub spec: VpuPipelineSpec,
    pub restarts: u32,
    needs_csd: bool,
    window_start: Instant,
    window_restarts: u32,
    last_restart_at: Option<Instant>,
}

impl GStreamerVpuSink {
    pub fn start() -> io::Result<Self> {
        let spec = select_pipeline_spec();
        if !spec.uses_hw_vpu {
            eprintln!(
                "[OHU-VPU] Cảnh báo: không thấy imxvpudec/vpudec — đang chạy fallback fakesink."
            );
        }
        let mut sink = Self {
            child: None,
            stdin: None,
            spec,
            restarts: 0,
            needs_csd: true,
            window_start: Instant::now(),
            window_restarts: 0,
            last_restart_at: None,
        };
        sink.spawn_inner()?;
        Ok(sink)
    }

    fn spawn_inner(&mut self) -> io::Result<()> {
        let mut child = Command::new(&self.spec.bin)
            .arg("-q")
            .args(&self.spec.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()?;
        let stdin = child.stdin.take();
        if let Some(ref s) = stdin {
            enlarge_pipe_buffer(s, VPU_PIPE_BYTES);
        }
        self.stdin = stdin;
        self.child = Some(child);
        self.needs_csd = true;
        Ok(())
    }

    /// Ghi khung hình H.264 Annex-B không copy nối chuỗi.
    /// Khi mới khởi động hoặc vừa restart (ví dụ thoát camera lùi), tự bơm kèm SPS/PPS trước IDR.
    /// Trả \`Ok(true)\` nếu pipeline vừa restart để session gửi VideoFocus xin IDR mới.
    pub fn write_h264_with_csd<'a>(
        &mut self,
        sps: Option<&'a [u8]>,
        pps: Option<&'a [u8]>,
        annex_b: &'a [u8],
        is_keyframe: bool,
    ) -> io::Result<bool> {
        let send_csd = self.needs_csd && is_keyframe && sps.is_some() && pps.is_some();
        if let Some(stdin) = self.stdin.as_mut() {
            let res = if send_csd {
                write_csd_and_frame(stdin, sps, pps, annex_b)
            } else {
                stdin.write_all(annex_b)
            };
            if res.is_ok() {
                if send_csd {
                    self.needs_csd = false;
                }
                return Ok(false);
            }
        }

        // Chống vòng lặp restart liên tục làm quá tải RAM 1GB nếu VPU đang bị khóa.
        if !self.try_restart_rate_limited()? {
            return Ok(false);
        }
        if is_keyframe {
            if let Some(stdin) = self.stdin.as_mut() {
                write_csd_and_frame(stdin, sps, pps, annex_b)?;
                self.needs_csd = false;
            }
        }
        Ok(true)
    }

    fn try_restart_rate_limited(&mut self) -> io::Result<bool> {
        let now = Instant::now();
        if let Some(last) = self.last_restart_at {
            if now.duration_since(last) < RESTART_COOLDOWN {
                return Ok(false);
            }
        }
        if now.duration_since(self.window_start) > RESTART_WINDOW {
            self.window_start = now;
            self.window_restarts = 0;
        }
        if self.window_restarts >= MAX_RESTARTS_IN_WINDOW {
            return Err(io::Error::other(
                "VPU GStreamer restart quá nhiều lần trong 15s — tạm dừng để bảo vệ đầu xe.",
            ));
        }
        self.window_restarts += 1;
        self.last_restart_at = Some(now);
        self.restart()?;
        Ok(true)
    }

    pub fn restart(&mut self) -> io::Result<()> {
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
//! Tối ưu buffer/period riêng cho RAM 1GB & nhịp khung hình 60fps (~16ms):
//!   - buffer-time: 64ms (4 period) chịu được jitter Wi-Fi & tải JCI nền.
//!   - period-time: 16ms nhịp đều trùng với frame tick 60fps.
//!   - start-delay: 32ms (2 period prefill) giảm pop/click khi bắt đầu phát.
//! Cho phép tinh chỉnh qua env: OHU_ALSA_DEVICE, OHU_ALSA_BUFFER_US, OHU_ALSA_PERIOD_US, OHU_ALSA_START_DELAY_US.

use std::io::{self, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

const RESTART_COOLDOWN: Duration = Duration::from_millis(250);
const MAX_RESTARTS_IN_WINDOW: u32 = 5;
const RESTART_WINDOW: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct AlsaTuning {
    pub sample_rate: u32,
    pub channels: u16,
    pub device: String,
    pub buffer_time_us: u32,
    pub period_time_us: u32,
    pub start_delay_us: u32,
}

impl AlsaTuning {
    pub fn mazda_default() -> Self {
        let device = env_string("OHU_ALSA_DEVICE").unwrap_or_else(|| "default".into());
        let buffer_time_us = env_u32("OHU_ALSA_BUFFER_US").unwrap_or(64_000).clamp(24_000, 200_000);
        let default_period = (buffer_time_us / 4).clamp(8_000, 32_000);
        let period_time_us = env_u32("OHU_ALSA_PERIOD_US")
            .unwrap_or(default_period)
            .clamp(4_000, buffer_time_us / 2);
        let start_delay_us = env_u32("OHU_ALSA_START_DELAY_US")
            .unwrap_or((period_time_us * 2).min(buffer_time_us))
            .clamp(period_time_us, buffer_time_us);

        Self {
            sample_rate: 48_000,
            channels: 2,
            device,
            buffer_time_us,
            period_time_us,
            start_delay_us,
        }
    }

    pub fn bytes_per_period(&self) -> usize {
        let bytes_per_sec = self.sample_rate as usize * self.channels as usize * 2;
        ((bytes_per_sec * self.period_time_us as usize) / 1_000_000).max(512)
    }

    pub fn summary(&self) -> String {
        format!(
            "dev={} {}Hz {}ch S16_LE | buffer={}ms period={}ms prefill={}ms",
            self.device,
            self.sample_rate,
            self.channels,
            self.buffer_time_us / 1000,
            self.period_time_us / 1000,
            self.start_delay_us / 1000,
        )
    }
}

fn env_string(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn env_u32(key: &str) -> Option<u32> {
    env_string(key)?.parse::<u32>().ok()
}

pub fn probe_alsa_summary() -> String {
    let has_aplay = Command::new("aplay")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok();
    let pcm_nodes: usize = std::fs::read_dir("/dev/snd")
        .ok()
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("pcmC"))
                .count()
        })
        .unwrap_or(0);
    let dev_snd = Path::new("/dev/snd").exists();
    format!("aplay={has_aplay}, /dev/snd={dev_snd}, pcm_nodes={pcm_nodes}")
}

pub struct AlsaAudioSink {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    pub tuning: AlsaTuning,
    pub restarts: u32,
    window_start: Instant,
    window_restarts: u32,
    last_restart_at: Option<Instant>,
}

impl AlsaAudioSink {
    pub fn start(tuning: AlsaTuning) -> io::Result<Self> {
        let mut sink = Self {
            child: None,
            stdin: None,
            tuning,
            restarts: 0,
            window_start: Instant::now(),
            window_restarts: 0,
            last_restart_at: None,
        };
        sink.spawn_inner()?;
        Ok(sink)
    }

    fn spawn_inner(&mut self) -> io::Result<()> {
        let mut child = Command::new("aplay")
            .args([
                "-q",
                "-D",
                &self.tuning.device,
                "-t",
                "raw",
                "-f",
                "S16_LE",
                "-r",
                &self.tuning.sample_rate.to_string(),
                "-c",
                &self.tuning.channels.to_string(),
                &format!("--buffer-time={}", self.tuning.buffer_time_us),
                &format!("--period-time={}", self.tuning.period_time_us),
                &format!("--start-delay={}", self.tuning.start_delay_us),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        self.stdin = child.stdin.take();
        self.child = Some(child);
        Ok(())
    }

    /// Ghi 1 period PCM; tự khởi động lại nếu \`aplay\` bị đóng tạm thời (ví dụ chuyển từ cuộc gọi Bluetooth).
    pub fn write_pcm(&mut self, pcm: &[u8]) -> io::Result<()> {
        if pcm.is_empty() {
            return Ok(());
        }
        if let Some(stdin) = self.stdin.as_mut() {
            if stdin.write_all(pcm).is_ok() {
                return Ok(());
            }
        }
        if self.try_restart_rate_limited()? {
            if let Some(stdin) = self.stdin.as_mut() {
                stdin.write_all(pcm)?;
            }
        }
        Ok(())
    }

    fn try_restart_rate_limited(&mut self) -> io::Result<bool> {
        let now = Instant::now();
        if let Some(last) = self.last_restart_at {
            if now.duration_since(last) < RESTART_COOLDOWN {
                return Ok(false);
            }
        }
        if now.duration_since(self.window_start) > RESTART_WINDOW {
            self.window_start = now;
            self.window_restarts = 0;
        }
        if self.window_restarts >= MAX_RESTARTS_IN_WINDOW {
            return Ok(false);
        }
        self.window_restarts += 1;
        self.last_restart_at = Some(now);
        self.stop();
        self.restarts += 1;
        self.spawn_inner()?;
        Ok(true)
    }

    pub fn format_label(&self) -> String {
        self.tuning.summary()
    }

    pub fn stop(&mut self) {
        self.stdin.take();
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

impl Drop for AlsaAudioSink {
    fn drop(&mut self) {
        self.stop();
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

export const MAZDA_JCI_LAYER_RS = `//! Quản lý an toàn layer hiển thị JCI/framebuffer trên Mazda Connect CMU150 (NXP i.MX6).
//! Nguyên tắc an toàn:
//!   - KHÔNG bao giờ ghi đè thư mục hệ thống /jci hoặc kill tiến trình camera lùi.
//!   - Chỉ thay đổi alpha/color-key của i.MX6 framebuffer khi bật tường minh qua OHU_JCI_MODE.
//!   - Luôn tự khôi phục trạng thái hiển thị gốc trong Drop (khi thoát, rớt kết nối, Ctrl+C).
//!
//! Biến môi trường hỗ trợ:
//!   - OHU_JCI_MODE=overlay|alpha|colorkey|none  (mặc định: overlay — chỉ chẩn đoán & giữ nguyên fb)
//!   - OHU_JCI_FB_DEV=/dev/fb0                   (hoặc /dev/fb1 tùy cấu hình màn xe thực tế)
//!   - OHU_JCI_ALPHA=0..255                      (dùng khi mode=alpha; 0 = trong suốt hoàn toàn để lộ VPU)
//!   - OHU_JCI_COLORKEY=0x000000                 (dùng khi mode=colorkey; mã RGB hex)

use std::fs::{self, File, OpenOptions};
use std::path::Path;

#[derive(Debug, Clone)]
pub struct FbInfo {
    pub dev: String,
    pub name: String,
    pub virtual_size: String,
    pub bpp: String,
}

#[derive(Debug, Clone)]
pub struct JciDisplayProbe {
    pub framebuffers: Vec<FbInfo>,
    pub jci_processes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JciLayerMode {
    None,
    Overlay,
    GlobalAlpha { alpha: u8 },
    ColorKey { rgb: u32 },
}

impl JciLayerMode {
    pub fn from_env() -> Self {
        let mode = std::env::var("OHU_JCI_MODE")
            .unwrap_or_else(|_| "overlay".into())
            .trim()
            .to_ascii_lowercase();

        match mode.as_str() {
            "none" => Self::None,
            "alpha" => {
                let alpha = std::env::var("OHU_JCI_ALPHA")
                    .ok()
                    .and_then(|s| s.trim().parse::<u8>().ok())
                    .unwrap_or(0);
                Self::GlobalAlpha { alpha }
            }
            "colorkey" => {
                let raw = std::env::var("OHU_JCI_COLORKEY").unwrap_or_else(|_| "0x000000".into());
                let cleaned = raw.trim().trim_start_matches("0x").trim_start_matches("0X");
                let rgb = u32::from_str_radix(cleaned, 16).unwrap_or(0x000000);
                Self::ColorKey { rgb }
            }
            _ => Self::Overlay,
        }
    }

    pub fn label(&self) -> String {
        match *self {
            Self::None => "none (giữ nguyên framebuffer)".into(),
            Self::Overlay => "overlay (an toàn — để V4L2/VPU tự xuất layer)".into(),
            Self::GlobalAlpha { alpha } => format!("alpha (MXCFB_SET_GBL_ALPHA alpha={alpha})"),
            Self::ColorKey { rgb } => format!("colorkey (MXCFB_SET_CLR_KEY rgb=0x{rgb:06X})"),
        }
    }
}

pub fn probe_jci_display() -> JciDisplayProbe {
    let mut framebuffers = Vec::new();
    for idx in 0..=2 {
        let dev = format!("/dev/fb{idx}");
        let sys = format!("/sys/class/graphics/fb{idx}");
        if !Path::new(&dev).exists() && !Path::new(&sys).exists() {
            continue;
        }
        let read_attr = |attr: &str| -> String {
            fs::read_to_string(format!("{sys}/{attr}"))
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| "?".into())
        };
        framebuffers.push(FbInfo {
            dev,
            name: read_attr("name"),
            virtual_size: read_attr("virtual_size"),
            bpp: read_attr("bits_per_pixel"),
        });
    }

    let mut jci_processes = Vec::new();
    if let Ok(entries) = fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let pid = name.to_string_lossy();
            if !pid.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let comm_path = entry.path().join("comm");
            if let Ok(comm) = fs::read_to_string(comm_path) {
                let c = comm.trim();
                let lower = c.to_ascii_lowercase();
                if lower.contains("jci")
                    || lower.contains("opera")
                    || lower.contains("rvc")
                    || lower.contains("camera")
                {
                    jci_processes.push(format!("{c}({pid})"));
                }
            }
        }
    }
    jci_processes.sort();
    jci_processes.truncate(10);

    JciDisplayProbe {
        framebuffers,
        jci_processes,
    }
}

#[cfg(target_os = "linux")]
mod mxcfb {
    use std::fs::File;
    use std::io;
    use std::os::unix::io::AsRawFd;

    // Định nghĩa chuẩn từ <linux/mxcfb.h> trên kernel NXP i.MX6:
    //   _IOW('F', 0x21, struct mxcfb_gbl_alpha)  -> 0x40084621
    //   _IOW('F', 0x22, struct mxcfb_color_key)  -> 0x40084622
    const MXCFB_SET_GBL_ALPHA: usize = 0x4008_4621;
    const MXCFB_SET_CLR_KEY: usize = 0x4008_4622;

    #[repr(C)]
    struct MxcFbGblAlpha {
        enable: i32,
        alpha: i32,
    }

    #[repr(C)]
    struct MxcFbColorKey {
        enable: i32,
        color_key: u32,
    }

    extern "C" {
        fn ioctl(fd: i32, request: usize, ...) -> i32;
    }

    pub fn set_global_alpha(file: &File, enable: bool, alpha: u8) -> io::Result<()> {
        let param = MxcFbGblAlpha {
            enable: i32::from(enable),
            alpha: i32::from(alpha),
        };
        let rc = unsafe {
            ioctl(
                file.as_raw_fd(),
                MXCFB_SET_GBL_ALPHA,
                &param as *const MxcFbGblAlpha,
            )
        };
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub fn set_color_key(file: &File, enable: bool, rgb: u32) -> io::Result<()> {
        let param = MxcFbColorKey {
            enable: i32::from(enable),
            color_key: rgb & 0x00FF_FFFF,
        };
        let rc = unsafe {
            ioctl(
                file.as_raw_fd(),
                MXCFB_SET_CLR_KEY,
                &param as *const MxcFbColorKey,
            )
        };
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod mxcfb {
    use std::fs::File;
    use std::io;

    pub fn set_global_alpha(_file: &File, _enable: bool, _alpha: u8) -> io::Result<()> {
        Err(io::Error::other("mxcfb chỉ hỗ trợ trên Linux i.MX6"))
    }

    pub fn set_color_key(_file: &File, _enable: bool, _rgb: u32) -> io::Result<()> {
        Err(io::Error::other("mxcfb chỉ hỗ trợ trên Linux i.MX6"))
    }
}

/// Guard RAII đảm bảo mọi thay đổi alpha / color-key trên framebuffer JCI
/// đều tự động trả về nguyên trạng khi \`ohu-mazda\` kết thúc.
pub struct JciLayerGuard {
    pub mode: JciLayerMode,
    pub fb_dev: String,
    fb_file: Option<File>,
    applied: bool,
}

impl JciLayerGuard {
    pub fn acquire_from_env() -> Self {
        let mode = JciLayerMode::from_env();
        let fb_dev = std::env::var("OHU_JCI_FB_DEV")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                // Ưu tiên /dev/fb1 (overlay layer) nếu tồn tại trên i.MX6, ngược lại /dev/fb0.
                if Path::new("/dev/fb1").exists() {
                    "/dev/fb1".into()
                } else {
                    "/dev/fb0".into()
                }
            });

        let mut guard = Self {
            mode,
            fb_dev,
            fb_file: None,
            applied: false,
        };
        guard.apply();
        guard
    }

    fn apply(&mut self) {
        match self.mode {
            JciLayerMode::None | JciLayerMode::Overlay => {}
            JciLayerMode::GlobalAlpha { alpha } => {
                match OpenOptions::new().read(true).write(true).open(&self.fb_dev) {
                    Ok(file) => {
                        match mxcfb::set_global_alpha(&file, true, alpha) {
                            Ok(()) => {
                                println!(
                                    "[OHU-JCI] Đã bật global alpha={alpha} trên {} (sẽ tự khôi phục khi thoát).",
                                    self.fb_dev
                                );
                                self.fb_file = Some(file);
                                self.applied = true;
                            }
                            Err(e) => {
                                eprintln!(
                                    "[OHU-JCI] Không đặt được global alpha trên {}: {e}. Tiếp tục ở chế độ overlay thường.",
                                    self.fb_dev
                                );
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!(
                            "[OHU-JCI] Không mở được {}: {e}. Tiếp tục ở chế độ overlay thường.",
                            self.fb_dev
                        );
                    }
                }
            }
            JciLayerMode::ColorKey { rgb } => {
                match OpenOptions::new().read(true).write(true).open(&self.fb_dev) {
                    Ok(file) => {
                        match mxcfb::set_color_key(&file, true, rgb) {
                            Ok(()) => {
                                println!(
                                    "[OHU-JCI] Đã bật color-key=0x{rgb:06X} trên {} (sẽ tự khôi phục khi thoát).",
                                    self.fb_dev
                                );
                                self.fb_file = Some(file);
                                self.applied = true;
                            }
                            Err(e) => {
                                eprintln!(
                                    "[OHU-JCI] Không đặt được color-key trên {}: {e}. Tiếp tục ở chế độ overlay thường.",
                                    self.fb_dev
                                );
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!(
                            "[OHU-JCI] Không mở được {}: {e}. Tiếp tục ở chế độ overlay thường.",
                            self.fb_dev
                        );
                    }
                }
            }
        }
    }

    pub fn restore(&mut self) {
        if !self.applied {
            return;
        }
        if let Some(ref file) = self.fb_file {
            let res = match self.mode {
                JciLayerMode::GlobalAlpha { .. } => mxcfb::set_global_alpha(file, false, 255),
                JciLayerMode::ColorKey { .. } => mxcfb::set_color_key(file, false, 0),
                JciLayerMode::None | JciLayerMode::Overlay => Ok(()),
            };
            if let Err(e) = res {
                eprintln!("[OHU-JCI] Lỗi khi khôi phục {}: {e}", self.fb_dev);
            } else {
                println!("[OHU-JCI] Đã khôi phục layer gốc trên {}.", self.fb_dev);
            }
        }
        self.applied = false;
        self.fb_file = None;
    }
}

impl Drop for JciLayerGuard {
    fn drop(&mut self) {
        self.restore();
    }
}
`;

export const MAZDA_MAIN_RS = `//! Daemon Rust tối ưu sâu cho Mazda Connect CMU150 (Firmware 59.00.545 4A N).
//! Ghép trọn vẹn 4 tầng kỹ thuật thấp:
//!   - gst_sink.rs   (VPU cứng NXP i.MX6: imxvpudec/vpudec, pipe 256 KiB, IoSlice bơm lại SPS/PPS)
//!   - ohu-media     (Cổng lọc SPS/PPS + IDR không alloc, tắt hàng đợi video thừa tránh clone)
//!   - alsa_sink.rs  (ALSA 64ms/16ms/32ms prefill, rút theo tick 16ms qua tokio::select!)
//!   - jci_layer.rs  (Chẩn đoán fb0/fb1 + tiến trình JCI, alpha/colorkey an toàn tự khôi phục khi thoát)

mod alsa_sink;
mod gst_sink;
mod handshake;
mod input_evdev;
mod jci_layer;

use alsa_sink::{probe_alsa_summary, AlsaAudioSink, AlsaTuning};
use bytes::{Bytes, BytesMut};
use gst_sink::{
    has_gst_plugin, probe_vpu_nodes, select_pipeline_spec, GStreamerVpuSink, CMU_HEIGHT,
    CMU_TARGET_FPS, CMU_WIDTH,
};
use handshake::{HandshakeStage, MazdaHandshake};
use jci_layer::{probe_jci_display, JciLayerGuard, JciLayerMode};
use ohu_crypto::tls::ChannelCipher;
use ohu_media::session::{HeadunitSession, OutboundAction};
use ohu_media::video_sink::VideoCodec;
use ohu_proto::{try_decode_frame, FrameAssembler};
use ohu_transport::tcp::WirelessTcp;
use std::time::Duration;
use tokio::time::MissedTickBehavior;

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
    let spec = select_pipeline_spec();
    let vpu_nodes = probe_vpu_nodes();
    let alsa_tuning = AlsaTuning::mazda_default();
    let jci_probe = probe_jci_display();
    let jci_mode = JciLayerMode::from_env();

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
    println!(
        "Thiết bị VPU/V4L2: {}",
        if vpu_nodes.is_empty() {
            "(không thấy /dev/mxc_vpu hay /dev/video16..18)".into()
        } else {
            vpu_nodes.join(", ")
        }
    );
    println!("Pipeline tự chọn (hw_vpu={}): {}", spec.uses_hw_vpu, spec.display_command());
    println!("Âm thanh ALSA: {} | {}", probe_alsa_summary(), alsa_tuning.summary());
    println!("Chế độ layer JCI: {}", jci_mode.label());
    if jci_probe.framebuffers.is_empty() {
        println!("Framebuffer: (chưa thấy /dev/fb*)");
    } else {
        for fb in &jci_probe.framebuffers {
            println!("Framebuffer: {} name={} size={} bpp={}", fb.dev, fb.name, fb.virtual_size, fb.bpp);
        }
    }
    if !jci_probe.jci_processes.is_empty() {
        println!("Tiến trình JCI/camera phát hiện: {}", jci_probe.jci_processes.join(", "));
    }
}

fn drain_audio(
    session: &mut HeadunitSession,
    audio_sink: &mut Option<AlsaAudioSink>,
    pcm_buf: &mut [u8],
) {
    let Some(a) = audio_sink.as_mut() else {
        return;
    };
    // Rút tối đa 4 period/tick để phát nhịp đều mà không làm đói luồng video khi mạng burst.
    for _ in 0..4 {
        let got = session.audio_media.pop_exact(pcm_buf);
        if got == 0 {
            break;
        }
        let _ = a.write_pcm(&pcm_buf[..got]);
    }
}

async fn run_tcp_session<C: ChannelCipher>(
    addr: &str,
    mut cipher: C,
) -> Result<(), Box<dyn std::error::Error>> {
    println!("[OHU-MAZDA] Đang kết nối tới {addr}...");
    let mut tcp = WirelessTcp::connect_with_retry(addr, 5).await?;
    let mut hs = MazdaHandshake::default();

    // Tắt queue_video để stream thẳng sang VPU pipe — không clone & giữ 12 packet trong RAM 1GB.
    let mut session = HeadunitSession::new(VideoCodec::H264);
    session.set_queue_video(false);

    let mut asm = FrameAssembler::default();
    let _jci_guard = JciLayerGuard::acquire_from_env();
    let mut video_sink = GStreamerVpuSink::start()?;

    let alsa_tuning = AlsaTuning::mazda_default();
    let audio_disabled = std::env::var("OHU_ALSA_DISABLE").ok().as_deref() == Some("1");
    let mut audio_sink = if audio_disabled {
        None
    } else {
        AlsaAudioSink::start(alsa_tuning.clone()).ok()
    };

    if let Some(a) = audio_sink.as_ref() {
        println!("[OHU-MAZDA] Âm thanh ALSA sẵn sàng ({})", a.format_label());
    } else if audio_disabled {
        println!("[OHU-MAZDA] Đã tắt ALSA theo OHU_ALSA_DISABLE=1.");
    }

    // Bắt đầu bắt tay AAP v1.6
    let ver_req = hs.build_version_request();
    tcp.write_all(&ver_req).await?;

    let mut rx_buf = BytesMut::with_capacity(64 * 1024);
    let mut dec_buf = Vec::with_capacity(32 * 1024);
    let mut actions: Vec<OutboundAction> = Vec::with_capacity(4);
    let mut pcm_buf = vec![0u8; alsa_tuning.bytes_per_period()];
    let mut audio_tick = tokio::time::interval(Duration::from_micros(alsa_tuning.period_time_us as u64));
    audio_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                println!("[OHU-MAZDA] Nhận tín hiệu dừng — đang dọn dẹp VPU/ALSA và khôi phục layer JCI...");
                break;
            }
            _ = audio_tick.tick() => {
                drain_audio(&mut session, &mut audio_sink, &mut pcm_buf);
            }
            read_res = tcp.read_into(&mut rx_buf) => {
                let n = read_res?;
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
                        // Di chuyển trực tiếp Vec -> Bytes (không memcpy lặp lại).
                        decoded_frame.payload = Bytes::from(std::mem::take(&mut dec_buf));
                        dec_buf.reserve(32 * 1024);
                    }

                    session.handle_raw_frame_into(decoded_frame, &mut actions)?;
                    for action in actions.drain(..) {
                        match action {
                            OutboundAction::SendWireBytes(out) => tcp.write_all(&out).await?,
                            OutboundAction::VideoFrame(pkt) => {
                                let restarted = video_sink.write_h264_with_csd(
                                    session.cached_sps(),
                                    session.cached_pps(),
                                    &pkt.annex_b,
                                    pkt.is_keyframe,
                                )?;
                                if restarted {
                                    let req = session.on_surface_recreated();
                                    tcp.write_all(&req).await?;
                                }
                            }
                            OutboundAction::CodecConfigReady { .. } => {}
                            OutboundAction::RequestShutdown => return Ok(()),
                        }
                    }
                }

                drain_audio(&mut session, &mut audio_sink, &mut pcm_buf);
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
        let addr = args
            .get(pos + 1)
            .map(|s| s.as_str())
            .unwrap_or("192.168.53.100:5277");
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
            eprintln!(
                "[OHU-MAZDA] Lưu ý: build không bật OpenSSL; hãy dùng TLS backend openssl-sys."
            );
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

## 3. Biến môi trường tinh chỉnh trực tiếp trên xe (không cần build lại)
| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| \`OHU_V4L_DEV\` | Tự dò \`/dev/video17\` → \`/dev/video16\` | Thiết bị V4L2 overlay xuất từ \`imxv4l2sink\`/\`mfw_v4lsink\` |
| \`OHU_GST_BIN\` | \`gst-launch-1.0\` / \`gst-launch\` | Ghi đè binary GStreamer |
| \`OHU_GST_PIPELINE\` | Tự chọn theo plugin VPU | Ghi đè pipeline thử nghiệm trực tiếp |
| \`OHU_ALSA_DEVICE\` | \`default\` | Thiết bị ALSA cho \`aplay\` |
| \`OHU_ALSA_BUFFER_US\` | \`64000\` (64 ms) | Tổng bộ đệm ALSA (4 period) |
| \`OHU_ALSA_PERIOD_US\` | \`16000\` (16 ms) | Chu kỳ nạp PCM khớp nhịp 60fps |
| \`OHU_ALSA_START_DELAY_US\` | \`32000\` (32 ms) | Prefill 2 period giảm tiếng pop khi mở nhạc |
| \`OHU_ALSA_DISABLE\` | \`0\` | Đặt \`1\` để tắt ALSA khi test riêng hình ảnh |
| \`OHU_JCI_MODE\` | \`overlay\` | \`overlay\` (an toàn), \`alpha\`, \`colorkey\`, hoặc \`none\` |
| \`OHU_JCI_FB_DEV\` | Tự dò \`/dev/fb1\` → \`/dev/fb0\` | Framebuffer mục tiêu cho \`mxcfb\` ioctl |
| \`OHU_JCI_ALPHA\` | \`0\` | Độ trong suốt global alpha (0–255) khi \`OHU_JCI_MODE=alpha\` |
| \`OHU_JCI_COLORKEY\` | \`0x000000\` | Mã màu RGB hex trong suốt khi \`OHU_JCI_MODE=colorkey\` |

## 4. Hạng mục đã hoàn thiện & hạng mục cần kiểm thử trên xe thật
- **Đã tối ưu trong mã nguồn Rust:**
  1. **VPU cứng i.MX6 (\`gst_sink.rs\`):** chọn \`imxvpudec\`/\`imxv4l2sink\` hoặc \`vpudec\`/\`mfw_v4lsink\` kèm \`low-latency=true framedrop=true frame-plus=1\`, mở rộng pipe Linux lên 256 KiB (\`F_SETPIPE_SZ\`), bơm lại SPS/PPS bằng \`write_vectored\` (\`IoSlice\`) khi restart, có rate-limit chống vòng lặp fork.
  2. **Giảm copy khung hình H.264 (\`video_sink.rs\`, \`session.rs\`, \`main.rs\`):** duyệt NAL không cấp phát \`Vec\`, tắt hàng đợi \`pending_video\` trên Mazda, tái sử dụng buffer \`actions\`, di chuyển \`Vec -> Bytes\` không \`copy_from_slice\`.
  3. **ALSA buffer (\`alsa_sink.rs\`, \`audio_ring.rs\`):** cấu hình 64 ms / 16 ms / 32 ms prefill, rút PCM đều theo \`tokio::select!\` tick 16 ms bằng \`pop_exact\` (không bơm byte 0 giả), tự khởi động lại \`aplay\` có giới hạn tốc độ.
  4. **Layer hiển thị JCI (\`jci_layer.rs\`):** chẩn đoán \`/dev/fb*\` và tiến trình JCI, hỗ trợ \`MXCFB_SET_GBL_ALPHA\` / \`MXCFB_SET_CLR_KEY\` chuẩn kernel i.MX6 và luôn tự khôi phục trong \`Drop\` / khi bấm Ctrl+C.
- **Bắt buộc kiểm thử trên xe thật trước khi dùng hằng ngày:**
  1. Mở SSH/autorun qua Serial UART trên firmware \`59.00.545\`.
  2. Chạy \`ohu-mazda --check\` và gửi lại log để chốt đúng \`OHU_V4L_DEV\`, \`OHU_JCI_FB_DEV\` và plugin GStreamer thực tế.
  3. Nạp chứng chỉ client TLS hợp lệ nếu điện thoại từ chối bắt tay tự ký.
  4. Kiểm thử thực tế camera lùi, chuyển bài Bluetooth và cảm ứng/núm xoay Commander (\`input_evdev.rs\`).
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
