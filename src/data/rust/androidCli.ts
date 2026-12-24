export const JNI_LIB_RS = `//! Cầu nối JNI an toàn giữa Kotlin (andreknieriem/open-headunit) và HeadunitSession Rust.
//! Mọi hàm đều bọc catch_unwind để panic trong Rust không bao giờ làm sập tiến trình Android.

use bytes::BytesMut;
use jni::objects::{JByteArray, JByteBuffer, JClass};
use jni::sys::{jboolean, jint, jlong, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;
use ohu_media::session::HeadunitSession;
use ohu_media::video_sink::VideoCodec;
use ohu_proto::try_decode_frame;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Mutex;

struct NativeHandle {
    session: Mutex<HeadunitSession>,
    rx_buf: Mutex<BytesMut>,
}

#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_createSession(
    _env: JNIEnv,
    _class: JClass,
    use_hevc: jboolean,
) -> jlong {
    let codec = if use_hevc == JNI_TRUE {
        VideoCodec::Hevc
    } else {
        VideoCodec::H264
    };
    let handle = Box::new(NativeHandle {
        session: Mutex::new(HeadunitSession::new(codec)),
        rx_buf: Mutex::new(BytesMut::with_capacity(64 * 1024)),
    });
    Box::into_raw(handle) as jlong
}

#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_destroySession(
    _env: JNIEnv,
    _class: JClass,
    ptr: jlong,
) {
    if ptr != 0 {
        let _ = catch_unwind(|| unsafe {
            drop(Box::from_raw(ptr as *mut NativeHandle));
        });
    }
}

/// Nạp khối byte đã giải mã từ DirectByteBuffer phía Kotlin vào pipeline Rust.
/// Trả về số frame AAP hợp lệ đã bóc tách (hoặc -1 nếu gặp lỗi frame).
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_feedDirectBuffer(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
    buffer: JByteBuffer,
    length: jint,
) -> jint {
    if ptr == 0 || length <= 0 {
        return 0;
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let Ok(addr) = env.get_direct_buffer_address(&buffer) else {
            return -1;
        };
        let slice = unsafe { std::slice::from_raw_parts(addr, length as usize) };
        let mut rx = handle.rx_buf.lock().unwrap();
        rx.extend_from_slice(slice);

        let mut session = handle.session.lock().unwrap();
        let mut decoded_count = 0i32;
        while let Ok(Some(frame)) = try_decode_frame(&mut rx) {
            if session.handle_raw_frame(frame).is_ok() {
                decoded_count += 1;
            }
        }
        decoded_count
    }));
    res.unwrap_or(-1)
}

/// Đọc PCM âm thanh từ AudioRing lock-free cho AudioTrack / AAudio.
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_readMediaAudio(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
    out_array: JByteArray,
    max_len: jint,
) -> jint {
    if ptr == 0 || max_len <= 0 {
        return 0;
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let mut tmp = vec![0u8; max_len as usize];
        let read = handle.session.lock().unwrap().audio_media.pop_pcm(&mut tmp);
        let signed: Vec<i8> = tmp.into_iter().map(|b| b as i8).collect();
        if env.set_byte_array_region(&out_array, 0, &signed).is_ok() {
            read as jint
        } else {
            -1
        }
    }));
    res.unwrap_or(-1)
}

/// Đóng gói sự kiện cảm ứng (0: DOWN, 1: UP, 2: MOVE) thành gói AAP sẵn sàng gửi đi.
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_buildTouchPacket(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
    action: jint,
    x: jint,
    y: jint,
    pointer_id: jint,
) -> jni::sys::jbyteArray {
    if ptr == 0 {
        return std::ptr::null_mut();
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let bytes = handle
            .session
            .lock()
            .unwrap()
            .build_touch_packet(action, x, y, pointer_id);
        match env.byte_array_from_slice(&bytes) {
            Ok(arr) => arr.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    }));
    res.unwrap_or(std::ptr::null_mut())
}

/// Gọi khi SurfaceView bị tạo lại (ví dụ thoát camera lùi): xóa queue cũ, bật cổng IDR
/// và trả về gói VideoFocusNotification(PROJECTED) để gửi ngay cho điện thoại.
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_onSurfaceRecreated(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
) -> jni::sys::jbyteArray {
    if ptr == 0 {
        return std::ptr::null_mut();
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let bytes = handle.session.lock().unwrap().on_surface_recreated();
        match env.byte_array_from_slice(&bytes) {
            Ok(arr) => arr.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    }));
    res.unwrap_or(std::ptr::null_mut())
}

/// Trả về SPS (csd-0) đã tách sạch để Kotlin nạp trực tiếp vào MediaFormat.
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_getCachedSps(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
) -> jni::sys::jbyteArray {
    if ptr == 0 {
        return std::ptr::null_mut();
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let guard = handle.session.lock().unwrap();
        let Some(sps) = guard.video_cache.sps.as_ref() else {
            return std::ptr::null_mut();
        };
        env.byte_array_from_slice(sps).map(|a| a.into_raw()).unwrap_or(std::ptr::null_mut())
    }));
    res.unwrap_or(std::ptr::null_mut())
}

/// Trả về PPS (csd-1) đã tách sạch để Kotlin nạp trực tiếp vào MediaFormat.
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_getCachedPps(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
) -> jni::sys::jbyteArray {
    if ptr == 0 {
        return std::ptr::null_mut();
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let guard = handle.session.lock().unwrap();
        let Some(pps) = guard.video_cache.pps.as_ref() else {
            return std::ptr::null_mut();
        };
        env.byte_array_from_slice(pps).map(|a| a.into_raw()).unwrap_or(std::ptr::null_mut())
    }));
    res.unwrap_or(std::ptr::null_mut())
}

/// Rút 1 gói video đã qua cổng SPS/PPS + IDR. MetaOut[0]=ptsUs, MetaOut[1]=flags (bit0=config, bit1=keyframe).
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_popVideoFrame(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
    meta_out: jni::objects::JLongArray,
) -> jni::sys::jbyteArray {
    if ptr == 0 {
        return std::ptr::null_mut();
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let Some(pkt) = handle.session.lock().unwrap().pop_video_frame() else {
            return std::ptr::null_mut();
        };
        let flags = (if pkt.is_config { 1i64 } else { 0 }) | (if pkt.is_keyframe { 2i64 } else { 0 });
        let meta = [pkt.timestamp_us as i64, flags];
        let _ = env.set_long_array_region(&meta_out, 0, &meta);
        env.byte_array_from_slice(&pkt.annex_b)
            .map(|a| a.into_raw())
            .unwrap_or(std::ptr::null_mut())
    }));
    res.unwrap_or(std::ptr::null_mut())
}

/// Zero-allocation cho tablet Android đời mới (1080p60 / 2K60):
/// Ghi thẳng frame video từ Rust vào DirectByteBuffer cấp phát sẵn phía Kotlin,
/// loại bỏ hoàn toàn 60 lần cấp phát ByteArray/giây trên JVM heap.
/// Trả về số byte đã ghi (0 = chưa có frame, -1 = lỗi, -2 = buffer quá nhỏ).
#[no_mangle]
pub extern "system" fn Java_com_andrerinas_headunitrevived_rust_NativeCore_popVideoFrameIntoDirect(
    env: JNIEnv,
    _class: JClass,
    ptr: jlong,
    direct_out: JByteBuffer,
    meta_out: jni::objects::JLongArray,
) -> jint {
    if ptr == 0 {
        return -1;
    }
    let res = catch_unwind(AssertUnwindSafe(|| {
        let handle = unsafe { &*(ptr as *const NativeHandle) };
        let Ok(dst_ptr) = env.get_direct_buffer_address(&direct_out) else {
            return -1;
        };
        let Ok(cap) = env.get_direct_buffer_capacity(&direct_out) else {
            return -1;
        };
        let Some(pkt) = handle.session.lock().unwrap().pop_video_frame() else {
            return 0;
        };
        if pkt.annex_b.len() > cap {
            return -2;
        }
        unsafe {
            std::ptr::copy_nonoverlapping(pkt.annex_b.as_ptr(), dst_ptr, pkt.annex_b.len());
        }
        let flags = (if pkt.is_config { 1i64 } else { 0 }) | (if pkt.is_keyframe { 2i64 } else { 0 });
        let _ = env.set_long_array_region(&meta_out, 0, &[pkt.timestamp_us as i64, flags]);
        pkt.annex_b.len() as jint
    }));
    res.unwrap_or(-1)
}
`;

