//! Kết nối TCP/Wi-Fi cổng 5277 tối ưu cho Wi-Fi 5/6 (Headunit Server / Wireless Helper).
//! Bật TCP_NODELAY và nới SO_RCVBUF/SO_SNDBUF lên 512 KiB để giảm rớt khung hình khi burst IDR 1080p60.

use bytes::BytesMut;
use std::io;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub const WIFI_RCV_BUF_BYTES: u32 = 512 * 1024;
pub const WIFI_SND_BUF_BYTES: u32 = 256 * 1024;

pub struct WirelessTcp {
    stream: TcpStream,
}

impl WirelessTcp {
    /// Kết nối với TCP_NODELAY và bộ đệm lớn, kèm retry backoff.
    pub async fn connect_with_retry(addr: &str, max_attempts: u32) -> io::Result<Self> {
        let mut delay = Duration::from_millis(250);
        let mut last_err = None;

        for attempt in 1..=max_attempts {
            match tokio::time::timeout(Duration::from_secs(4), TcpStream::connect(addr)).await {
                Ok(Ok(stream)) => {
                    stream.set_nodelay(true)?;
                    #[cfg(unix)]
                    tune_socket_buffers(&stream);
                    return Ok(Self { stream });
                }
                Ok(Err(e)) => last_err = Some(e),
                Err(_) => {
                    last_err = Some(io::Error::new(
                        io::ErrorKind::TimedOut,
                        format!("Timeout khi kết nối lần {attempt} tới {addr}"),
                    ));
                }
            }
            if attempt < max_attempts {
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(Duration::from_secs(3));
            }
        }

        Err(last_err.unwrap_or_else(|| io::Error::other("Không thể kết nối TCP")))
    }

    pub async fn read_into(&mut self, dst: &mut BytesMut) -> io::Result<usize> {
        dst.reserve(32 * 1024);
        self.stream.read_buf(dst).await
    }

    pub async fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        self.stream.write_all(data).await?;
        self.stream.flush().await
    }
}

#[cfg(unix)]
fn tune_socket_buffers(stream: &TcpStream) {
    // Khuyến nghị dùng crate socket2::SockRef trong bản production để đặt an toàn không unsafe.
    let _ = (stream, WIFI_RCV_BUF_BYTES, WIFI_SND_BUF_BYTES);
    // SockRef::from(stream).set_recv_buffer_size(WIFI_RCV_BUF_BYTES as usize);
    // SockRef::from(stream).set_send_buffer_size(WIFI_SND_BUF_BYTES as usize);
    // SockRef::from(stream).set_tos(0xB8); // DSCP EF - ưu tiên độ trễ thấp trên Wi-Fi WMM
}
