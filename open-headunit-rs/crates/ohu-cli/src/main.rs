//! CLI chạy thử nghiệm & benchmark lõi open-headunit-rs trên desktop / Raspberry Pi.

use bytes::BytesMut;
use ohu_media::session::HeadunitSession;
use ohu_media::video_sink::VideoCodec;
use ohu_proto::{channel, split_and_encode, try_decode_frame, FrameAssembler};
use std::time::Instant;

fn run_benchmark() {
    let iterations: usize = 50_000;
    let idr_payload = vec![0xABu8; 40_000]; // giả lập 1 keyframe H.264 40KB
    let mut wire = BytesMut::with_capacity(42_000);
    let frags = split_and_encode(channel::VIDEO, true, false, &idr_payload, 16_384, &mut wire)
        .expect("encode failed");

    let mut asm = FrameAssembler::default();
    let start = Instant::now();
    let mut reassembled = 0usize;

    for _ in 0..iterations {
        let mut cursor = wire.clone();
        while let Some(raw) = try_decode_frame(&mut cursor).expect("decode failed") {
            if asm.push(raw).expect("assemble failed").is_some() {
                reassembled += 1;
            }
        }
    }

    let elapsed = start.elapsed();
    let mib = (reassembled * idr_payload.len()) as f64 / (1024.0 * 1024.0);
    println!(
        "Benchmark hoàn tất: {} frame ({} mảnh/frame), {:.1} MiB trong {:.2?} -> {:.1} MiB/s",
        reassembled,
        frags,
        mib,
        elapsed,
        mib / elapsed.as_secs_f64()
    );

    let mut session = HeadunitSession::new(VideoCodec::H264);
    let touch = session.build_touch_packet(0, 640, 360, 0);
    println!("Đã tạo gói cảm ứng TouchEvent mẫu: {} bytes", touch.len());
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("Cách dùng:");
        println!("  ohu-cli --bench               Đo tốc độ framing & ghép mảnh zero-copy");
        println!("  ohu-cli --touch <x> <y>       In thử gói cảm ứng AAP dạng hex");
        return;
    }

    if let Some(pos) = args.iter().position(|a| a == "--touch") {
        let x: i32 = args.get(pos + 1).and_then(|s| s.parse().ok()).unwrap_or(400);
        let y: i32 = args.get(pos + 2).and_then(|s| s.parse().ok()).unwrap_or(240);
        let mut session = HeadunitSession::new(VideoCodec::H264);
        let pkt = session.build_touch_packet(0, x, y, 0);
        let hex: Vec<String> = pkt.iter().map(|b| format!("{:02x}", b)).collect();
        println!("Touch ({x}, {y}) -> {} bytes:
{}", pkt.len(), hex.join(" "));
        return;
    }

    run_benchmark();
}
