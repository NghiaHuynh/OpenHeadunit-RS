import { useMemo, useState } from 'react';
import { Play, RotateCcw } from 'lucide-react';

const CHANNELS = [
  { id: 0, name: 'CONTROL (0)' },
  { id: 1, name: 'INPUT (1)' },
  { id: 2, name: 'SENSOR (2)' },
  { id: 3, name: 'VIDEO (3)' },
  { id: 4, name: 'AUDIO_MEDIA (4)' },
  { id: 5, name: 'AUDIO_SPEECH (5)' },
];

interface EncodedFragment {
  index: number;
  flagsHex: string;
  flagsLabel: string;
  headerHex: string;
  payloadLen: number;
  totalLenField: number | null;
  previewHex: string;
}

function toHexByte(n: number): string {
  return n.toString(16).padStart(2, '0').toUpperCase();
}

function encodeFragments(
  channel: number,
  payloadBytes: number[],
  maxFrag: number,
  encrypted: boolean,
  control: boolean
): EncodedFragment[] {
  const safeMax = Math.max(8, maxFrag);
  const chunks: number[][] = [];
  if (payloadBytes.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < payloadBytes.length; i += safeMax) {
      chunks.push(payloadBytes.slice(i, i + safeMax));
    }
  }

  return chunks.map((chunk, idx) => {
    let flags = 0;
    const labels: string[] = [];
    if (idx === 0) {
      flags |= 0x01;
      labels.push('FIRST');
    }
    if (idx === chunks.length - 1) {
      flags |= 0x02;
      labels.push('LAST');
    }
    if (control) {
      flags |= 0x04;
      labels.push('CONTROL');
    }
    if (encrypted) {
      flags |= 0x08;
      labels.push('ENCRYPTED');
    }

    const lenHi = (chunk.length >> 8) & 0xff;
    const lenLo = chunk.length & 0xff;
    const header = [channel & 0xff, flags & 0xff, lenHi, lenLo];
    const hasTotal = idx === 0 && chunks.length > 1;
    if (hasTotal) {
      const total = payloadBytes.length;
      header.push(
        (total >>> 24) & 0xff,
        (total >>> 16) & 0xff,
        (total >>> 8) & 0xff,
        total & 0xff
      );
    }

    return {
      index: idx + 1,
      flagsHex: `0x${toHexByte(flags)}`,
      flagsLabel: labels.join(' | '),
      headerHex: header.map(toHexByte).join(' '),
      payloadLen: chunk.length,
      totalLenField: hasTotal ? payloadBytes.length : null,
      previewHex: chunk.slice(0, 12).map(toHexByte).join(' '),
    };
  });
}

