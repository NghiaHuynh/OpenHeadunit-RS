package com.andrerinas.headunitrevived.rust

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
