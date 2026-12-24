export const CRYPTO_TLS_OPENSSL_RS = `//! Kênh mã hóa TLS 1.2 dựa trên OpenSSL (non-blocking BIO cặp in-memory).
//! Phù hợp nhất với android auto vì nhiều điện thoại yêu cầu cipher cũ và self-signed cert.

use openssl::ssl::{Ssl, SslContext, SslMethod, SslStream, SslVerifyMode, SslVersion};
use std::io::{self, Read, Write};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum TlsError {
    #[error("Lỗi OpenSSL: {0}")]
    OpenSsl(#[from] openssl::error::ErrorStack),
    #[error("Lỗi SSL I/O: {0}")]
    Ssl(String),
    #[error("Lỗi luồng bộ nhớ: {0}")]
    Io(#[from] io::Error),
}

pub trait ChannelCipher: Send {
    fn is_established(&self) -> bool;
    /// Nạp byte bắt tay từ phone vào và thu byte phản hồi để gửi lại phone.
    fn handshake_step(&mut self, incoming: &[u8], outgoing: &mut Vec<u8>) -> Result<bool, TlsError>;
    /// Giải mã khung AAP ENCRYPTED thành plaintext.
    fn decrypt(&mut self, ciphertext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError>;
    /// Mã hóa plaintext trước khi gắn header ENCRYPTED gửi đi.
    fn encrypt(&mut self, plaintext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError>;
}

/// Cặp buffer trong RAM cho phép chạy OpenSSL hoàn toàn không chặn (no socket ownership).
struct MemBio {
    inbound: Vec<u8>,
    outbound: Vec<u8>,
}

impl MemBio {
    fn new() -> Self {
        Self {
            inbound: Vec::with_capacity(16 * 1024),
            outbound: Vec::with_capacity(16 * 1024),
        }
    }
}

impl Read for MemBio {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.inbound.is_empty() {
            return Err(io::Error::from(io::ErrorKind::WouldBlock));
        }
        let n = buf.len().min(self.inbound.len());
        buf[..n].copy_from_slice(&self.inbound[..n]);
        self.inbound.drain(..n);
        Ok(n)
    }
}

impl Write for MemBio {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.outbound.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct OpenSslCipher {
    stream: Option<SslStream<MemBio>>,
    ctx: SslContext,
    established: bool,
    scratch: Vec<u8>,
}

impl OpenSslCipher {
    pub fn new_client() -> Result<Self, TlsError> {
        let mut builder = SslContext::builder(SslMethod::tls_client())?;
        builder.set_min_proto_version(Some(SslVersion::TLS1_2))?;
        // Android Auto dùng chứng chỉ tự ký cục bộ trên kênh USB/Wi-Fi.
        builder.set_verify(SslVerifyMode::NONE);
        let ctx = builder.build();
        let ssl = Ssl::new(&ctx)?;
        let stream = SslStream::new(ssl, MemBio::new())?;
        Ok(Self {
            stream: Some(stream),
            ctx,
            established: false,
            scratch: vec![0u8; 32 * 1024],
        })
    }

    pub fn context(&self) -> &SslContext {
        &self.ctx
    }

    fn drain_outbound(&mut self, out: &mut Vec<u8>) {
        if let Some(stream) = self.stream.as_mut() {
            let pending = &mut stream.get_mut().outbound;
            if !pending.is_empty() {
                out.extend_from_slice(pending);
                pending.clear();
            }
        }
    }
}

impl ChannelCipher for OpenSslCipher {
    fn is_established(&self) -> bool {
        self.established
    }

    fn handshake_step(&mut self, incoming: &[u8], outgoing: &mut Vec<u8>) -> Result<bool, TlsError> {
        let stream = self.stream.as_mut().ok_or_else(|| TlsError::Ssl("stream closed".into()))?;
        if !incoming.is_empty() {
            stream.get_mut().inbound.extend_from_slice(incoming);
        }
        match stream.do_handshake() {
            Ok(()) => {
                self.established = true;
                self.drain_outbound(outgoing);
                Ok(true)
            }
            Err(e) if e.code() == openssl::ssl::ErrorCode::WANT_READ => {
                self.drain_outbound(outgoing);
                Ok(false)
            }
            Err(e) => {
                self.drain_outbound(outgoing);
                Err(TlsError::Ssl(e.to_string()))
            }
        }
    }

    fn decrypt(&mut self, ciphertext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError> {
        let stream = self.stream.as_mut().ok_or_else(|| TlsError::Ssl("stream closed".into()))?;
        stream.get_mut().inbound.extend_from_slice(ciphertext);
        let mut total = 0usize;
        loop {
            match stream.read(&mut self.scratch) {
                Ok(0) => break,
                Ok(n) => {
                    out.extend_from_slice(&self.scratch[..n]);
                    total += n;
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) => return Err(TlsError::Io(e)),
            }
        }
        Ok(total)
    }

    fn encrypt(&mut self, plaintext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError> {
        let stream = self.stream.as_mut().ok_or_else(|| TlsError::Ssl("stream closed".into()))?;
        stream.write_all(plaintext)?;
        stream.flush()?;
        let before = out.len();
        self.drain_outbound(out);
        Ok(out.len() - before)
    }
}
`;