export function SimulatorSection() {
  const [channel, setChannel] = useState(3);
  const [encrypted, setEncrypted] = useState(true);
  const [control, setControl] = useState(false);
  const [payloadText, setPayloadText] = useState('00 00 00 01 65 88 84 21 A0 01 02 03 04 05 06 07 08 09 0A 0B');
  const [maxFrag, setMaxFrag] = useState(12);

  // Audio ring buffer interactive state (48kHz stereo, 120ms capacity, 30ms prebuffer)
  const CAPACITY_MS = 120;
  const PREBUFFER_MS = 30;
  const [fillMs, setFillMs] = useState(0);
  const [primed, setPrimed] = useState(false);
  const [underruns, setUnderruns] = useState(0);
  const [drops, setDrops] = useState(0);
  const [lastEvent, setLastEvent] = useState('Chưa có dữ liệu PCM.');

  const parsedBytes = useMemo(() => {
    const tokens = payloadText
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
    const out: number[] = [];
    for (const tok of tokens) {
      const clean = tok.replace(/^0x/i, '');
      const val = Number.parseInt(clean, 16);
      if (!Number.isNaN(val) && val >= 0 && val <= 255) {
        out.push(val);
      }
    }
    return out;
  }, [payloadText]);

  const fragments = useMemo(
    () => encodeFragments(channel, parsedBytes, maxFrag, encrypted, control),
    [channel, parsedBytes, maxFrag, encrypted, control]
  );

  const pushAudio = (ms: number) => {
    setFillMs((prev) => {
      const nextRaw = prev + ms;
      const dropped = Math.max(0, nextRaw - CAPACITY_MS);
      const next = Math.min(CAPACITY_MS, nextRaw);
      if (dropped > 0) setDrops((d) => d + dropped);
      if (!primed && next >= PREBUFFER_MS) {
        setPrimed(true);
        setLastEvent(`Nạp ${ms} ms -> đạt ngưỡng prebuffer ${PREBUFFER_MS} ms, bắt đầu phát mượt.`);
      } else if (dropped > 0) {
        setLastEvent(`Nạp ${ms} ms -> đầy bộ đệm, bỏ bớt ${dropped} ms cũ nhất.`);
      } else {
        setLastEvent(`Nạp ${ms} ms PCM vào AudioRing (không khóa).`);
      }
      return next;
    });
  };

  const popAudio = (ms: number) => {
    if (!primed) {
      setLastEvent(`Chưa đủ prebuffer (${fillMs}/${PREBUFFER_MS} ms) -> xuất khoảng lặng êm.`);
      return;
    }
    setFillMs((prev) => {
      if (prev < ms) {
        setUnderruns((u) => u + 1);
        setPrimed(false);
        setLastEvent(`Thiếu ${ms - prev} ms PCM (underrun) -> chèn khoảng lặng, chờ prebuffer lại.`);
        return 0;
      }
      setLastEvent(`AAudio/AudioTrack rút ${ms} ms PCM để phát.`);
      return prev - ms;
    });
  };

  const resetAudio = () => {
    setFillMs(0);
    setPrimed(false);
    setUnderruns(0);
    setDrops(0);
    setLastEvent('Đã đặt lại AudioRing về 0 ms.');
  };

  const fillPercent = Math.round((fillMs / CAPACITY_MS) * 100);

  return (
    <div className="space-y-12">
      <div className="space-y-1.5">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-[#0F172A] text-balance">
          Mô phỏng giao thức AAP & AudioRing ngay trên trình duyệt
        </h1>
        <p className="text-sm text-[#475569] max-w-2xl">
          Kiểm thử trực tiếp thuật toán chia mảnh frame của <code className="font-mono text-xs text-[#0F172A]">ohu-proto/src/frame.rs</code> và cơ chế prebuffer chống nổ tiếng của <code className="font-mono text-xs text-[#0F172A]">ohu-media/src/audio_ring.rs</code>.
        </p>
      </div>

      {/* Frame Encoder Simulator */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-[#0F172A]">
            01. Bộ chia mảnh & đóng gói Header AAP (Zero-Copy Wire Format)
          </h2>
          <span className="font-mono text-xs text-[#64748B] tabular-nums">
            {parsedBytes.length} bytes payload · {fragments.length} mảnh
          </span>
        </div>

        <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#475569] block">Kênh AAP</label>
                <select
                  value={channel}
                  onChange={(e) => setChannel(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#B45309]/30 focus:border-[#B45309]"
                >
                  {CHANNELS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#475569] block">
                  Giới hạn mảnh ({maxFrag} B)
                </label>
                <input
                  type="range"
                  min={8}
                  max={32}
                  step={2}
                  value={maxFrag}
                  onChange={(e) => setMaxFrag(Number(e.target.value))}
                  className="w-full mt-2 accent-[#B45309]"
                />
              </div>
            </div>

            <div className="flex items-center gap-5 text-sm">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={encrypted}
                  onChange={(e) => setEncrypted(e.target.checked)}
                  className="w-4 h-4 accent-[#B45309] rounded"
                />
                <span>ENCRYPTED (0x08)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={control}
                  onChange={(e) => setControl(e.target.checked)}
                  className="w-4 h-4 accent-[#B45309] rounded"
                />
                <span>CONTROL (0x04)</span>
              </label>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#475569] block">
                Dữ liệu payload (hex, cách bằng dấu cách)
              </label>
              <textarea
                rows={4}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#B45309]/30 focus:border-[#B45309]"
              />
            </div>
          </div>

          <div className="lg:col-span-7 space-y-3">
            <div className="text-xs font-medium text-[#475569]">
              Kết quả đóng gói wire format (mô phỏng chính xác <code className="font-mono text-[#0F172A]">split_and_encode</code>)
            </div>
            <div className="bg-[#0B1220] rounded-lg divide-y divide-[#1E293B] overflow-hidden">
              {fragments.map((frag) => (
                <div key={frag.index} className="p-4 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                    <span className="text-[#FCD34D]">
                      Mảnh {frag.index}/{fragments.length} · flags={frag.flagsHex} ({frag.flagsLabel})
                    </span>
                    <span className="text-[#94A3B8] tabular-nums">
                      len={frag.payloadLen} B
                      {frag.totalLenField !== null ? ` · total=${frag.totalLenField} B` : ''}
                    </span>
                  </div>
                  <div className="font-mono text-[13px] break-all">
                    <span className="text-[#FDBA74]">{frag.headerHex}</span>
                    {frag.previewHex && (
                      <span className="text-[#93C5FD]"> {frag.previewHex}{frag.payloadLen > 12 ? ' ...' : ''}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <p className="text-xs text-[#64748B]">
              Ghi chú màu: <span className="font-mono text-[#B45309]">Cam</span> là header 4 byte (hoặc 8 byte khi có total_len ở mảnh đầu của gói chia nhỏ), <span className="font-mono text-[#1D4ED8]">Xanh</span> là dữ liệu payload.
            </p>
          </div>
        </div>
      </section>

      {/* Audio Ring Buffer Simulator */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-[#0F172A]">
            02. Mô phỏng bộ đệm vòng âm thanh lock-free (PCM 48kHz stereo)
          </h2>
          <span className="font-mono text-xs text-[#475569] tabular-nums">
            Trạng thái: {primed ? 'Đang phát' : 'Đang nạp prebuffer'} · {fillMs}/{CAPACITY_MS} ms ({fillPercent}%)
          </span>
        </div>

        <div className="p-6 space-y-6">
          <div className="relative h-8 bg-[#E2E8F0] rounded-md overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${primed ? 'bg-[#15803D]' : 'bg-[#B45309]'}`}
              style={{ width: `${fillPercent}%` }}
            />
            <div
              className="absolute top-0 bottom-0 w-px bg-[#0F172A]"
              style={{ left: `${(PREBUFFER_MS / CAPACITY_MS) * 100}%` }}
              title={`Ngưỡng prebuffer ${PREBUFFER_MS} ms`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => pushAudio(20)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#B45309] rounded-md hover:bg-[#92400E] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                Nạp +20 ms (USB/Wi-Fi)
              </button>
              <button
                type="button"
                onClick={() => pushAudio(45)}
                className="px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors cursor-pointer whitespace-nowrap"
              >
                Nạp burst +45 ms
              </button>
              <button
                type="button"
                onClick={() => popAudio(20)}
                className="px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors cursor-pointer whitespace-nowrap"
              >
                Phát -20 ms (AAudio)
              </button>
              <button
                type="button"
                onClick={resetAudio}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Đặt lại
              </button>
            </div>

            <div className="flex items-center gap-5 text-xs font-mono tabular-nums text-[#475569]">
              <span>Underrun: <strong className="text-[#0F172A]">{underruns}</strong></span>
              <span>Drop: <strong className="text-[#0F172A]">{drops} ms</strong></span>
            </div>
          </div>

          <p className="text-sm text-[#334155] border-t border-[#E2E8F0] pt-4">
            {lastEvent}
          </p>
        </div>
      </section>

      <VpuRecoverySimulator />
    </div>
  );
}

type SocId = 'rockchip' | 'mediatek' | 'allwinner' | 'snapdragon';
type DecoderTier = 'HW_LOW_LATENCY' | 'HW_SAFE_SYNC' | 'SOFTWARE_RESCUE';

const SOC_LIST: { id: SocId; label: string; riskyLowLatency: boolean; note: string }[] = [
  { id: 'rockchip', label: 'Rockchip RK3328 / PX5', riskyLowLatency: true, note: 'OMX nhạy cảm với KEY_LOW_LATENCY và P-frame thiếu SPS/PPS.' },
  { id: 'mediatek', label: 'MediaTek MT8227L', riskyLowLatency: true, note: 'Dễ treo nếu nạp lại BUFFER_FLAG_CODEC_CONFIG sau csd-0/csd-1.' },
  { id: 'allwinner', label: 'Allwinner T3 / T5', riskyLowLatency: true, note: 'Dễ đen màn hình sau khi Surface đổi kích thước hoặc thoát camera lùi.' },
  { id: 'snapdragon', label: 'Snapdragon 8xx', riskyLowLatency: false, note: 'Hỗ trợ ổn định HW_LOW_LATENCY và đổi tần số khung hình.' },
];

const TIER_META: Record<DecoderTier, { label: string; color: string }> = {
  HW_LOW_LATENCY: { label: 'Tầng 1 · HW Low-Latency', color: 'text-[#15803D]' },
  HW_SAFE_SYNC: { label: 'Tầng 2 · HW Safe Sync', color: 'text-[#B45309]' },
  SOFTWARE_RESCUE: { label: 'Tầng 3 · SW Rescue (c2.android.avc)', color: 'text-[#1D4ED8]' },
};

function VpuRecoverySimulator() {
  const [soc, setSoc] = useState<SocId>('rockchip');
  const [tier, setTier] = useState<DecoderTier>('HW_SAFE_SYNC');
  const [hasCsd, setHasCsd] = useState(true);
  const [awaitingIdr, setAwaitingIdr] = useState(false);
  const [rendered, setRendered] = useState(1840);
  const [droppedBeforeIdr, setDroppedBeforeIdr] = useState(0);
  const [logs, setLogs] = useState<string[]>([
    'Phiên đang chạy bình thường trên Rockchip RK3328 (tự chọn HW_SAFE_SYNC để tránh lỗi KEY_LOW_LATENCY).',
  ]);

  const activeSoc = SOC_LIST.find((s) => s.id === soc) ?? SOC_LIST[0];

  const appendLog = (msg: string) => {
    setLogs((prev) => [msg, ...prev].slice(0, 6));
  };

  const handleSelectSoc = (nextSoc: SocId) => {
    const info = SOC_LIST.find((s) => s.id === nextSoc) ?? SOC_LIST[0];
    setSoc(nextSoc);
    const initialTier: DecoderTier = info.riskyLowLatency ? 'HW_SAFE_SYNC' : 'HW_LOW_LATENCY';
    setTier(initialTier);
    setHasCsd(true);
    setAwaitingIdr(false);
    appendLog(`Đổi SoC sang ${info.label} -> khởi động ở ${TIER_META[initialTier].label}.`);
  };

  const triggerReverseCamera = () => {
    setAwaitingIdr(true);
    appendLog('Thoát camera lùi (surfaceCreated) -> Rust xóa queue cũ, bật cổng chặn IDR và gửi VideoFocusNotification(PROJECTED).');
  };

  const triggerOrphanPFrame = () => {
    if (awaitingIdr || !hasCsd) {
      setDroppedBeforeIdr((d) => d + 1);
      appendLog('Cổng ohu-media::video_sink chặn P-frame lẻ vì chưa có đủ SPS/PPS + IDR -> ngăn treo OMX decoder.');
    } else {
      setRendered((r) => r + 1);
      appendLog('Đã đủ SPS/PPS + IDR -> P-frame được giải mã bình thường.');
    }
  };

  const triggerWatchdogStall = () => {
    const next: DecoderTier =
      tier === 'HW_LOW_LATENCY' ? 'HW_SAFE_SYNC' : 'SOFTWARE_RESCUE';
    setTier(next);
    setAwaitingIdr(true);
    appendLog(`Watchdog phát hiện 0 frame xuất ra sau 2.5s -> tự hạ xuống ${TIER_META[next].label} và yêu cầu IDR mới.`);
  };

  const sendSpsPpsIdr = () => {
    setHasCsd(true);
    setAwaitingIdr(false);
    setRendered((r) => r + 1);
    appendLog('Nhận đủ SPS (csd-0) + PPS (csd-1) + IDR -> mở cổng, MediaCodec xuất hình sạch trở lại.');
  };

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
      <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h2 className="font-display text-base font-semibold text-[#0F172A]">
          03. Mô phỏng tự sửa lỗi màn hình đen VPU (Rust Gate + ResilientVideoDecoder)
        </h2>
        <span className={`font-mono text-xs font-medium ${TIER_META[tier].color}`}>
          {TIER_META[tier].label}
        </span>
      </div>

      <div className="p-6 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {SOC_LIST.map((item) => {
            const active = item.id === soc;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSoc(item.id)}
                className={`text-left px-3.5 py-2.5 rounded-md border text-xs transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#F8FAFC] border-[#0F172A] text-[#0F172A] font-medium'
                    : 'bg-white border-[#E2E8F0] text-[#475569] hover:border-[#94A3B8]'
                }`}
              >
                <div>{item.label}</div>
                <div className="text-[11px] text-[#64748B] mt-0.5 font-normal">
                  {item.riskyLowLatency ? 'Tắt KEY_LOW_LATENCY mặc định' : 'Bật KEY_LOW_LATENCY'}
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-y border-[#E2E8F0] py-4 text-xs font-mono tabular-nums text-[#475569]">
          <div className="flex flex-wrap items-center gap-5">
            <span>CSD (SPS/PPS): <strong className="text-[#0F172A]">{hasCsd ? 'Đủ' : 'Thiếu'}</strong></span>
            <span>Cổng IDR: <strong className={awaitingIdr ? 'text-[#B45309]' : 'text-[#15803D]'}>{awaitingIdr ? 'Đang chờ IDR' : 'Mở'}</strong></span>
            <span>Đã xuất hình: <strong className="text-[#0F172A]">{rendered} frame</strong></span>
            <span>P-frame bị chặn: <strong className="text-[#0F172A]">{droppedBeforeIdr}</strong></span>
          </div>
          <span className="font-sans text-xs text-[#64748B]">{activeSoc.note}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={triggerReverseCamera}
            className="px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors cursor-pointer whitespace-nowrap"
          >
            Thoát camera lùi (Surface mới)
          </button>
          <button
            type="button"
            onClick={triggerOrphanPFrame}
            className="px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors cursor-pointer whitespace-nowrap"
          >
            Gửi P-frame lẻ
          </button>
          <button
            type="button"
            onClick={triggerWatchdogStall}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#B45309] rounded-md hover:bg-[#92400E] transition-colors cursor-pointer whitespace-nowrap"
          >
            Giả lập treo VPU (2.5s)
          </button>
          <button
            type="button"
            onClick={sendSpsPpsIdr}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] transition-colors cursor-pointer whitespace-nowrap"
          >
            Phone gửi SPS + PPS + IDR
          </button>
        </div>

        <div className="bg-[#0B1220] rounded-lg p-4 space-y-1.5 font-mono text-xs text-[#E2E8F0]">
          {logs.map((line, i) => (
            <div key={i} className={i === 0 ? 'text-[#FDE68A]' : 'text-[#94A3B8]'}>
              {line}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
