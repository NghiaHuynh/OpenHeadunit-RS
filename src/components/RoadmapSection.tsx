import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { QUICK_TUNING_TIPS, ROADMAP_PHASES } from '../data/roadmap';

const STORAGE_KEY = 'ohu-rs-roadmap-checked-v1';

export function RoadmapSection() {
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(checked));
    } catch {
      // Ignore storage quota issues in sandboxed browsers.
    }
  }, [checked]);

  const totalTasks = ROADMAP_PHASES.reduce((sum, p) => sum + p.tasks.length, 0);
  const completedTasks = Object.values(checked).filter(Boolean).length;
  const percent = totalTasks === 0 ? 0 : Math.round((completedTasks / totalTasks) * 100);

  const toggleTask = (id: string) => {
    setChecked((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="space-y-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-[#0F172A] text-balance">
            Lộ trình chuyển đổi từng bước (Strangler-Fig)
          </h1>
          <p className="text-sm text-[#475569] max-w-2xl">
            Thay vì đóng băng dự án để viết lại từ đầu, hãy thay lần lượt từng lớp giao thức và kiểm thử thực tế trên xe sau mỗi giai đoạn.
          </p>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <div className="text-right">
            <div className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
              {completedTasks}/{totalTasks} hạng mục ({percent}%)
            </div>
            <div className="w-40 h-1.5 bg-[#E2E8F0] rounded-sm overflow-hidden mt-1">
              <div
                className="h-full bg-[#B45309] transition-all duration-300"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
          {completedTasks > 0 && (
            <button
              type="button"
              onClick={() => setChecked({})}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* 5 Phases */}
      <section className="divide-y divide-[#E2E8F0] bg-white border border-[#E2E8F0] rounded-lg">
        {ROADMAP_PHASES.map((phase) => {
          const doneInPhase = phase.tasks.filter((t) => checked[t.id]).length;
          return (
            <div key={phase.id} className="p-6 lg:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-4 space-y-2">
                <div className="text-xs text-[#64748B] tabular-nums">
                  Giai đoạn {phase.phaseNumber} · {phase.duration} · Rủi ro {phase.risk}
                </div>
                <h2 className="font-display text-lg font-semibold text-[#0F172A]">
                  {phase.title}
                </h2>
                <p className="text-sm text-[#475569] leading-relaxed">{phase.summary}</p>
              </div>

              <div className="lg:col-span-5 space-y-2.5">
                {phase.tasks.map((task) => {
                  const isDone = Boolean(checked[task.id]);
                  return (
                    <label
                      key={task.id}
                      className="flex items-start gap-3 text-sm cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={isDone}
                        onChange={() => toggleTask(task.id)}
                        className="mt-1 w-4 h-4 accent-[#B45309] rounded shrink-0"
                      />
                      <span
                        className={
                          isDone ? 'text-[#94A3B8] line-through' : 'text-[#0F172A]'
                        }
                      >
                        {task.text}
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="lg:col-span-3 flex flex-col justify-between gap-2 text-xs">
                <div className="space-y-1">
                  <div className="font-medium text-[#0F172A]">Tiêu chí hoàn thành</div>
                  <p className="text-[#475569] leading-relaxed">{phase.exitCriteria}</p>
                </div>
                <div className="font-mono text-[#64748B] tabular-nums pt-2">
                  Tiến độ: {doneInPhase}/{phase.tasks.length}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      {/* Immediate Tuning Tips Without Rewriting */}
      <section className="space-y-5 pt-6 border-t border-[#E2E8F0]">
        <div className="space-y-1.5">
          <h2 className="font-display text-2xl font-semibold tracking-tight text-[#0F172A]">
            Tối ưu ngay trên bản gốc (chưa cần viết lại)
          </h2>
          <p className="text-sm text-[#475569] max-w-2xl">
            Nếu mục tiêu hiện tại là chạy mượt hơn ngay trên xe, hãy thử 5 cấu hình có sẵn trong <code className="font-mono text-xs text-[#0F172A]">open-headunit</code> trước khi bắt đầu chuyển sang Rust.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {QUICK_TUNING_TIPS.map((tip, idx) => (
            <div
              key={tip.id}
              className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-2"
            >
              <div className="font-mono text-xs text-[#64748B] tabular-nums">
                0{idx + 1}
              </div>
              <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                {tip.title}
              </h3>
              <p className="text-sm text-[#475569] leading-relaxed">{tip.detail}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
