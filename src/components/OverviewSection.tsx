import { useMemo, useState } from 'react';
import { ArrowRight, ExternalLink, Search } from 'lucide-react';
import {
  HARDWARE_PROFILES,
  SUBSYSTEM_MATRIX,
  TRANSPORT_MODES,
  computePipelineAssessment,
  type HardwareProfileId,
  type MigrationDecision,
  type TransportModeId,
} from '../data/analysis';

interface OverviewSectionProps {
  onNavigate: (tab: 'architecture' | 'workspace' | 'roadmap') => void;
}

type MatrixFilter = 'all' | MigrationDecision;

export function OverviewSection({ onNavigate }: OverviewSectionProps) {
  const [hardware, setHardware] = useState<HardwareProfileId>('budget-headunit');
  const [transport, setTransport] = useState<TransportModeId>('usb-aoa');
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>('all');
  const [query, setQuery] = useState('');

  const activeHw = HARDWARE_PROFILES.find((p) => p.id === hardware) ?? HARDWARE_PROFILES[0];
  const assessment = useMemo(
    () => computePipelineAssessment(hardware, transport),
    [hardware, transport]
  );

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SUBSYSTEM_MATRIX.filter((row) => {
      if (matrixFilter !== 'all' && row.decision !== matrixFilter) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.currentStack.toLowerCase().includes(q) ||
        row.recommended.toLowerCase().includes(q) ||
        row.reason.toLowerCase().includes(q)
      );
    });
  }, [matrixFilter, query]);

  const counts = useMemo(
    () => ({
      all: SUBSYSTEM_MATRIX.length,
      rust: SUBSYSTEM_MATRIX.filter((r) => r.decision === 'rust').length,
      hybrid: SUBSYSTEM_MATRIX.filter((r) => r.decision === 'hybrid').length,
      keep: SUBSYSTEM_MATRIX.filter((r) => r.decision === 'keep').length,
    }),
    []
  );

  return (
    <div className="space-y-12">
      {/* Hero Verdict */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-8 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <p className="text-sm text-[#475569]">
              andreknieriem/open-headunit · Kotlin, Java, JNI C (libusb / OpenSSL)
            </p>
            <h1 className="font-display text-3xl sm:text-4xl lg:text-[2.75rem] font-semibold tracking-tight leading-[1.15] text-[#0F172A] text-balance">
              Nên viết lại lõi giao thức bằng Rust, không nên viết lại toàn bộ ứng dụng.
            </h1>
            <p className="text-base leading-relaxed text-[#475569] max-w-2xl">
              Trên các đầu Android giá rẻ (Rockchip, MediaTek), Rust xử lý dứt điểm tình trạng khựng tiếng, áp lực Garbage Collector và chi phí sao chép bộ nhớ ở tầng USB/TLS/Protobuf. Tuy nhiên, nút thắt lớn nhất của hình ảnh vẫn là driver giải mã phần cứng MediaCodec và độ ổn định Wi-Fi — hai thứ mà việc đổi ngôn ngữ không tự khắc phục được.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('workspace')}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#B45309] rounded-md hover:bg-[#92400E] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Mở khung mã Rust
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('architecture')}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Xem kiến trúc lai
            </button>
            <a
              href="https://github.com/andreknieriem/open-headunit"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2.5 text-sm font-medium text-[#475569] hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
            >
              Kho gốc GitHub
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>

        <aside className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <h2 className="font-display text-base font-semibold text-[#0F172A]">
              Khi nào Rust tạo khác biệt lớn
            </h2>
            <p className="text-sm leading-relaxed text-[#475569]">
              Tóm tắt nhanh để quyết định trước khi đầu tư thời gian viết lại.
            </p>
          </div>
          <dl className="divide-y divide-[#E2E8F0] text-sm">
            <div className="py-3 flex items-baseline justify-between gap-4">
              <dt className="text-[#475569]">Head unit 4 lõi, RAM 2GB</dt>
              <dd className="font-medium text-[#15803D] shrink-0">Hiệu quả cao</dd>
            </div>
            <div className="py-3 flex items-baseline justify-between gap-4">
              <dt className="text-[#475569]">Đưa lên Linux / Raspberry Pi</dt>
              <dd className="font-medium text-[#15803D] shrink-0">Rất phù hợp</dd>
            </div>
            <div className="py-3 flex items-baseline justify-between gap-4">
              <dt className="text-[#475569]">Tablet Android đời mới</dt>
              <dd className="font-medium text-[#15803D] shrink-0">Mạnh khi Zero-Copy</dd>
            </div>
            <div className="py-3 flex items-baseline justify-between gap-4">
              <dt className="text-[#475569]">Sửa lỗi màn hình đen VPU</dt>
              <dd className="font-medium text-[#1D4ED8] shrink-0">Cần CSD + Watchdog</dd>
            </div>
          </dl>
        </aside>
      </section>

      {/* Honest Evaluation Report for Mazda Connect CMU150 59.00.545 4A N */}
      <section className="space-y-6 pt-6 border-t border-[#E2E8F0]">
        <div className="space-y-1.5">
          <p className="text-xs font-mono text-[#92400E]">
            Bản đánh giá kỹ thuật · Mazda Connect CMU150 · OS 59.00.545 4A N (i.MX6 ARMv7, 1 GB RAM, 800×480)
          </p>
          <h2 className="font-display text-2xl font-semibold tracking-tight text-[#0F172A]">
            Đánh giá hoàn thiện bản Rust & so sánh 3 phương án thực tế
          </h2>
          <p className="text-sm text-[#475569] max-w-3xl">
            Bản <code className="font-mono text-xs text-[#0F172A]">ohu-mazda</code> đã viết đủ các module lõi (bắt tay AAP v1.6, ServiceDiscovery 800×480@60, GStreamer VPU cứng, ALSA audio và ánh xạ Commander Knob/evdev). Tuy nhiên, vì môi trường trình duyệt không có bo mạch Mazda để chạy thử thật, các bước liên quan tới chứng chỉ TLS, Serial UART và layer hiển thị JCI bắt buộc phải kiểm chứng trên máy tính Linux và xe thật.
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[720px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                <th className="py-3 px-5">Tiêu chí</th>
                <th className="py-3 px-4">Hub USB chính hãng Mazda</th>
                <th className="py-3 px-4">Mazda AIO Tweaks (Linux)</th>
                <th className="py-3 px-4">Tự build ohu-mazda (Rust)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-sm">
              <tr>
                <td className="py-3.5 px-5 font-medium text-[#0F172A]">Mượt & ổn định lâu dài</td>
                <td className="py-3.5 px-4 text-[#15803D] font-medium">Cao nhất (gốc hãng)</td>
                <td className="py-3.5 px-4 text-[#475569]">Khá ổn, đôi lúc chậm</td>
                <td className="py-3.5 px-4 text-[#1D4ED8] font-medium">Tốt khi test xong VPU</td>
              </tr>
              <tr>
                <td className="py-3.5 px-5 font-medium text-[#0F172A]">Cần mở Serial UART (fw 59.00.545)</td>
                <td className="py-3.5 px-4 text-[#15803D]">Không cần</td>
                <td className="py-3.5 px-4 text-[#B45309]">Bắt buộc</td>
                <td className="py-3.5 px-4 text-[#B45309]">Bắt buộc</td>
              </tr>
              <tr>
                <td className="py-3.5 px-5 font-medium text-[#0F172A]">Rủi ro lỗi / treo đầu xe</td>
                <td className="py-3.5 px-4 text-[#15803D]">Rất thấp</td>
                <td className="py-3.5 px-4 text-[#B45309]">Trung bình</td>
                <td className="py-3.5 px-4 text-[#DC2626]">Cao khi đang thử nghiệm</td>
              </tr>
              <tr>
                <td className="py-3.5 px-5 font-medium text-[#0F172A]">Nút xoay Commander & Camera lùi</td>
                <td className="py-3.5 px-4 text-[#0F172A]">Tích hợp sẵn gốc</td>
                <td className="py-3.5 px-4 text-[#475569]">Tùy cấu hình</td>
                <td className="py-3.5 px-4 text-[#475569]">Đã viết evdev, cần map đúng node</td>
              </tr>
              <tr>
                <td className="py-3.5 px-5 font-medium text-[#0F172A]">Công sức & yêu cầu kỹ thuật</td>
                <td className="py-3.5 px-4 text-[#0F172A]">Thấp (thay phần cứng + fw v70/v74)</td>
                <td className="py-3.5 px-4 text-[#475569]">Trung bình</td>
                <td className="py-3.5 px-4 text-[#475569]">Cao (Linux PC, cross-compile, SSH)</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2">
            <h3 className="font-display text-sm font-semibold text-[#0F172A]">
              Đã viết xong trong gói mã nguồn (Tải ZIP)
            </h3>
            <ul className="space-y-1.5 text-sm text-[#475569] list-disc list-inside">
              <li><code className="font-mono text-xs text-[#0F172A]">handshake.rs</code>: bắt tay AAP v1.6, ServiceDiscovery 800×480@60, VideoFocus.</li>
              <li><code className="font-mono text-xs text-[#0F172A]">gst_sink.rs</code>: tự dò <code className="font-mono text-xs text-[#0F172A]">imxvpudec</code>/<code className="font-mono text-xs text-[#0F172A]">vpudec</code> và tự restart pipe khi đứt.</li>
              <li><code className="font-mono text-xs text-[#0F172A]">alsa_sink.rs</code>: xuất PCM 48kHz stereo qua <code className="font-mono text-xs text-[#0F172A]">aplay</code> (buffer 45ms).</li>
              <li><code className="font-mono text-xs text-[#0F172A]">input_evdev.rs</code>: ánh xạ cảm ứng 800×480 và núm xoay Commander Knob.</li>
            </ul>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2">
            <h3 className="font-display text-sm font-semibold text-[#0F172A]">
              Việc bắt buộc kiểm thử trên máy tính & xe thật
            </h3>
            <ul className="space-y-1.5 text-sm text-[#475569] list-disc list-inside">
              <li>Chạy <code className="font-mono text-xs text-[#0F172A]">cargo test --workspace</code> và biên dịch chéo <code className="font-mono text-xs text-[#0F172A]">./mazda/build-mazda-cmu.sh</code>.</li>
              <li>Mở quyền SSH/autorun qua Serial UART trên firmware <code className="font-mono text-xs text-[#0F172A]">59.00.545 4A N</code>.</li>
              <li>Nạp chứng chỉ client TLS Android Auto hợp lệ nếu điện thoại từ chối tự ký.</li>
              <li>Kiểm tra đúng node <code className="font-mono text-xs text-[#0F172A]">/dev/input/event*</code> và layer hiển thị JCI tránh che video.</li>
            </ul>
          </div>
        </div>
      </section>

      {/* Deep Optimization for Modern Android Tablets */}
      <section className="space-y-5 pt-6 border-t border-[#E2E8F0]">
        <div className="space-y-1.5">
          <h2 className="font-display text-2xl font-semibold tracking-tight text-[#0F172A]">
            Tối ưu tối đa cho tablet Android đời mới (Android 11–15, 90/120Hz)
          </h2>
          <p className="text-sm text-[#475569] max-w-2xl">
            Trên Snapdragon/Dimensity đời mới, đổi ngôn ngữ thôi chưa đủ — để mượt hơn rõ rệt và mát máy khi gắn táp-lô, cần đánh đúng 4 nút thắt dưới đây (đã có sẵn trong gói tải ZIP).
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2">
            <div className="font-mono text-xs text-[#92400E]">Zero-Copy Video</div>
            <h3 className="font-display text-sm font-semibold text-[#0F172A]">
              DirectByteBuffer 1080p60
            </h3>
            <p className="text-sm text-[#475569] leading-relaxed">
              Dùng <code className="font-mono text-xs text-[#0F172A]">popVideoFrameIntoDirect</code> ghi thẳng vào vùng nhớ gốc, bỏ 60 lần cấp phát mảng byte/giây trên JVM heap.
            </p>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2">
            <div className="font-mono text-xs text-[#92400E]">Hiển thị HWC</div>
            <h3 className="font-display text-sm font-semibold text-[#0F172A]">
              SurfaceView + khóa 60Hz
            </h3>
            <p className="text-sm text-[#475569] leading-relaxed">
              Dùng <code className="font-mono text-xs text-[#0F172A]">setFrameRate(60f)</code> tránh giật khung lệch nhịp trên màn hình 90Hz/120Hz và bỏ qua lớp ghép GPU.
            </p>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2">
            <div className="font-mono text-xs text-[#92400E]">Âm thanh nhanh</div>
            <h3 className="font-display text-sm font-semibold text-[#0F172A]">
              Low-Latency AudioTrack / AAudio
            </h3>
            <p className="text-sm text-[#475569] leading-relaxed">
              Bật <code className="font-mono text-xs text-[#0F172A]">PERFORMANCE_MODE_LOW_LATENCY</code> với chunk 10ms kéo từ <code className="font-mono text-xs text-[#0F172A]">AudioRing</code> không khóa.
            </p>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2">
            <div className="font-mono text-xs text-[#92400E]">Wi-Fi 5/6 & Nhiệt</div>
            <h3 className="font-display text-sm font-semibold text-[#0F172A]">
              Gom cảm ứng & thermal headroom
            </h3>
            <p className="text-sm text-[#475569] leading-relaxed">
              Giới hạn tần suất <code className="font-mono text-xs text-[#0F172A]">ACTION_MOVE</code> từ màn 240Hz, tăng đệm TCP 512 KiB và chủ động hạ 720p khi nắng nóng.
            </p>
          </div>
        </div>
      </section>

      {/* Interactive Hardware & Transport Bottleneck Explorer */}
      <section className="space-y-6 pt-6 border-t border-[#E2E8F0]">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-[#0F172A]">
              Phân tích nút thắt theo thiết bị & kết nối
            </h2>
            <p className="text-sm text-[#475569] max-w-2xl">
              Chọn cấu hình mục tiêu để xem giai đoạn nào Rust tối ưu thực sự và giai đoạn nào bị giới hạn bởi phần cứng hoặc sóng Wi-Fi.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="text-xs font-medium text-[#475569] block">
              Thiết bị chạy receiver
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 bg-[#E2E8F0]/70 rounded-lg">
              {HARDWARE_PROFILES.map((profile) => {
                const active = profile.id === hardware;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    onClick={() => setHardware(profile.id)}
                    className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap truncate cursor-pointer ${
                      active
                        ? 'bg-white text-[#0F172A] shadow-sm'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {profile.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-[#475569] block">
              Phương thức kết nối
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 bg-[#E2E8F0]/70 rounded-lg">
              {TRANSPORT_MODES.map((mode) => {
                const active = mode.id === transport;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setTransport(mode.id)}
                    className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap truncate cursor-pointer ${
                      active
                        ? 'bg-white text-[#0F172A] shadow-sm'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <p className="text-sm text-[#0F172A]">
              <span className="font-semibold">{activeHw.label}</span>
              <span className="mx-2 text-[#94A3B8]">·</span>
              <span className="text-[#475569]">{activeHw.chipExample}</span>
            </p>
            <p className="text-xs text-[#475569] tabular-nums shrink-0">
              Rủi ro khựng do GC: <span className="font-medium text-[#0F172A]">{activeHw.gcRisk}</span>
            </p>
          </div>

          <div className="divide-y divide-[#E2E8F0]">
            {assessment.map((item) => {
              const barColor =
                item.limitedBy === 'Rust giải quyết tốt'
                  ? 'bg-[#B45309]'
                  : item.limitedBy === 'Giới hạn mạng'
                    ? 'bg-[#DC2626]'
                    : 'bg-[#475569]';
              const labelColor =
                item.limitedBy === 'Rust giải quyết tốt'
                  ? 'text-[#92400E]'
                  : item.limitedBy === 'Giới hạn mạng'
                    ? 'text-[#B91C1C]'
                    : 'text-[#334155]';

              return (
                <div
                  key={item.id}
                  className="px-6 py-4 grid grid-cols-1 lg:grid-cols-12 gap-3 lg:gap-6 items-center hover:bg-[#F8FAFC] transition-colors"
                >
                  <div className="lg:col-span-3 space-y-0.5">
                    <div className="text-sm font-medium text-[#0F172A]">{item.stage}</div>
                    <div className={`text-xs font-medium ${labelColor}`}>{item.limitedBy}</div>
                  </div>
                  <div className="lg:col-span-3 flex items-center gap-3">
                    <div className="w-full h-2 bg-[#E2E8F0] rounded-sm overflow-hidden">
                      <div
                        className={`h-full ${barColor} transition-all duration-300`}
                        style={{ width: `${item.bottleneckWeight}%` }}
                      />
                    </div>
                    <span className="font-mono text-xs text-[#475569] tabular-nums w-9 text-right shrink-0">
                      {item.bottleneckWeight}%
                    </span>
                  </div>
                  <p className="lg:col-span-6 text-sm text-[#475569] leading-relaxed">
                    {item.note}
                  </p>
                </div>
              );
            })}
          </div>

          <div className="px-6 py-4 bg-[#F8FAFC] border-t border-[#E2E8F0]">
            <p className="text-sm text-[#334155] leading-relaxed">
              <span className="font-semibold text-[#0F172A]">Kết luận cho cấu hình này: </span>
              {activeHw.summary}
            </p>
          </div>
        </div>
      </section>

      {/* Layer-by-Layer Matrix */}
      <section className="space-y-5 pt-6 border-t border-[#E2E8F0]">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-[#0F172A]">
              Bảng quyết định từng thành phần
            </h2>
            <p className="text-sm text-[#475569]">
              Đánh giá mức độ lợi ích thực tế và công sức chuyển đổi của 9 phân hệ chính trong kho mã nguồn.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search
                className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Tìm phân hệ, crate..."
                className="pl-9 pr-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#B45309]/30 focus:border-[#B45309] w-56"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/70 rounded-lg overflow-x-auto">
              {(
                [
                  { id: 'all', label: `Tất cả (${counts.all})` },
                  { id: 'rust', label: `Chuyển Rust (${counts.rust})` },
                  { id: 'hybrid', label: `Lai (${counts.hybrid})` },
                  { id: 'keep', label: `Giữ nguyên (${counts.keep})` },
                ] as const
              ).map((tab) => {
                const active = matrixFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMatrixFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                      active
                        ? 'bg-white text-[#0F172A] shadow-sm'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[780px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                <th className="py-3 px-5">Phân hệ</th>
                <th className="py-3 px-4">Hiện tại</th>
                <th className="py-3 px-4">Đề xuất</th>
                <th className="py-3 px-4">Quyết định</th>
                <th className="py-3 px-4 text-right">Lợi ích</th>
                <th className="py-3 px-4 text-right">Công sức</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-sm">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-5 text-center text-[#64748B]">
                    Không tìm thấy phân hệ phù hợp với bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const decisionColor =
                    row.decision === 'rust'
                      ? 'text-[#92400E]'
                      : row.decision === 'hybrid'
                        ? 'text-[#1D4ED8]'
                        : 'text-[#475569]';
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-[#F8FAFC] transition-colors align-top"
                    >
                      <td className="py-4 px-5 max-w-[260px]">
                        <div className="font-medium text-[#0F172A]">{row.name}</div>
                        <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                          {row.reason}
                        </p>
                      </td>
                      <td className="py-4 px-4 text-xs text-[#475569] font-mono max-w-[190px]">
                        {row.currentStack}
                      </td>
                      <td className="py-4 px-4 text-xs text-[#0F172A] font-mono max-w-[210px]">
                        {row.recommended}
                        <p className="font-sans text-[#64748B] mt-1 leading-relaxed">
                          {row.caveat}
                        </p>
                      </td>
                      <td className={`py-4 px-4 text-xs font-semibold whitespace-nowrap ${decisionColor}`}>
                        {row.decisionLabel}
                      </td>
                      <td className="py-4 px-4 text-xs text-[#0F172A] text-right whitespace-nowrap tabular-nums">
                        {row.gainLevel}
                      </td>
                      <td className="py-4 px-4 text-xs text-[#475569] text-right whitespace-nowrap tabular-nums">
                        {row.effort}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
