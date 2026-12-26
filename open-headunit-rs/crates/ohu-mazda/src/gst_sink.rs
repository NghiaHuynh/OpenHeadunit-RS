//! Đẩy trực tiếp H.264 Annex-B từ ohu-media vào bộ giải mã phần cứng VPU trên NXP i.MX6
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
    /// Trả `Ok(true)` nếu pipeline vừa restart để session gửi VideoFocus xin IDR mới.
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