export const CLI_MAIN_RS = `//! CLI chạy thử nghiệm & benchmark lõi open-headunit-rs trên desktop / Raspberry Pi.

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
        println!("Touch ({x}, {y}) -> {} bytes:\n{}", pkt.len(), hex.join(" "));
        return;
    }

    run_benchmark();
}
`;

export const KOTLIN_NATIVE_CORE = `package com.andrerinas.headunitrevived.rust

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Build
import android.view.Surface
import java.io.Closeable
import java.nio.ByteBuffer

/**
 * Lớp vỏ Kotlin mỏng thả thẳng vào dự án andreknieriem/open-headunit.
 * Đảm nhận cấp quyền hệ thống & cấu hình MediaCodec phần cứng; toàn bộ framing
 * và vòng đệm âm thanh chạy bên trong libohu_jni.so (Rust).
 */
class NativeCore(useHevc: Boolean = false) : Closeable {
    private var handle: Long = createSession(useHevc)

    fun feedBuffer(directBuf: ByteBuffer, length: Int): Int {
        check(directBuf.isDirect) { "Yêu cầu ByteBuffer.allocateDirect để tránh sao chép bộ nhớ." }
        if (handle == 0L) return -1
        return feedDirectBuffer(handle, directBuf, length)
    }

    fun readAudioPcm(target: ByteArray, maxLen: Int = target.size): Int {
        if (handle == 0L) return 0
        return readMediaAudio(handle, target, maxLen)
    }

    fun sendTouch(action: Int, x: Int, y: Int, pointerId: Int = 0): ByteArray? {
        if (handle == 0L) return null
        return buildTouchPacket(handle, action, x, y, pointerId)
    }

    fun notifySurfaceRecreated(): ByteArray? {
        if (handle == 0L) return null
        return onSurfaceRecreated(handle)
    }

    fun cachedSps(): ByteArray? = if (handle == 0L) null else getCachedSps(handle)

    fun cachedPps(): ByteArray? = if (handle == 0L) null else getCachedPps(handle)

    data class VideoFrame(val data: ByteArray, val ptsUs: Long, val isConfig: Boolean, val isKeyframe: Boolean)

    fun nextVideoFrame(): VideoFrame? {
        if (handle == 0L) return null
        val meta = LongArray(2)
        val bytes = popVideoFrame(handle, meta) ?: return null
        val flags = meta[1]
        return VideoFrame(
            data = bytes,
            ptsUs = meta[0],
            isConfig = (flags and 1L) != 0L,
            isKeyframe = (flags and 2L) != 0L
        )
    }

    /** Zero-allocation cho 1080p60/2K60: trả về số byte ghi vào directOut (0 = rỗng, -2 = buffer nhỏ). */
    fun readVideoFrameIntoDirect(directOut: ByteBuffer, metaOut: LongArray): Int {
        check(directOut.isDirect) { "Yêu cầu ByteBuffer.allocateDirect." }
        if (handle == 0L) return -1
        return popVideoFrameIntoDirect(handle, directOut, metaOut)
    }

    override fun close() {
        if (handle != 0L) {
            destroySession(handle)
            handle = 0L
        }
    }

    companion object {
        init {
            System.loadLibrary("ohu_jni")
        }

        /**
         * Cấu hình MediaCodec ưu tiên độ trễ thấp trên các dòng head unit hỗ trợ Android 11+.
         */
        fun configureLowLatencyDecoder(
            mime: String,
            width: Int,
            height: Int,
            surface: Surface
        ): MediaCodec {
            val format = MediaFormat.createVideoFormat(mime, width, height)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            }
            val codec = MediaCodec.createDecoderByType(mime)
            codec.configure(format, surface, null, 0)
            codec.start()
            return codec
        }

        @JvmStatic
        private external fun createSession(useHevc: Boolean): Long

        @JvmStatic
        private external fun destroySession(ptr: Long)

        @JvmStatic
        private external fun feedDirectBuffer(ptr: Long, buffer: ByteBuffer, length: Int): Int

        @JvmStatic
        private external fun readMediaAudio(ptr: Long, outArray: ByteArray, maxLen: Int): Int

        @JvmStatic
        private external fun buildTouchPacket(
            ptr: Long,
            action: Int,
            x: Int,
            y: Int,
            pointerId: Int
        ): ByteArray?

        @JvmStatic
        private external fun onSurfaceRecreated(ptr: Long): ByteArray?

        @JvmStatic
        private external fun getCachedSps(ptr: Long): ByteArray?

        @JvmStatic
        private external fun getCachedPps(ptr: Long): ByteArray?

        @JvmStatic
        private external fun popVideoFrame(ptr: Long, metaOut: LongArray): ByteArray?

        @JvmStatic
        private external fun popVideoFrameIntoDirect(
            ptr: Long,
            directOut: ByteBuffer,
            metaOut: LongArray
        ): Int
    }
}
`;

