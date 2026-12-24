import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import type { FileLanguage, GeneratedFile, WorkspaceOptions } from '../data/rustWorkspace';
import { downloadSingleFile } from '../utils/exportZip';

interface WorkspaceSectionProps {
  options: WorkspaceOptions;
  onChangeOptions: (next: WorkspaceOptions) => void;
  files: GeneratedFile[];
  onDownloadZip: () => Promise<void>;
  isDownloading: boolean;
}

const GROUP_LABELS: Record<GeneratedFile['group'], string> = {
  mazda: 'Mazda Connect (i.MX6 Linux)',
  workspace: 'Workspace & Script',
  core: 'Lõi Rust & Protobuf',
  android: 'Cầu nối Android (JNI / Kotlin)',
  cli: 'Công cụ CLI / Benchmark',
};

const GROUP_ORDER: GeneratedFile['group'][] = ['mazda', 'workspace', 'core', 'android', 'cli'];

const RUST_KEYWORDS = new Set([
  'pub', 'fn', 'let', 'mut', 'struct', 'enum', 'impl', 'trait', 'use', 'mod',
  'const', 'return', 'if', 'else', 'match', 'for', 'in', 'async', 'await', 'while',
  'loop', 'break', 'unsafe', 'extern', 'where', 'true', 'false', 'Some', 'None',
  'Ok', 'Err', 'Self', 'self', 'as', 'ref', 'move', 'type', 'dyn',
]);

const KOTLIN_KEYWORDS = new Set([
  'package', 'import', 'class', 'fun', 'val', 'var', 'private', 'override',
  'return', 'if', 'else', 'companion', 'object', 'init', 'external', 'null', 'true', 'false',
]);

const PROTO_KEYWORDS = new Set([
  'syntax', 'package', 'message', 'optional', 'required', 'repeated',
  'int32', 'int64', 'uint32', 'string', 'bytes', 'bool',
]);

function highlightWithKeywords(line: string, keywords: Set<string>): ReactNode {
  const parts = line.split(/("[^"]*"|\b[A-Za-z_][A-Za-z0-9_]*\b)/g);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.startsWith('"') && part.endsWith('"')) {
      return (
        <span key={i} className="text-[#86EFAC]">
          {part}
        </span>
      );
    }
    if (keywords.has(part)) {
      return (
        <span key={i} className="text-[#FDBA74] font-medium">
          {part}
        </span>
      );
    }
    if (/^[A-Z][A-Za-z0-9_]*$/.test(part)) {
      return (
        <span key={i} className="text-[#93C5FD]">
          {part}
        </span>
      );
    }
    return (
      <span key={i} className="text-[#E2E8F0]">
        {part}
      </span>
    );
  });
}

function renderHighlightedLine(line: string, lang: FileLanguage): ReactNode {
  const trimmed = line.trimStart();

  if (lang === 'markdown') {
    if (trimmed.startsWith('#')) {
      return <span className="text-[#FDE68A] font-medium">{line}</span>;
    }
    if (trimmed.startsWith('```')) {
      return <span className="text-[#64748B]">{line}</span>;
    }
    return <span className="text-[#E2E8F0]">{line}</span>;
  }

  if (lang === 'bash' || lang === 'yaml') {
    if (trimmed.startsWith('#')) {
      return <span className="text-[#64748B] italic">{line}</span>;
    }
    if (lang === 'yaml') {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0 && !trimmed.startsWith('-')) {
        return (
          <>
            <span className="text-[#93C5FD]">{line.slice(0, colonIdx)}</span>
            <span className="text-[#94A3B8]">:</span>
            <span className="text-[#A7F3D0]">{line.slice(colonIdx + 1)}</span>
          </>
        );
      }
      return <span className="text-[#E2E8F0]">{line}</span>;
    }
    return highlightWithKeywords(
      line,
      new Set(['set', 'case', 'in', 'if', 'then', 'fi', 'esac', 'echo', 'exit', 'command'])
    );
  }

  if (lang === 'toml') {
    if (trimmed.startsWith('#')) {
      return <span className="text-[#64748B] italic">{line}</span>;
    }
    if (trimmed.startsWith('[')) {
      return <span className="text-[#FCD34D] font-medium">{line}</span>;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex > 0) {
      return (
        <>
          <span className="text-[#93C5FD]">{line.slice(0, eqIndex)}</span>
          <span className="text-[#94A3B8]">=</span>
          <span className="text-[#A7F3D0]">{line.slice(eqIndex + 1)}</span>
        </>
      );
    }
    return <span className="text-[#E2E8F0]">{line}</span>;
  }

  if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
    return <span className="text-[#64748B] italic">{line}</span>;
  }
  if (trimmed.startsWith('#[') || trimmed.startsWith('@')) {
    return <span className="text-[#FCD34D]">{line}</span>;
  }

  if (lang === 'kotlin') return highlightWithKeywords(line, KOTLIN_KEYWORDS);
  if (lang === 'proto') return highlightWithKeywords(line, PROTO_KEYWORDS);
  return highlightWithKeywords(line, RUST_KEYWORDS);
}

