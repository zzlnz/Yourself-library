import type { ReactNode } from 'react';
import {
  BookOpen,
  Compass,
  Headphones,
  Loader2,
  Monitor,
  Moon,
  Search,
  Settings,
  Sun,
  TrendingUp,
} from 'lucide-react';
import { useLocalAudioMeta } from '@/features/audio/LocalAudioProvider';
import { getSyncStatusText } from '@/lib/api/accountSync';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import type { AccountSyncSnapshot, BookItem, NavTab, ThemePreference } from '@/types/lexiscope';
import { LocalAudioMiniPlayer } from '@/features/audio/LocalAudioMiniPlayer';

interface NavShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  /** 点击迷你播放器曲名：跳到有声清单并定位当前曲目 */
  onLocateTrack?: (trackId: string) => void;
  theme: ThemePreference;
  onCycleTheme: () => void;
  account: AccountSyncSnapshot;
  isSyncing: boolean;
  todayTotalMinutes: number;
  readingCount: number;
  currentBook: BookItem | null;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  onPrefetchTab?: (tab: NavTab) => void;
  onPrefetchSettings?: () => void;
  onPrefetchCommandPalette?: () => void;
  children: ReactNode;
}

const NAV_ITEMS: { id: NavTab; label: string; shortLabel: string; icon: typeof Compass }[] = [
  { id: 'today', label: '今日专注', shortLabel: '今日', icon: Compass },
  { id: 'library', label: '自由书库', shortLabel: '书库', icon: BookOpen },
  { id: 'audio', label: '有声清单', shortLabel: '有声', icon: Headphones },
  { id: 'progress', label: '复利进度', shortLabel: '复利', icon: TrendingUp },
];

/** 精致深海蓝 × 国家地理金品牌徽章（双端统一） */
function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={`${compact ? 'w-8 h-8 rounded-[10px]' : 'w-9 h-9 rounded-xl'} shrink-0 inline-flex items-center justify-center shadow-sm`}
      style={{
        background: 'linear-gradient(145deg, #163b52 0%, #0d2534 100%)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.16), 0 4px 12px -4px rgba(16,43,59,0.5)',
      }}
      aria-hidden="true"
    >
      <svg
        width={compact ? 18 : 20}
        height={compact ? 18 : 20}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#facc15"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.8-3.8" />
        <path d="M8.5 11.2c1.2-.8 2.5-.5 2.5.4 0-.9 1.3-1.2 2.5-.4" strokeWidth="1.6" />
      </svg>
    </span>
  );
}