export const ANDROID_GRADLE_SNIPPET = `// Thêm vào app/build.gradle.kts của andreknieriem/open-headunit
// Yêu cầu: đã cài Rust toolchain + cargo-ndk + Android NDK.

val buildRustCore by tasks.registering(Exec::class) {
    workingDir = file("../open-headunit-rs")
    commandLine(
        "cargo", "ndk",
        "-t", "arm64-v8a",
        "-t", "armeabi-v7a",
        "-o", file("src/main/jniLibs").absolutePath,
        "build", "--release", "-p", "ohu-jni"
    )
}

tasks.named("preBuild") {
    dependsOn(buildRustCore)
}
`;

export const BUILD_SCRIPT_SH = `#!/usr/bin/env bash
set -euo pipefail

MODE="\${1:-test}"

case "$MODE" in
  test)
    cargo test --workspace
    ;;
  bench)
    cargo run --release -p ohu-cli -- --bench
    ;;
  android)
    if ! command -v cargo-ndk >/dev/null 2>&1; then
      echo "Đang cài cargo-ndk..."
      cargo install cargo-ndk
    fi
    rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
    OUT_DIR="\${2:-./android/jniLibs}"
    cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 -o "$OUT_DIR" build --release -p ohu-jni
    echo "Đã xuất thư viện native tại: $OUT_DIR"
    ;;
  *)
    echo "Dùng: ./build.sh [test|bench|android <out_dir>]"
    exit 1
    ;;
esac
`;

