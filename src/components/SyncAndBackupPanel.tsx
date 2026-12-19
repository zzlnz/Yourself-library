import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Upload,
} from 'lucide-react';
import { useFeedback } from '../feedback/FeedbackProvider';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  getGistIdTail,
  resolveEffectiveGistId,
  summarizeStateForBackup,
} from '../lib/configSafety';
import { formatRelativeSyncTime, getLocalDateKey } from '../lib/dateUtils';
import { decodeSyncConfigCode, encodeSyncConfigCode } from '../lib/gistSync';
import { exportStateJson, parseAndValidateImportJson } from '../lib/storage';
import type { GistSyncConfig, GistSyncOutcome, LexiScopeState } from '../types/lexiscope';

interface SyncAndBackupPanelProps {
  state: LexiScopeState;
  gistConfig: GistSyncConfig;
  isSyncing: boolean;
  compact?: boolean;
  onUpdateGistConfig: (next: GistSyncConfig) => void;
  onTriggerSync: (overrideConfig?: GistSyncConfig) => Promise<GistSyncOutcome>;
  onImportState: (nextState: LexiScopeState) => void;
}

interface PendingBackup {
  fileName: string;
  nextState: LexiScopeState;
  exportedAt?: string;
}

function formatBackupTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function SyncAndBackupPanel({
  state,
  gistConfig,
  isSyncing,
  compact = false,
  onUpdateGistConfig,
  onTriggerSync,
  onImportState,
}: SyncAndBackupPanelProps) {
  const { notify } = useFeedback();
  const [tokenInput, setTokenInput] = useState(gistConfig.token);
  const [gistIdInput, setGistIdInput] = useState(gistConfig.gistId);
  const [pasteCode, setPasteCode] = useState('');
  const [showCodeImport, setShowCodeImport] = useState(false);
  const [pendingCodeSwitch, setPendingCodeSwitch] = useState<{ token: string; gistId: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [pendingBackup, setPendingBackup] = useState<PendingBackup | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 外部配置变化（首次同步回填、云端同步、口令切换）时同步输入草稿，避免旧输入反过来清空已保存配置。
  useEffect(() => {
    setTokenInput(gistConfig.token);
  }, [gistConfig.token]);

  useEffect(() => {
    setGistIdInput(gistConfig.gistId);
  }, [gistConfig.gistId]);

  const isConnected = Boolean(gistConfig.token && gistConfig.gistId);
  const effectiveGistId = resolveEffectiveGistId(gistIdInput, gistConfig.gistId);
  const currentSummary = useMemo(() => summarizeStateForBackup(state), [state]);
  const pendingSummary = useMemo(
    () => (pendingBackup ? summarizeStateForBackup(pendingBackup.nextState) : null),
    [pendingBackup]
  );

  const handleSaveAndSync = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSyncing) return;
    const token = tokenInput.trim();
    if (!token) return;
    const nextConfig: GistSyncConfig = {
      ...gistConfig,
      token,
      gistId: effectiveGistId,
      lastSyncError: undefined,
    };
    const result = await onTriggerSync(nextConfig);
    if (result.ok) {
      setTokenInput(nextConfig.token);
      setGistIdInput(result.gistId);
      notify(
        result.createdNew
          ? `已创建私有 Gist（${getGistIdTail(result.gistId)}）并完成首次同步`
          : '同步完成，已双向合并最新数据'
      );
    } else {
      notify({ message: result.error || '同步失败，请检查 Token 与 Gist 权限', tone: 'error' });
    }
  };

  const handleCopyConfigCode = async () => {
    if (!gistConfig.token || !gistConfig.gistId) return;
    const code = encodeSyncConfigCode(gistConfig.token, gistConfig.gistId);
    const ok = await copyTextToClipboard(code);
    if (ok) {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2200);
    } else {
      setBackupMessage({ type: 'err', text: '无法访问剪贴板，请手动复制 Token 与 Gist ID。' });
    }
  };

  const applySyncCode = async (decoded: { token: string; gistId: string }) => {
    setTokenInput(decoded.token);
    setGistIdInput(decoded.gistId);
    const nextConfig: GistSyncConfig = {
      ...gistConfig,
      token: decoded.token,
      gistId: decoded.gistId,
      autoSync: true,
      lastSyncError: undefined,
    };
    setPasteCode('');
    setShowCodeImport(false);
    setPendingCodeSwitch(null);
    const result = await onTriggerSync(nextConfig);
    if (result.ok) {
      setTokenInput(nextConfig.token);
      setGistIdInput(result.gistId);
      notify(`已导入同步口令并完成合并（Gist ${getGistIdTail(result.gistId)}）`);
    } else {
      notify({ message: result.error || '同步口令已导入，但同步失败，请稍后重试', tone: 'error' });
    }
  };

  const handleApplySyncCode = async () => {
    const decoded = decodeSyncConfigCode(pasteCode);
    if (!decoded) {
      setBackupMessage({ type: 'err', text: '口令格式不正确（需以 LEXISCOPE-SYNC: 开头）。' });
      return;
    }
    const changesExisting =
      isConnected && (decoded.gistId !== gistConfig.gistId || decoded.token !== gistConfig.token);
    if (changesExisting) {
      setPendingCodeSwitch(decoded);
      return;
    }
    await applySyncCode(decoded);
  };

  const handleExportJson = () => {
    const content = exportStateJson(state);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lexiscope-backup-${getLocalDateKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBackupMessage({ type: 'ok', text: '已导出完整 JSON 备份文件，建议定期存档至 iCloud Drive。' });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = parseAndValidateImportJson(text);
      if (!result.ok) {
        setPendingBackup(null);
        setBackupMessage({ type: 'err', text: result.error });
        return;
      }
      let exportedAt: string | undefined;
      try {
        const raw = JSON.parse(text) as { exportedAt?: unknown };
        if (typeof raw.exportedAt === 'string' && raw.exportedAt.trim()) {
          exportedAt = raw.exportedAt;
        }
      } catch {
        // 已通过校验，忽略导出时间解析失败
      }
      setPendingBackup({ fileName: file.name, nextState: result.state, exportedAt });
      setBackupMessage(null);
    } catch {
      setPendingBackup(null);
      setBackupMessage({ type: 'err', text: '读取文件失败，原有数据未被修改。' });
    }
  };

  const handleConfirmRestore = () => {
    if (!pendingBackup) return;
    const target = pendingBackup;
    setPendingBackup(null);
    onImportState(target.nextState);
    setBackupMessage({
      type: 'ok',
      text: `已从「${target.fileName}」恢复：${target.nextState.books.length} 本书 · ${target.nextState.logs.length} 条听读记录。`,
    });
  };

  return (
    <section className={compact ? 'space-y-4' : 'grid grid-cols-1 lg:grid-cols-12 gap-5'}>
      {/* 左：GitHub 私有 Gist 单文件多端双向合并同步 */}
      <div className={`${compact ? 'p-4 rounded-2xl editorial-subtle' : 'lg:col-span-7 editorial-card p-5'} space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
              <Cloud className="w-4 h-4" style={{ color: 'var(--accent-ocean)' }} />
              <span>GitHub 私有 Gist 多端同步（Smart Merge）</span>
            </h2>
            <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              数据以纯 JSON 存在你自己私人 GitHub 的私有 Gist 中（带历史版本永不丢失）。同步采用双向智能合并：手机通勤记听力、Mac 调阅读进度互不覆盖。
            </p>
          </div>
          <span
            className="text-[11px] font-medium px-2.5 py-1 rounded-full shrink-0"
            style={{
              backgroundColor: isConnected ? 'var(--accent-emerald-soft)' : 'var(--bg-subtle)',
              color: isConnected ? 'var(--accent-emerald)' : 'var(--text-tertiary)',
            }}
          >
            {isConnected ? formatRelativeSyncTime(gistConfig.lastSyncedAt) : '未配置'}
          </span>
        </div>

        <form onSubmit={handleSaveAndSync} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium flex items-center justify-between" style={{ color: 'var(--text-secondary)' }}>
                <span>GitHub Token（仅需勾选 gist 权限）</span>
                <a
                  href="https://github.com/settings/tokens/new?scopes=gist&description=LexiScope%20Sync"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 hover:underline"
                  style={{ color: 'var(--accent-ocean)' }}
                >
                  去生成
                  <ExternalLink className="w-3 h-3" />
                </a>
              </span>
              <input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="ghp_... 或 github_pat_..."
                className="w-full h-10 px-3 rounded-xl text-xs font-mono-num editorial-subtle focus:outline-none"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium flex items-center justify-between gap-2" style={{ color: 'var(--text-secondary)' }}>
                <span>私有 Gist ID（首次连接留空自动创建）</span>
                {gistConfig.gistId && (
                  <span className="text-[10px] font-normal shrink-0" style={{ color: 'var(--text-tertiary)' }}>
                    已保存 {getGistIdTail(gistConfig.gistId)}
                  </span>
                )}
              </span>
              <input
                type="text"
                value={gistIdInput}
                onChange={(e) => setGistIdInput(e.target.value)}
                placeholder={gistConfig.gistId ? `留空沿用已保存 ${getGistIdTail(gistConfig.gistId)}` : '留空则自动新建私有 lexiscope-data.json'}
                className="w-full h-10 px-3 rounded-xl text-xs font-mono-num editorial-subtle focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={gistConfig.autoSync}
                onChange={(e) =>
                  onUpdateGistConfig({
                    ...gistConfig,
                    autoSync: e.target.checked,
                  })
                }
                className="w-4 h-4 rounded"
              />
              <span>本地变动后自动静默同步</span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={isSyncing || !tokenInput.trim()}
                className="min-h-[38px] px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
              >
                {isSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>{effectiveGistId ? '立即双向合并同步' : '创建私有 Gist 并同步'}</span>
              </button>
            </div>
          </div>
        </form>

        {gistConfig.lastSyncError && (
          <div
            className="px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2"
            style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{gistConfig.lastSyncError}</span>
          </div>
        )}

        {/* Mac <-> 手机快捷配置口令 */}
        <div
          className="pt-3 border-t flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <Smartphone className="w-3.5 h-3.5" />
            <span>Mac 配好后，用同步口令在手机 1 秒免手输绑定</span>
          </div>
          <div className="flex items-center gap-2">
            {isConnected && (
              <button
                type="button"
                onClick={handleCopyConfigCode}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 editorial-subtle cursor-pointer"
              >
                {copiedCode ? (
                  <>
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} />
                    <span>已复制同步口令</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>复制配置口令</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setShowCodeImport((v) => !v);
                setPendingCodeSwitch(null);
              }}
              className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 editorial-subtle cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>粘贴口令导入</span>
            </button>
          </div>
        </div>

        {showCodeImport && (
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={pasteCode}
                onChange={(e) => {
                  setPasteCode(e.target.value);
                  if (pendingCodeSwitch) setPendingCodeSwitch(null);
                }}
                placeholder="粘贴从另一台设备复制的 LEXISCOPE-SYNC:... 口令"
                className="flex-1 h-10 px-3 rounded-xl text-xs font-mono-num editorial-subtle focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleApplySyncCode()}
                className="h-10 px-4 rounded-xl text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }}
              >
                导入并同步
              </button>
            </div>
            {pendingCodeSwitch && (
              <div
                role="alert"
                className="p-3 rounded-2xl space-y-2 text-xs"
                style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--text-primary)' }}
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-gold)' }} />
                  <div className="space-y-1 leading-relaxed">
                    <p className="font-semibold">当前已连接 Gist {getGistIdTail(gistConfig.gistId)}，导入后将替换本机同步配置</p>
                    <p>
                      目标 Gist：{getGistIdTail(pendingCodeSwitch.gistId) || '（新建）'}，并自动开启静默同步，随后立即拉取并智能合并数据。
                    </p>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingCodeSwitch(null)}
                    className="px-3 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void applySyncCode(pendingCodeSwitch)}
                    className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                  >
                    切换并拉取
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 右：本地 JSON 数据主权（导出 / 严格校验恢复） */}
      <div className={`${compact ? 'p-4 rounded-2xl editorial-subtle' : 'lg:col-span-5 editorial-card p-5'} flex flex-col justify-between gap-4`}>
        <div className="space-y-2">
          <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
            <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent-emerald)' }} />
            <span>本地数据主权（JSON 永久存档）</span>
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            所有阅读进度、科普冷知识笔记、自定义书目与听读日志完全掌握在你手中。导入时执行严格格式校验与无损种子合并，错误文件绝不破坏原数据。
          </p>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleExportJson}
              className="min-h-[44px] px-3.5 rounded-2xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90"
              style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
            >
              <Download className="w-4 h-4" />
              <span>导出 JSON 备份</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-3.5 rounded-2xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 editorial-subtle cursor-pointer hover:opacity-90"
            >
              <Upload className="w-4 h-4" />
              <span>导入 JSON 恢复</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>

          {pendingBackup && pendingSummary && (
            <div
              role="alert"
              className="p-3.5 rounded-2xl space-y-2.5"
              style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)' }}
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-gold)' }} />
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-semibold break-all">待恢复备份：{pendingBackup.fileName}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    备份时间：{pendingBackup.exportedAt ? formatBackupTime(pendingBackup.exportedAt) : '未标注'}
                  </div>
                  <div className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                    当前 {currentSummary.books} 本书 / {currentSummary.logs} 条记录 ↔ 导入后 {pendingSummary.books} 本书 /{' '}
                    {pendingSummary.logs} 条记录
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                <div className="p-2 rounded-xl editorial-subtle space-y-0.5">
                  <div className="font-medium" style={{ color: 'var(--text-secondary)' }}>当前本机</div>
                  <div>{currentSummary.books} 本书 · {currentSummary.logs} 条听读记录</div>
                  <div style={{ color: 'var(--text-tertiary)' }}>
                    标签 {currentSummary.customTopics} · 有声 {currentSummary.audioResources}
                  </div>
                </div>
                <div
                  className="p-2 rounded-xl space-y-0.5"
                  style={{ backgroundColor: 'var(--accent-ocean-soft)' }}
                >
                  <div className="font-medium" style={{ color: 'var(--accent-ocean)' }}>导入后</div>
                  <div>{pendingSummary.books} 本书 · {pendingSummary.logs} 条听读记录</div>
                  <div style={{ color: 'var(--text-tertiary)' }}>
                    标签 {pendingSummary.customTopics} · 有声 {pendingSummary.audioResources}
                  </div>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                确认后将覆盖本机当前数据，顶部提示提供「撤销恢复」。撤销恢复仅限本机；若数据已自动同步到云端，需再同步一次才能让其他设备回到恢复前状态。
              </p>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingBackup(null)}
                  className="px-3 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmRestore}
                  className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
                >
                  覆盖并恢复
                </button>
              </div>
            </div>
          )}

          {backupMessage && (
            <div
              className="px-3.5 py-2.5 rounded-xl text-xs leading-relaxed"
              style={
                backupMessage.type === 'ok'
                  ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                  : { backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }
              }
            >
              {backupMessage.text}
            </div>
          )}

          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
            存储键：<code className="font-mono-num">lexiscope:v3</code> · 种子合并：升级书单自动追加新书，100% 保留进度与笔记。
          </p>
        </div>
      </div>
    </section>
  );
}