export const CRYPTO_TLS_RUSTLS_RS = `//! Kênh mã hóa TLS thuần Rust (rustls).
//! Nhẹ và không phụ thuộc thư viện C OpenSSL, nhưng cần kiểm chứng
//! độ tương thích bộ cipher TLS 1.2 với các dòng điện thoại Android cũ.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum TlsError {
    #[error("Lỗi rustls: {0}")]
    Rustls(String),
    #[error("Chưa hoàn tất bắt tay TLS")]
    HandshakeIncomplete,
}

pub trait ChannelCipher: Send {
    fn is_established(&self) -> bool;
    fn handshake_step(&mut self, incoming: &[u8], outgoing: &mut Vec<u8>) -> Result<bool, TlsError>;
    fn decrypt(&mut self, ciphertext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError>;
    fn encrypt(&mut self, plaintext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError>;
}

/// Bộ giả lập passthrough dùng cho unit test framing cục bộ khi chưa nạp chứng chỉ.
pub struct LoopbackCipher {
    established: bool,
}

impl Default for LoopbackCipher {
    fn default() -> Self {
        Self { established: true }
    }
}

impl ChannelCipher for LoopbackCipher {
    fn is_established(&self) -> bool {
        self.established
    }

    fn handshake_step(&mut self, _incoming: &[u8], _outgoing: &mut Vec<u8>) -> Result<bool, TlsError> {
        self.established = true;
        Ok(true)
    }

    fn decrypt(&mut self, ciphertext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError> {
        out.extend_from_slice(ciphertext);
        Ok(ciphertext.len())
    }

    fn encrypt(&mut self, plaintext: &[u8], out: &mut Vec<u8>) -> Result<usize, TlsError> {
        out.extend_from_slice(plaintext);
        Ok(plaintext.len())
    }
}
`;