export const KOTLIN_RESILIENT_DECODER = `package com.andrerinas.headunitrevived.rust

import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.SystemClock
import android.view.Surface
import android.view.SurfaceHolder
import java.nio.ByteBuffer

/**
 * Bộ giải mã H.264 tự phục hồi 3 tầng dành riêng cho head unit Trung Quốc (Rockchip, MTK, Allwinner, Unisoc).
 *
 * Nguyên nhân gốc gây màn hình đen VPU:
 *  - Nạp Surface trước khi surfaceCreated() sẵn sàng hoặc không reset sau khi thoát camera lùi.
 *  - Thiếu tách csd-0 (SPS) / csd-1 (PPS) khi configure MediaFormat.
 *  - Đẩy lặp SPS/PPS bằng BUFFER_FLAG_CODEC_CONFIG sau khi đã đặt csd-0/csd-1 (gây treo OMX MTK).
 *  - Bật KEY_LOW_LATENCY trên firmware vendor có lỗi B-frame/async queue.
 *
 * Cơ chế tự chữa lành:
 *  Tier 1 (HW Optimal): H.264 phần cứng + csd-0/csd-1 + KEY_LOW_LATENCY (bỏ qua nếu SoC nằm trong blacklist).
 *  Tier 2 (HW Safe):    H.264 phần cứng synchronous, tắt KEY_LOW_LATENCY.
 *  Tier 3 (SW Rescue):  Bộ giải mã phần mềm OMX.google.h264.decoder / c2.android.avc.decoder.
 */
class ResilientVideoDecoder(
    private val width: Int,
    private val height: Int,
    private val onRequestKeyframe: () -> Unit,
    private val onTierChanged: (Tier, String) -> Unit = { _, _ -> }
) : SurfaceHolder.Callback {

    enum class Tier { HW_LOW_LATENCY, HW_SAFE_SYNC, SOFTWARE_RESCUE }

    private var surface: Surface? = null
    private var codec: MediaCodec? = null
    private var currentTier: Tier = if (isLowLatencyRiskySoc()) Tier.HW_SAFE_SYNC else Tier.HW_LOW_LATENCY
    private var sps: ByteArray? = null
    private var pps: ByteArray? = null
    private var configuredWithCsd = false
    private var renderedFrames = 0L
    private var queuedFramesSinceStart = 0L
    private var startElapsedMs = 0L

    /** Phải gọi gắn vào SurfaceView để không bao giờ start codec khi Surface chưa hợp lệ. */
    override fun surfaceCreated(holder: SurfaceHolder) {
        surface = holder.surface
        ModernTabletOptimizer.lockDisplayTo60Hz(holder.surface)
        recreateDecoder(currentTier, "Surface vừa sẵn sàng (khóa 60Hz)")
        onRequestKeyframe()
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        surface = holder.surface
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surface = null
        releaseDecoder()
    }

    /** Cập nhật SPS/PPS đã được ohu-media::video_sink tách riêng. */
    fun updateCsd(spsBytes: ByteArray, ppsBytes: ByteArray) {
        val changed = !spsBytes.contentEquals(sps) || !ppsBytes.contentEquals(pps)
        sps = spsBytes
        pps = ppsBytes
        if (changed && surface != null && codec == null) {
            recreateDecoder(currentTier, "Nhận đủ SPS/PPS")
        }
    }

    /**
     * Nạp gói H.264 Annex-B (chế độ synchronous an toàn nhất cho OMX cũ).
     * Nếu codec đã nhận csd-0/csd-1 ở MediaFormat -> không đẩy lại CSD để tránh treo MTK.
     */
    fun feedAnnexB(data: ByteArray, ptsUs: Long, isConfig: Boolean, isKeyframe: Boolean) {
        val activeSurface = surface ?: return
        if (isConfig && configuredWithCsd) return

        val decoder = codec ?: run {
            if (sps != null && pps != null) {
                recreateDecoder(currentTier, "Khởi tạo lại codec")
            }
            codec ?: return
        }

        try {
            val inIdx = decoder.dequeueInputBuffer(10_000)
            if (inIdx >= 0) {
                val inputBuf = decoder.getInputBuffer(inIdx) ?: return
                inputBuf.clear()
                inputBuf.put(data)
                val flags = when {
                    isConfig -> MediaCodec.BUFFER_FLAG_CODEC_CONFIG
                    isKeyframe -> MediaCodec.BUFFER_FLAG_KEY_FRAME
                    else -> 0
                }
                decoder.queueInputBuffer(inIdx, 0, data.size, ptsUs, flags)
                queuedFramesSinceStart++
            }
            drainOutput(decoder)
            checkBlackScreenWatchdog(activeSurface)
        } catch (err: Exception) {
            escalateTier("Lỗi MediaCodec: \${err.message}")
        }
    }

    private fun drainOutput(decoder: MediaCodec) {
        val info = MediaCodec.BufferInfo()
        while (true) {
            val outIdx = decoder.dequeueOutputBuffer(info, 0)
            when {
                outIdx >= 0 -> {
                    decoder.releaseOutputBuffer(outIdx, true)
                    renderedFrames++
                }
                outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> break
                else -> Unit
            }
        }
    }

    /**
     * Watchdog chống màn hình đen im lặng: nếu đã nạp >= 45 frame và qua 2.5 giây
     * mà renderedFrames vẫn bằng 0 -> tự hạ tầng giải mã và yêu cầu phone gửi IDR mới.
     */
    private fun checkBlackScreenWatchdog(activeSurface: Surface) {
        if (!activeSurface.isValid || renderedFrames > 0) return
        val elapsed = SystemClock.elapsedRealtime() - startElapsedMs
        if (queuedFramesSinceStart >= 45 && elapsed >= 2_500L) {
            escalateTier("0 khung hình xuất ra sau 2.5s (nghi treo VPU)")
        }
    }

    private fun escalateTier(reason: String) {
        val next = when (currentTier) {
            Tier.HW_LOW_LATENCY -> Tier.HW_SAFE_SYNC
            Tier.HW_SAFE_SYNC -> Tier.SOFTWARE_RESCUE
            Tier.SOFTWARE_RESCUE -> Tier.SOFTWARE_RESCUE
        }
        currentTier = next
        recreateDecoder(next, reason)
        onRequestKeyframe()
    }

    private fun recreateDecoder(tier: Tier, reason: String) {
        releaseDecoder()
        val targetSurface = surface?.takeIf { it.isValid } ?: return
        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height)

        val spsData = sps
        val ppsData = pps
        configuredWithCsd = if (spsData != null && ppsData != null) {
            format.setByteBuffer("csd-0", ByteBuffer.wrap(spsData))
            format.setByteBuffer("csd-1", ByteBuffer.wrap(ppsData))
            true
        } else {
            false
        }

        if (tier == Tier.HW_LOW_LATENCY && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
        }

        try {
            val created = when (tier) {
                Tier.SOFTWARE_RESCUE -> findSoftwareAvcDecoder()
                    ?.let { MediaCodec.createByCodecName(it) }
                    ?: MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
                else -> MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            }
            created.configure(format, targetSurface, null, 0)
            created.start()
            codec = created
            renderedFrames = 0
            queuedFramesSinceStart = 0
            startElapsedMs = SystemClock.elapsedRealtime()
            onTierChanged(tier, reason)
        } catch (err: Exception) {
            if (tier != Tier.SOFTWARE_RESCUE) {
                escalateTier("Không tạo được codec \${tier.name}: \${err.message}")
            }
        }
    }

    fun releaseDecoder() {
        runCatching {
            codec?.stop()
            codec?.release()
        }
        codec = null
        configuredWithCsd = false
    }

    companion object {
        private val RISKY_SOC_PREFIXES = listOf("rk", "mt", "sun", "allwinner", "sp9853", "uis7862")

        fun isLowLatencyRiskySoc(): Boolean {
            val id = "\${Build.HARDWARE} \${Build.BOARD}".lowercase()
            return RISKY_SOC_PREFIXES.any { id.contains(it) }
        }

        private fun findSoftwareAvcDecoder(): String? {
            val list = MediaCodecList(MediaCodecList.ALL_CODECS)
            return list.codecInfos.firstOrNull { info ->
                !info.isEncoder &&
                    info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_AVC, ignoreCase = true) } &&
                    (info.name.contains("c2.android", true) || info.name.contains("OMX.google", true))
            }?.name
        }
    }
}
`;

