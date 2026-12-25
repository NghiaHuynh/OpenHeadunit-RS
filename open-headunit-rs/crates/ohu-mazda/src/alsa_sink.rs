//! Đầu ra âm thanh PCM cho Mazda Connect CMU150 qua ALSA (aplay).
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
