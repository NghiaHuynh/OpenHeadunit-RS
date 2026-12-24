import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { OverviewSection } from './components/OverviewSection';
import { ArchitectureSection } from './components/ArchitectureSection';
import { WorkspaceSection } from './components/WorkspaceSection';
import { SimulatorSection } from './components/SimulatorSection';
import { RoadmapSection } from './components/RoadmapSection';
import { buildRustWorkspaceFiles, type WorkspaceOptions } from './data/rustWorkspace';
import { downloadWorkspaceZip } from './utils/exportZip';

type TabId = 'workspace' | 'simulator' | 'architecture' | 'overview' | 'roadmap';

const NAV_ITEMS: { id: TabId; label: string }[] = [
  { id: 'workspace', label: 'Mã nguồn' },
  { id: 'simulator', label: 'Mô phỏng' },
  { id: 'architecture', label: 'Kiến trúc' },
  { id: 'overview', label: 'Đánh giá' },
  { id: 'roadmap', label: 'Lộ trình' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [isDownloading, setIsDownloading] = useState(false);
  const [workspaceOptions, setWorkspaceOptions] = useState<WorkspaceOptions>({
    useRusb: true,
    tlsBackend: 'openssl',
    useAudioRing: true,
    includeMazdaCmu: true,
    includeJni: true,
    includeLinuxCli: true,
  });

  const files = useMemo(
    () => buildRustWorkspaceFiles(workspaceOptions),
    [workspaceOptions]
  );

  const handleDownloadZip = async () => {
    setIsDownloading(true);
    try {
      await downloadWorkspaceZip(files);
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F6F8] text-[#0F172A]">
      {/* Exact 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-[#E2E8F0]">
        <div className="max-w-[1280px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className="font-display text-lg font-semibold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer"
          >
            OpenHeadunit RS
          </button>

          <nav className="hidden sm:flex items-center gap-7" aria-label="Điều hướng chính">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-[#0F172A] border-[#B45309]'
                      : 'text-[#475569] border-transparent hover:text-[#0F172A]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleDownloadZip}
            disabled={isDownloading}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            {isDownloading ? 'Đang tạo...' : 'Tải ZIP'}
          </button>
        </div>

        {/* Mobile navigation row */}
        <nav
          className="sm:hidden border-t border-[#E2E8F0] px-4 flex items-center justify-between overflow-x-auto"
          aria-label="Điều hướng di động"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-2.5 px-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'text-[#0F172A] border-[#B45309]'
                    : 'text-[#475569] border-transparent'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="flex-1 max-w-[1280px] w-full mx-auto px-5 sm:px-8 py-10">
        {activeTab === 'workspace' && (
          <WorkspaceSection
            options={workspaceOptions}
            onChangeOptions={setWorkspaceOptions}
            files={files}
            onDownloadZip={handleDownloadZip}
            isDownloading={isDownloading}
          />
        )}
        {activeTab === 'simulator' && <SimulatorSection />}
        {activeTab === 'architecture' && (
          <ArchitectureSection
            onOpenWorkspace={() => {
              setActiveTab('workspace');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}
        {activeTab === 'overview' && (
          <OverviewSection
            onNavigate={(tab) => {
              setActiveTab(tab);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}
        {activeTab === 'roadmap' && <RoadmapSection />}
      </main>

      <footer className="border-t border-[#E2E8F0] bg-white">
        <div className="max-w-[1280px] mx-auto px-5 sm:px-8 py-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-[#64748B]">
          <span>Phân tích và khung mã nguồn Rust tham chiếu kho mở andreknieriem/open-headunit.</span>
          <a
            href="https://github.com/andreknieriem/open-headunit"
            target="_blank"
            rel="noreferrer"
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap"
          >
            github.com/andreknieriem/open-headunit
          </a>
        </div>
      </footer>
    </div>
  );
}