export const KOTLIN_HOST_GLUE = `package com.andrerinas.headunitrevived.rust

import android.view.SurfaceView
import java.io.Closeable
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Ví dụ tích hợp hoàn chỉnh vào Activity/Service của andreknieriem/open-headunit:
 *  - Gắn SurfaceView -> ResilientVideoDecoder (3 tầng tự sửa màn hình đen + khóa 60Hz).
 *  - Nhận bytes từ USB/Wi-Fi -> NativeCore (Rust framing + SPS/PPS/IDR gate + AudioRing).
 *  - Luồng phát âm thanh độ trễ thấp tách biệt khỏi UI thread và GC pause.
 */
class OpenHeadunitHost(
    surfaceView: SurfaceView,
    width: Int = 1280,
    height: Int = 720,
    private val sendWireBytes: (ByteArray) -> Unit,
    private val onTierEvent: (ResilientVideoDecoder.Tier, String) -> Unit = { _, _ -> }
) : Closeable {

    private val core = NativeCore(useHevc = false)
    private val running = AtomicBoolean(true)
    private val directRx = ByteBuffer.allocateDirect(64 * 1024)

    val videoDecoder = ResilientVideoDecoder(
        width = width,
        height = height,
        onRequestKeyframe = {
            core.notifySurfaceRecreated()?.let(sendWireBytes)
        },
        onTierChanged = onTierEvent
    )

    private val audioThread = Thread(::runAudioLoop, "ohu-audio-pcm").apply {
        priority = Thread.MAX_PRIORITY
    }

    init {
        surfaceView.holder.addCallback(videoDecoder)
        audioThread.start()
    }

    /** Gọi mỗi khi có gói dữ liệu đã giải mã TLS từ USB AOA hoặc Wi-Fi TCP. */
    fun onIncomingPlaintext(bytes: ByteArray, length: Int = bytes.size) {
        directRx.clear()
        val copyLen = length.coerceAtMost(directRx.capacity())
        directRx.put(bytes, 0, copyLen)
        directRx.flip()
        core.feedBuffer(directRx, copyLen)

        val sps = core.cachedSps()
        val pps = core.cachedPps()
        if (sps != null && pps != null) {
            videoDecoder.updateCsd(sps, pps)
        }

        while (true) {
            val frame = core.nextVideoFrame() ?: break
            videoDecoder.feedAnnexB(frame.data, frame.ptsUs, frame.isConfig, frame.isKeyframe)
        }
    }

    private fun runAudioLoop() {
        val sampleRate = 48_000
        val track = ModernTabletOptimizer.buildLowLatencyAudioTrack(sampleRate)

        val pcmChunk = ByteArray(1920) // ~10ms PCM 48kHz stereo cho độ trễ thấp hơn
        track.play()
        try {
            while (running.get()) {
                val read = core.readAudioPcm(pcmChunk, pcmChunk.size)
                if (read > 0) {
                    track.write(pcmChunk, 0, read)
                } else {
                    Thread.sleep(2)
                }
            }
        } finally {
            runCatching {
                track.stop()
                track.release()
            }
        }
    }

    override fun close() {
        running.set(false)
        audioThread.join(500)
        videoDecoder.releaseDecoder()
        core.close()
    }
}
`;

