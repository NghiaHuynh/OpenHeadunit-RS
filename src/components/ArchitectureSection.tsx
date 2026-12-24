import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { ARCH_NODES } from '../data/analysis';

interface ArchitectureSectionProps {
  onOpenWorkspace: () => void;
}

export function ArchitectureSection({ onOpenWorkspace }: ArchitectureSectionProps) {
  const [selectedId, setSelectedId] = useState<string>(ARCH_NODES[0].id);
  const [mode, setMode] = useState<'hybrid' | 'legacy'>('hybrid');

  const selectedNode = ARCH_NODES.find((n) => n.id === selectedId) ?? ARCH_NODES[0];

  return (
    <div className="space-y-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-[#0F172A] text-balance">
            Kiến trúc lai: lõi Rust, vỏ nền tảng mỏng
          </h1>
          <p className="text-sm text-[#475569] max-w-2xl">
            Nhấn vào từng khối trong luồng dữ liệu để xem cách dữ liệu di chuyển, quản lý bộ nhớ và điểm khác biệt giữa bản gốc và bản viết lại lõi.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/70 rounded-lg shrink-0 self-start">
          <button
            type="button"
            onClick={() => setMode('hybrid')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'hybrid'
                ? 'bg-white text-[#0F172A] shadow-sm'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Kiến trúc Rust lai
          </button>
          <button
            type="button"
            onClick={() => setMode('legacy')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'legacy'
                ? 'bg-white text-[#0F172A] shadow-sm'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Bản gốc hiện tại
          </button>
        </div>
      </div>

      {/* Interactive Pipeline Diagram */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 lg:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-[#475569]">
          <p className="font-medium text-[#0F172A]">
            {mode === 'hybrid'
              ? 'Luồng dữ liệu zero-copy: Android/Linux chỉ nhận dữ liệu đã bóc tách'
              : 'Luồng dữ liệu cũ: dữ liệu đi qua nhiều lần cấp phát heap và ranh giới JNI'}
          </p>
          <div className="flex items-center gap-4">
            <span>
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#B45309] mr-1.5 align-middle" />
              Lõi Rust
            </span>
            <span>
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#1D4ED8] mr-1.5 align-middle" />
              Biên FFI / Phần cứng
            </span>
            <span>
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#475569] mr-1.5 align-middle" />
              Vỏ nền tảng
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-stretch">
          {ARCH_NODES.map((node, idx) => {
            const isSelected = node.id === selectedId;
            const accentTop =
              mode === 'legacy'
                ? 'border-t-[#94A3B8]'
                : node.layer === 'rust'
                  ? 'border-t-[#B45309]'
                  : node.layer === 'ffi'
                    ? 'border-t-[#1D4ED8]'
                    : 'border-t-[#475569]';

            return (
              <div key={node.id} className="relative flex flex-col">
                <button
                  type="button"
                  onClick={() => setSelectedId(node.id)}
                  className={`flex-1 text-left p-4 rounded-md border border-t-2 transition-colors cursor-pointer ${accentTop} ${
                    isSelected
                      ? 'bg-[#F8FAFC] border-[#0F172A] shadow-sm'
                      : 'bg-white border-[#E2E8F0] hover:border-[#94A3B8] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="font-mono text-[11px] text-[#64748B] tabular-nums">
                    0{idx + 1}
                  </div>
                  <div className="font-display text-sm font-semibold text-[#0F172A] mt-1">
                    {node.label}
                  </div>
                  <div className="font-mono text-[11px] text-[#475569] mt-1 truncate">
                    {mode === 'hybrid' ? node.sublabel : 'Kotlin / JNI / C'}
                  </div>
                </button>
              </div>
            );
          })}
        </div>

        <div className="pt-6 border-t border-[#E2E8F0] grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5 space-y-3">
            <div className="text-xs text-[#64748B]">
              {selectedNode.layer === 'rust'
                ? 'Phân tầng lõi Rust'
                : selectedNode.layer === 'ffi'
                  ? 'Phân tầng cầu nối phần cứng'
                  : 'Phân tầng giao diện hệ điều hành'}
            </div>
            <h2 className="font-display text-xl font-semibold text-[#0F172A]">
              {selectedNode.label} — {selectedNode.sublabel}
            </h2>
            <p className="text-sm text-[#475569] leading-relaxed">
              {selectedNode.summary}
            </p>
            <button
              type="button"
              onClick={onOpenWorkspace}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#B45309] hover:text-[#92400E] transition-colors cursor-pointer pt-1"
            >
              Xem mã Rust tương ứng
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[#64748B]">Hiện tại (Kotlin / C)</div>
              <p className="text-sm text-[#0F172A] leading-relaxed">{selectedNode.kotlinOld}</p>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[#92400E]">Đề xuất (Rust)</div>
              <p className="text-sm text-[#0F172A] leading-relaxed">{selectedNode.rustNew}</p>
            </div>
            <div className="space-y-1.5 pt-4 border-t border-[#E2E8F0]">
              <div className="text-xs font-medium text-[#64748B]">Mô hình bộ nhớ</div>
              <p className="text-sm text-[#334155] leading-relaxed">{selectedNode.memoryModel}</p>
            </div>
            <div className="space-y-1.5 pt-4 border-t border-[#E2E8F0]">
              <div className="text-xs font-medium text-[#64748B]">Mô hình luồng (Concurrency)</div>
              <p className="text-sm text-[#334155] leading-relaxed">{selectedNode.threadModel}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Design Principles Strip */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-2">
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Một ranh giới JNI mỏng
          </h3>
          <p className="text-sm text-[#475569] leading-relaxed">
            Không gọi qua lại từng gói 64 byte giữa Kotlin và Rust. Dữ liệu chỉ băng qua biên JNI sau khi đã giải mã xong thành frame video hoặc buffer audio lớn.
          </p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-2">
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Tách luồng âm thanh thời gian thực
          </h3>
          <p className="text-sm text-[#475569] leading-relaxed">
            Dùng ring buffer lock-free để bộ đọc USB/Wi-Fi không bao giờ chặn luồng phát AAudio/AudioTrack và ngược lại.
          </p>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-2">
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Dùng chung lõi cho cả Linux
          </h3>
          <p className="text-sm text-[#475569] leading-relaxed">
            Bốn crate đầu (<code className="font-mono text-xs text-[#0F172A]">ohu-proto</code>,{' '}
            <code className="font-mono text-xs text-[#0F172A]">ohu-crypto</code>,{' '}
            <code className="font-mono text-xs text-[#0F172A]">ohu-transport</code>,{' '}
            <code className="font-mono text-xs text-[#0F172A]">ohu-media</code>) hoàn toàn không phụ thuộc Android SDK, biên dịch thẳng trên PC và Raspberry Pi.
          </p>
        </div>
      </section>
    </div>
  );
}
