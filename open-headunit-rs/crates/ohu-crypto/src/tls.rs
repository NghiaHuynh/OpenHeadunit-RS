//! Kênh mã hóa TLS 1.2 dựa trên OpenSSL (non-blocking BIO cặp in-memory).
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