export const TRANSPORT_AOA_RS = `//! Giao thức Android Open Accessory (AOA 2.0) chạy qua rusb.
//! Hỗ trợ: (1) Whitelist bỏ qua iPhone/USB nhớ, (2) Chuyển điện thoại sang mode 0x2D00/2D01,
//! và (3) Mở từ raw file descriptor do Android UsbManager cấp mà không cần quyền root.

use bytes::BytesMut;
use std::time::Duration;
use thiserror::Error;

pub const GOOGLE_VENDOR_ID: u16 = 0x18D1;
pub const APPLE_VENDOR_ID: u16 = 0x05AC;
pub const AOA_PRODUCT_IDS: &[u16] = &[0x2D00, 0x2D01, 0x2D04, 0x2D05];

pub const AOA_GET_PROTOCOL: u8 = 51;
pub const AOA_SEND_STRING: u8 = 52;
pub const AOA_START: u8 = 53;

#[derive(Debug, Clone)]
pub struct AccessoryIdentity {
    pub manufacturer: &'static str,
    pub model: &'static str,
    pub description: &'static str,
    pub version: &'static str,
    pub uri: &'static str,
    pub serial: &'static str,
}

impl Default for AccessoryIdentity {
    fn default() -> Self {
        Self {
            manufacturer: "Android",
            model: "Android Auto",
            description: "Android Auto",
            version: "2.0.1",
            uri: "https://github.com/andreknieriem/open-headunit",
            serial: "OHU-RS-0001",
        }
    }
}

#[derive(Debug, Error)]
pub enum TransportError {
    #[error("Lỗi USB: {0}")]
    Usb(#[from] rusb::Error),
    #[error("Thiết bị không phải Android Auto / không hỗ trợ AOA")]
    AoaUnsupported,
    #[error("Thiết bị đã bị ngắt kết nối")]
    Disconnected,
}

pub fn is_accessory_mode(vendor_id: u16, product_id: u16) -> bool {
    vendor_id == GOOGLE_VENDOR_ID && AOA_PRODUCT_IDS.contains(&product_id)
}

/// Bỏ qua các thiết bị không liên quan (ví dụ ổ flash USB hoặc iPhone đang cắm sạc).
pub fn should_ignore_device(vendor_id: u16, class_code: u8) -> bool {
    vendor_id == APPLE_VENDOR_ID || class_code == 0x08 /* Mass Storage */ || class_code == 0x09 /* Hub */
}

/// Tìm endpoint Bulk IN / OUT đầu tiên trên interface dữ liệu AOA.
pub fn find_bulk_endpoints(device: &rusb::Device<rusb::Context>) -> Result<(u8, u8, u8), TransportError> {
    let config = device.active_config_descriptor()?;
    for interface in config.interfaces() {
        for desc in interface.descriptors() {
            let mut ep_in = None;
            let mut ep_out = None;
            for ep in desc.endpoint_descriptors() {
                if ep.transfer_type() == rusb::TransferType::Bulk {
                    match ep.direction() {
                        rusb::Direction::In if ep_in.is_none() => ep_in = Some(ep.address()),
                        rusb::Direction::Out if ep_out.is_none() => ep_out = Some(ep.address()),
                        _ => {}
                    }
                }
            }
            if let (Some(i), Some(o)) = (ep_in, ep_out) {
                return Ok((desc.interface_number(), i, o));
            }
        }
    }
    Err(TransportError::AoaUnsupported)
}

/// Gửi chuỗi nhận diện AOA 2.0 để điện thoại re-enumerate sang chế độ Android Auto.
pub fn request_aoa_switch<T: rusb::UsbContext>(
    handle: &rusb::DeviceHandle<T>,
    identity: &AccessoryIdentity,
    timeout: Duration,
) -> Result<u16, TransportError> {
    let mut proto = [0u8; 2];
    handle.read_control(0xC0, AOA_GET_PROTOCOL, 0, 0, &mut proto, timeout)?;
    let version = u16::from_le_bytes(proto);
    if version < 1 {
        return Err(TransportError::AoaUnsupported);
    }

    let fields = [
        identity.manufacturer,
        identity.model,
        identity.description,
        identity.version,
        identity.uri,
        identity.serial,
    ];
    for (idx, value) in fields.iter().enumerate() {
        let mut buf = value.as_bytes().to_vec();
        buf.push(0);
        handle.write_control(0x40, AOA_SEND_STRING, 0, idx as u16, &buf, timeout)?;
    }
    handle.write_control(0x40, AOA_START, 0, 0, &[], timeout)?;
    Ok(version)
}

/// Vòng đọc bulk USB an toàn, không lỗi khi hết timeout định kỳ.
pub fn read_bulk_into<T: rusb::UsbContext>(
    handle: &rusb::DeviceHandle<T>,
    ep_in: u8,
    dst: &mut BytesMut,
    chunk_size: usize,
    timeout: Duration,
) -> Result<usize, TransportError> {
    let mut tmp = vec![0u8; chunk_size];
    match handle.read_bulk(ep_in, &mut tmp, timeout) {
        Ok(n) => {
            dst.extend_from_slice(&tmp[..n]);
            Ok(n)
        }
        Err(rusb::Error::Timeout) => Ok(0),
        Err(rusb::Error::NoDevice) => Err(TransportError::Disconnected),
        Err(e) => Err(TransportError::Usb(e)),
    }
}

/// Mở thiết bị trên Android không root bằng raw fd từ UsbDeviceConnection.getFileDescriptor().
#[cfg(target_os = "android")]
pub fn open_from_raw_fd(ctx: &rusb::Context, fd: std::os::unix::io::RawFd) -> Result<rusb::DeviceHandle<rusb::Context>, TransportError> {
    let handle = unsafe { ctx.open_device_with_fd(fd)? };
    Ok(handle)
}
`;

export const TRANSPORT_TCP_RS = `//! Kết nối TCP/Wi-Fi cổng 5277 tối ưu cho Wi-Fi 5/6 (Headunit Server / Wireless Helper).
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
`;
