//! Đầu ra âm thanh PCM cho Mazda Connect CMU150 qua ALSA (aplay).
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

    /// Ghi 1 period PCM; tự khởi động lại nếu `aplay` bị đóng tạm thời (ví dụ chuyển từ cuộc gọi Bluetooth).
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
