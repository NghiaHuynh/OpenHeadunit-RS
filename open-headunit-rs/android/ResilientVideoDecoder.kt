package com.andrerinas.headunitrevived.rust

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
            escalateTier("Lỗi MediaCodec: ${err.message}")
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
                escalateTier("Không tạo được codec ${tier.name}: ${err.message}")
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
            val id = "${Build.HARDWARE} ${Build.BOARD}".lowercase()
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
