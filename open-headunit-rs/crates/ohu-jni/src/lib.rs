//! Cầu nối JNI an toàn giữa Kotlin (andreknieriem/open-headunit) và HeadunitSession Rust.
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