export const KOTLIN_MODERN_TABLET_OPTIMIZER = `package com.andrerinas.headunitrevived.rust

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.PowerManager
import android.view.MotionEvent
import android.view.Surface

/**
 * Bộ tối ưu chuyên biệt cho Tablet Android đời mới (Android 11–15, màn hình 90Hz/120Hz, Snapdragon/Dimensity).
 *
 * Trên máy mạnh, nút thắt không còn là CPU/GC cơ bản mà nằm ở:
 *  1. Lệch tần số quét 60fps trên màn hình 90Hz/120Hz (giật khung nhỏ / tốn pin GPU).
 *  2. Độ trễ bộ trộn âm thanh mặc định (60–120ms) khi chưa bật PERFORMANCE_MODE_LOW_LATENCY.
 *  3. Màn hình cảm ứng 120Hz/240Hz dội quá nhiều gói ACTION_MOVE qua USB/Wi-Fi.
 *  4. Quá nhiệt khi gắn táp-lô dưới nắng -> cần đọc thermal headroom để chủ động hạ 1080p về 720p.
 */
object ModernTabletOptimizer {

    /** Khóa SurfaceView về đúng 60Hz nguồn Android Auto để tránh judder trên màn 90Hz/120Hz. */
    fun lockDisplayTo60Hz(surface: Surface) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && surface.isValid) {
            surface.setFrameRate(60f, Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE)
        }
    }

    /** Tạo AudioTrack độ trễ thấp (ưu tiên đường dẫn nhanh AudioFlinger / AAudio phía dưới). */
    fun buildLowLatencyAudioTrack(sampleRate: Int = 48_000): AudioTrack {
        val minBuf = AudioTrack.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(1920)

        val builder = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setSampleRate(sampleRate)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                    .build()
            )
            .setBufferSizeInBytes(minBuf)
            .setTransferMode(AudioTrack.MODE_STREAM)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
        }
        return builder.build()
    }

    /** Gom sự kiện cảm ứng 120/240Hz thành các nhịp gọn, giảm tải Wi-Fi/USB mà vẫn mượt tay. */
    private var lastMoveNs = 0L
    private const val MIN_MOVE_INTERVAL_NS = 12_000_000L // ~83Hz max gửi sang điện thoại

    fun dispatchCoalescedTouch(
        event: MotionEvent,
        onSend: (action: Int, x: Int, y: Int, pointerId: Int) -> Unit
    ) {
        val action = event.actionMasked
        if (action == MotionEvent.ACTION_MOVE) {
            val now = System.nanoTime()
            if (now - lastMoveNs < MIN_MOVE_INTERVAL_NS) return
            lastMoveNs = now
        }
        val idx = event.actionIndex
        onSend(action, event.getX(idx).toInt(), event.getY(idx).toInt(), event.getPointerId(idx))
    }

    /** Kiểm tra ngưỡng nhiệt (API 30+). >= 0.90 nghĩa là sắp bị hạ xung, nên giảm về 720p. */
    fun shouldReduceResolutionForHeat(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.getThermalHeadroom(10) >= 0.90f
    }
}
`;
