package com.andrerinas.headunitrevived.rust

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
