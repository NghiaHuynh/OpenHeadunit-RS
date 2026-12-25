//! Đẩy trực tiếp H.264 Annex-B từ ohu-media vào bộ giải mã phần cứng VPU trên NXP i.MX6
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