export function NavShell({
  activeTab,
  onSelectTab,
  onLocateTrack,
  theme,
  onCycleTheme,
  account,
  isSyncing,
  todayTotalMinutes,
  readingCount,
  currentBook,
  onOpenCommandPalette,
  onOpenSettings,
  onPrefetchTab,
  onPrefetchSettings,
  onPrefetchCommandPalette,
  children,
}: NavShellProps) {
  const isSignedIn = Boolean(account.user);
  const isRealtime = isSignedIn && account.realtimeConnected;
  const syncDotColor = isRealtime
    ? 'var(--accent-emerald)'
    : isSignedIn
      ? 'var(--accent-gold-bright)'
      : null;
  const syncDotTitle = isSignedIn
    ? `已登录 ${account.user?.username ?? ''} · ${getSyncStatusText(account)}`
    : '';
  const themeLabel = theme === 'system' ? '跟随系统' : theme === 'dark' ? '深色暗室' : '浅色纸感';
  const { currentTrack: miniAudioTrack } = useLocalAudioMeta();
  const isDesktop = useMediaQuery('(min-width: 768px)');

  return (
    <div className="min-h-dvh flex flex-col md:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[120] focus:px-4 focus:py-2.5 focus:rounded-full focus:text-sm focus:font-semibold focus:shadow-lg"
        style={{
          backgroundColor: 'var(--bg-surface)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-strong)',
        }}
      >
        跳转到主要内容
      </a>

      {/* 桌面端：通透毛玻璃极简边栏 */}
      <aside
        className="hidden md:flex md:flex-col md:w-[244px] shrink-0 sticky top-0 h-dvh border-r glass-bar select-none"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {/* 品牌区 */}
        <div className="px-4 pt-6 pb-4">
          <button
            type="button"
            onClick={() => onSelectTab('today')}
            className="flex items-center gap-3 text-left cursor-pointer group"
          >
            <BrandMark />
            <div className="leading-tight">
              <div className="font-editorial font-semibold tracking-tight text-[19px]">LexiScope</div>
              <div className="text-[11px] tracking-wide" style={{ color: 'var(--text-tertiary)' }}>
                科读镜 · 自由输入
              </div>
            </div>
          </button>
        </div>

        {/* ⌘K 全局快捷命令入口 */}
        <div className="px-3.5 pb-4">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            onMouseEnter={onPrefetchCommandPalette}
            onFocus={onPrefetchCommandPalette}
            className="w-full h-9 px-3 rounded-full text-xs flex items-center justify-between gap-2 cursor-pointer transition-opacity hover:opacity-85 border"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--text-secondary)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
              <span className="truncate">搜书 / 快捷指令</span>
            </span>
            <kbd
              className="font-mono-num text-[10px] px-1.5 py-0.5 rounded-md shrink-0"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-tertiary)' }}
            >
              ⌘K
            </kbd>
          </button>
        </div>

        {/* 4 栏主导航 */}
        <nav aria-label="主导航" className="px-3 space-y-1 flex-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const badge =
              item.id === 'today' && todayTotalMinutes > 0
                ? `${todayTotalMinutes}m`
                : item.id === 'library' && readingCount > 0
                  ? `${readingCount}`
                  : null;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                onMouseEnter={() => onPrefetchTab?.(item.id)}
                onFocus={() => onPrefetchTab?.(item.id)}
                aria-current={active ? 'page' : undefined}
                className="relative w-full h-11 px-3.5 rounded-2xl text-sm flex items-center justify-between gap-2 transition-[background-color,color,box-shadow,transform] cursor-pointer active:scale-[0.98]"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        fontWeight: 600,
                        boxShadow: 'var(--card-inner-highlight), 0 1px 3px rgba(0,0,0,0.06), 0 6px 16px -8px rgba(0,0,0,0.12)',
                      }
                    : { color: 'var(--text-secondary)', fontWeight: 500 }
                }
              >
                {active && (
                  <span
                    className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full"
                    style={{ backgroundColor: 'var(--accent-gold-bright)' }}
                    aria-hidden="true"
                  />
                )}
                <span className="inline-flex items-center gap-3 min-w-0">
                  <span
                    className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0 transition-colors"
                    style={
                      active
                        ? { backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }
                        : { color: 'var(--text-tertiary)' }
                    }
                  >
                    <Icon className="w-4 h-4" strokeWidth={active ? 2.2 : 1.85} />
                  </span>
                  <span className="truncate">{item.label}</span>
                </span>
                {badge && (
                  <span
                    className="text-[11px] tabular-nums font-semibold px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: active ? 'var(--bg-subtle)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    }}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* 侧栏底部安静区 */}
        <div className="p-3.5 space-y-2.5 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
          {isDesktop && <LocalAudioMiniPlayer variant="sidebar" onLocateTrack={onLocateTrack} />}

          {currentBook && activeTab !== 'today' && (
            <button
              type="button"
              onClick={() => onSelectTab('today')}
              className="w-full p-3 rounded-2xl text-left cursor-pointer hover:opacity-92 transition-opacity space-y-1.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
              }}
            >
              <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                <span>正在读</span>
                <span className="tabular-nums font-bold" style={{ color: 'var(--accent-gold)' }}>
                  {currentBook.progressPercent}%
                </span>
              </div>
              <div className="font-editorial text-xs font-semibold truncate">{currentBook.title}</div>
              <div className="h-1 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                <div
                  className="h-full w-full rounded-full origin-left transition-transform duration-300"
                  style={{
                    transform: `scaleX(${Math.max(0, Math.min(100, currentBook.progressPercent)) / 100})`,
                    backgroundColor: 'var(--accent-gold-bright)',
                  }}
                />
              </div>
            </button>
          )}

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              onMouseEnter={onPrefetchSettings}
              onFocus={onPrefetchSettings}
              className="flex-1 h-9 px-3 rounded-full text-xs font-medium inline-flex items-center justify-between gap-1.5 cursor-pointer hover:opacity-85 transition-opacity"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
            >
              <span className="inline-flex items-center gap-1.5">
                {isSyncing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent-ocean)' }} />
                ) : (
                  <Settings className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                )}
                <span>设置与指南</span>
              </span>
              {syncDotColor && !isSyncing && (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: syncDotColor }}
                  title={syncDotTitle}
                />
              )}
            </button>

            <button
              type="button"
              onClick={onCycleTheme}
              title={`外观：${themeLabel}（点击切换）`}
              aria-label={`切换主题，当前为${themeLabel}`}
              className="w-9 h-9 rounded-full inline-flex items-center justify-center cursor-pointer hover:opacity-85 shrink-0 transition-transform active:scale-95"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              {theme === 'light' && <Sun className="w-4 h-4" />}
              {theme === 'dark' && <Moon className="w-4 h-4" />}
              {theme === 'system' && <Monitor className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </aside>

      {/* 移动端：通透毛玻璃极简顶栏 */}
      <header
        className="md:hidden sticky top-0 z-30 glass-bar border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="px-4 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectTab('today')}
            className="flex items-center gap-2.5 cursor-pointer"
          >
            <BrandMark compact />
            <span className="font-editorial font-semibold tracking-tight text-[19px]">LexiScope</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenCommandPalette}
              onMouseEnter={onPrefetchCommandPalette}
              onFocus={onPrefetchCommandPalette}
              aria-label="打开快捷命令与搜索"
              className="relative w-10 h-10 min-h-[40px] min-w-[40px] rounded-full inline-flex items-center justify-center cursor-pointer transition-transform active:scale-95 before:content-[''] before:absolute before:-inset-0.5"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onCycleTheme}
              aria-label={`切换主题，当前为${themeLabel}`}
              className="relative w-10 h-10 min-h-[40px] min-w-[40px] rounded-full inline-flex items-center justify-center cursor-pointer transition-transform active:scale-95 before:content-[''] before:absolute before:-inset-0.5"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              {theme === 'light' && <Sun className="w-4 h-4" />}
              {theme === 'dark' && <Moon className="w-4 h-4" />}
              {theme === 'system' && <Monitor className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              onMouseEnter={onPrefetchSettings}
              onFocus={onPrefetchSettings}
              aria-label="打开设置与指南"
              className="relative w-10 h-10 min-h-[40px] min-w-[40px] rounded-full inline-flex items-center justify-center cursor-pointer transition-transform active:scale-95 before:content-[''] before:absolute before:-inset-0.5"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
            >
              {isSyncing ? (
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-ocean)' }} />
              ) : (
                <Settings className="w-4 h-4" />
              )}
              {syncDotColor && !isSyncing && (
                <span
                  className="w-1.5 h-1.5 rounded-full absolute top-2 right-2"
                  style={{ backgroundColor: syncDotColor }}
                  title={syncDotTitle}
                />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* 右侧宽敞主工作画布 */}
      <main
        id="main-content"
        tabIndex={-1}
        className={`flex-1 min-w-0 outline-none px-4 sm:px-6 lg:px-8 pt-4 md:pt-8 ${
          miniAudioTrack ? 'pb-44' : 'pb-28'
        } md:pb-14`}
      >
        <div className={activeTab === 'library' ? 'max-w-[1240px] mx-auto' : 'max-w-5xl mx-auto'}>
          {children}
        </div>
      </main>

      {/* 移动端：毛玻璃底部 4 栏导航 + 柔光琥珀金胶囊指示器 */}
      <nav
        aria-label="移动端主导航"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t glass-bar pb-safe"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="grid grid-cols-4 h-[62px] max-w-lg mx-auto px-2 pt-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                onMouseEnter={() => onPrefetchTab?.(item.id)}
                onFocus={() => onPrefetchTab?.(item.id)}
                aria-current={active ? 'page' : undefined}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[44px] cursor-pointer transition-transform active:scale-95"
              >
                <span
                  className="h-8 w-14 rounded-full inline-flex items-center justify-center transition-[background-color,color,border-color] duration-200"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--accent-gold-soft)',
                          color: 'var(--accent-gold)',
                          border: '1px solid color-mix(in srgb, var(--accent-gold-bright) 34%, transparent)',
                        }
                      : { color: 'var(--text-tertiary)' }
                  }
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.25 : 1.8} />
                </span>
                <span
                  className="text-[11px] leading-none"
                  style={{
                    color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    fontWeight: active ? 700 : 500,
                  }}
                >
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* 移动端：迷你播放器固定在底部导航上方，切换 Tab 不中断 */}
      {!isDesktop && <LocalAudioMiniPlayer variant="mobile" onLocateTrack={onLocateTrack} />}
    </div>
  );
}
