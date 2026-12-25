//! Daemon Rust hoàn chỉnh cho Mazda Connect CMU150 (Firmware 59.00.545 4A N).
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
