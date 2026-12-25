package com.andrerinas.headunitrevived.rust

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