export function WorkspaceSection({
  options,
  onChangeOptions,
  files,
  onDownloadZip,
  isDownloading,
}: WorkspaceSectionProps) {
  const [activePath, setActivePath] = useState<string>('README.md');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!files.some((f) => f.path === activePath)) {
      setActivePath(files[0]?.path ?? 'Cargo.toml');
    }
  }, [files, activePath]);

  const activeFile = files.find((f) => f.path === activePath) ?? files[0];
  const lines = activeFile ? activeFile.content.split('\n') : [];

  const totalLines = useMemo(
    () => files.reduce((sum, f) => sum + f.content.split('\n').length, 0),
    [files]
  );

  const groupedFiles = useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        label: GROUP_LABELS[group],
        items: files.filter((f) => f.group === group),
      })).filter((g) => g.items.length > 0),
    [files]
  );

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-xs font-mono text-[#64748B] tabular-nums">
            {files.length} tệp · {totalLines.toLocaleString('vi-VN')} dòng mã · Cargo + Protobuf + JNI + Kotlin
          </p>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-[#0F172A] text-balance">
            Bản viết lại lõi OpenHeadunit bằng Rust
          </h1>
          <p className="text-sm text-[#475569] max-w-2xl">
            Bao gồm đầy đủ giao thức đóng/mở frame AAP zero-copy, lược đồ Protobuf, mã hóa TLS non-blocking, USB AOA 2.0, AudioRing lock-free, cầu nối JNI an toàn, vỏ Kotlin <code className="font-mono text-xs text-[#0F172A]">NativeCore.kt</code> và script build.
          </p>
        </div>

        <button
          type="button"
          onClick={onDownloadZip}
          disabled={isDownloading}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#B45309] rounded-md hover:bg-[#92400E] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          {isDownloading ? 'Đang đóng gói...' : 'Tải toàn bộ dự án (.zip)'}
        </button>
      </div>

      {/* Detected Mazda Connect Hardware Target */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden grid grid-cols-1 md:grid-cols-12 items-stretch">
        <div className="md:col-span-4 bg-[#0B1220] overflow-hidden">
          <img
            src="/assets/aistudio/02c049ffc2b441ea18a5_5df3ed66.jpg"
            alt="Màn hình System Update Mazda Connect hiển thị OS Version 59.00.545 4A N"
            className="w-full h-44 md:h-full object-cover"
          />
        </div>
        <div className="md:col-span-8 p-5 sm:p-6 flex flex-col justify-between gap-3">
          <div className="space-y-1.5">
            <div className="text-xs font-mono text-[#92400E]">
              Thiết bị mục tiêu đã nhận diện · OS 59.00.545 4A N · Fail Safe 59.00.545
            </div>
            <h2 className="font-display text-lg font-semibold text-[#0F172A]">
              Đây là Mazda Connect CMU150 (Linux i.MX6), không phải đầu Android
            </h2>
            <p className="text-sm text-[#475569] leading-relaxed">
              Thiết bị này dùng CPU NXP i.MX6 (ARMv7 Cortex-A9 + NEON), RAM khoảng 1 GB và màn hình 800×480 — không thể cài file APK Android. Bản Rust <code className="font-mono text-xs text-[#0F172A]">ohu-mazda</code> đã được cấu hình biên dịch thẳng sang Linux ARMv7 dùng GStreamer VPU (<code className="font-mono text-xs text-[#0F172A]">imxvpudec</code> / <code className="font-mono text-xs text-[#0F172A]">vpudec</code>) và chế độ 1 luồng tiết kiệm RAM.
            </p>
          </div>
          <p className="text-xs text-[#64748B] border-t border-[#E2E8F0] pt-3">
            Lưu ý an toàn: Firmware <span className="font-mono text-[#0F172A]">59.00.545</span> đã khóa cài script USB tự động (cần mở SSH/autorun qua Serial UART), hoặc nâng cấp bộ Hub USB CarPlay/Android Auto chính hãng nếu muốn ổn định 100% không cần can thiệp phần mềm.
          </p>
        </div>
      </section>

      {/* Interactive Configurator */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg px-6 py-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-5 text-sm">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={options.includeMazdaCmu}
              onChange={(e) => onChangeOptions({ ...options, includeMazdaCmu: e.target.checked })}
              className="w-4 h-4 accent-[#B45309] rounded"
            />
            <span className="font-medium text-[#0F172A]">Mazda CMU150 (i.MX6)</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={options.useRusb}
              onChange={(e) => onChangeOptions({ ...options, useRusb: e.target.checked })}
              className="w-4 h-4 accent-[#B45309] rounded"
            />
            <span className="text-[#0F172A]">USB AOA (rusb)</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={options.useAudioRing}
              onChange={(e) => onChangeOptions({ ...options, useAudioRing: e.target.checked })}
              className="w-4 h-4 accent-[#B45309] rounded"
            />
            <span className="text-[#0F172A]">Audio RingBuf</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={options.includeJni}
              onChange={(e) => onChangeOptions({ ...options, includeJni: e.target.checked })}
              className="w-4 h-4 accent-[#B45309] rounded"
            />
            <span className="text-[#0F172A]">JNI & NativeCore.kt</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={options.includeLinuxCli}
              onChange={(e) => onChangeOptions({ ...options, includeLinuxCli: e.target.checked })}
              className="w-4 h-4 accent-[#B45309] rounded"
            />
            <span className="text-[#0F172A]">CLI Benchmark Linux</span>
          </label>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs text-[#64748B]">TLS backend:</span>
          <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/70 rounded-md">
            <button
              type="button"
              onClick={() => onChangeOptions({ ...options, tlsBackend: 'openssl' })}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                options.tlsBackend === 'openssl'
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              openssl-sys
            </button>
            <button
              type="button"
              onClick={() => onChangeOptions({ ...options, tlsBackend: 'rustls' })}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                options.tlsBackend === 'rustls'
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              rustls
            </button>
          </div>
        </div>
      </section>

      {/* Grouped File Tree + Code Viewer */}
      <section className="grid grid-cols-1 lg:grid-cols-12 border border-[#E2E8F0] rounded-lg overflow-hidden bg-white">
        <aside className="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-[#E2E8F0] bg-[#F8FAFC] p-3 max-h-[660px] overflow-y-auto space-y-4">
          {groupedFiles.map((group) => (
            <div key={group.group} className="space-y-1">
              <div className="px-2 text-[11px] font-medium text-[#64748B]">
                {group.label}
              </div>
              <nav className="space-y-0.5" aria-label={group.label}>
                {group.items.map((file) => {
                  const active = file.path === activeFile?.path;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => setActivePath(file.path)}
                      className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-mono transition-colors flex items-center gap-2 cursor-pointer ${
                        active
                          ? 'bg-white text-[#0F172A] font-medium shadow-sm border border-[#E2E8F0]'
                          : 'text-[#475569] hover:bg-white/70 hover:text-[#0F172A] border border-transparent'
                      }`}
                    >
                      <FileCode2
                        className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#B45309]' : 'text-[#94A3B8]'}`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{file.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
          ))}
        </aside>

        <div className="lg:col-span-9 flex flex-col min-w-0">
          {activeFile && (
            <>
              <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-mono text-sm font-medium text-[#0F172A] truncate">
                    {activeFile.path}
                    <span className="ml-2 text-xs text-[#64748B] tabular-nums">
                      ({lines.length} dòng)
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B]">
                    {activeFile.summary} · Thay thế: {activeFile.replaces}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                        Đã chép
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        Sao chép
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadSingleFile(activeFile)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Tải tệp
                  </button>
                </div>
              </div>

              <div className="bg-[#0B1220] text-[#E2E8F0] overflow-x-auto code-scroll max-h-[600px]">
                <pre className="p-5 font-mono text-[13px] leading-6 min-w-max">
                  {lines.map((line, index) => (
                    <div key={index} className="table-row">
                      <span className="table-cell pr-5 text-right text-[#475569] select-none tabular-nums w-10">
                        {index + 1}
                      </span>
                      <span className="table-cell whitespace-pre">
                        {renderHighlightedLine(line, activeFile.language)}
                      </span>
                    </div>
                  ))}
                </pre>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
