//! Daemon Rust tối ưu sâu cho Mazda Connect CMU150 (Firmware 59.00.545 4A N).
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
