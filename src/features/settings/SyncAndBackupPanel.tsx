import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Cloud,
  Download,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Upload,
  UserRound,
} from 'lucide-react';
import { useFeedback } from '@/shared/feedback/FeedbackProvider';
import { getSyncStatusText } from '@/lib/api/accountSync';
import { summarizeStateForBackup } from '@/lib/domain/configSafety';
import { formatRelativeSyncTime, getLocalDateKey } from '@/lib/utils/dateUtils';
import { getSyncApiBaseUrl } from '@/lib/api/syncApi';
import { exportStateJson, parseAndValidateImportJson } from '@/lib/domain/storage';
import type { SyncActionResult } from '@/hooks/useAccountSync';
import type { AccountSyncSnapshot, LexiScopeState } from '@/types/lexiscope';

interface SyncAndBackupPanelProps {
  state: LexiScopeState;
  account: AccountSyncSnapshot;
  isSyncing: boolean;
  compact?: boolean;
  onLogin: (username: string, password: string) => Promise<SyncActionResult>;
  onRegister: (username: string, password: string) => Promise<SyncActionResult>;
  onLogout: () => Promise<void>;
  onSyncNow: () => Promise<SyncActionResult>;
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
  account,
  isSyncing,
  compact = false,
  onLogin,
  onRegister,
  onLogout,
  onSyncNow,
  onImportState,
}: SyncAndBackupPanelProps) {
  const { notify } = useFeedback();
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmInput, setConfirmInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [pendingBackup, setPendingBackup] = useState<PendingBackup | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const usernameInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const confirmInputRef = useRef<HTMLInputElement>(null);

  const signedIn = Boolean(account.user);
  const serviceConfigured = Boolean(getSyncApiBaseUrl());
  const statusText = getSyncStatusText(account);
  const busy = submitting || loggingOut;
  const syncBusy = isSyncing || account.phase === 'connecting';

  // 退出登录后清空表单，避免残留上一账号的输入
  useEffect(() => {
    if (!signedIn) {
      setPasswordInput('');
      setConfirmInput('');
    }
  }, [signedIn]);

  const statusTone = useMemo(() => {
    if (!signedIn) {
      return { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-tertiary)' };
    }
    if (account.phase === 'error') {
      return { backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' };
    }
    if (account.phase === 'offline') {
      return { backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' };
    }
    if (account.phase === 'synced' && account.realtimeConnected) {
      return { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' };
    }
    return { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' };
  }, [account.phase, account.realtimeConnected, signedIn]);

  const currentSummary = useMemo(() => summarizeStateForBackup(state), [state]);
  const pendingSummary = useMemo(
    () => (pendingBackup ? summarizeStateForBackup(pendingBackup.nextState) : null),
    [pendingBackup]
  );

  const handleSubmitAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || isSyncing) return;
    const username = usernameInput.trim();
    const password = passwordInput;
    if (!username) {
      setFormError('请输入用户名和密码');
      usernameInputRef.current?.focus();
      return;
    }
    if (!password) {
      setFormError('请输入用户名和密码');
      passwordInputRef.current?.focus();
      return;
    }
    if (authMode === 'register') {
      if (password.length < 8) {
        setFormError('密码长度需为 8–72 位');
        passwordInputRef.current?.focus();
        return;
      }
      if (password !== confirmInput) {
        setFormError('两次输入的密码不一致');
        confirmInputRef.current?.focus();
        return;
      }
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const result =
        authMode === 'register'
          ? await onRegister(username, password)
          : await onLogin(username, password);
      if (!result.ok) {
        setFormError(
          result.error || (authMode === 'register' ? '注册失败，请稍后重试' : '登录失败，请稍后重试')
        );
        return;
      }
      setUsernameInput('');
      setPasswordInput('');
      setConfirmInput('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickSync = async () => {
    if (syncBusy) return;
    const result = await onSyncNow();
    if (result.ok) {
      notify('同步完成，已与服务端合并最新数据');
    } else {
      notify({ message: result.error || '同步失败，请稍后重试', tone: 'error' });
    }
  };

  const handleLogout = async () => {
    if (busy) return;
    setLoggingOut(true);
    try {
      await onLogout();
      setAuthMode('login');
      setFormError(null);
    } finally {
      setLoggingOut(false);
    }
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
      {/* 左：账号与实时同步 */}
      <div
        className={`${compact ? 'p-4 rounded-2xl' : 'lg:col-span-7 editorial-card p-5'} space-y-4`}
        style={compact ? { backgroundColor: 'var(--bg-subtle)' } : undefined}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
              <Cloud className="w-4 h-4" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
              <span>多端实时同步</span>
            </h2>
            <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              进度与账号绑定：任何设备登录同一账号，改动都会自动合并并实时推送。
            </p>
          </div>
          <span
            className="text-[11px] font-medium px-2.5 py-1 rounded-full shrink-0"
            style={statusTone}
          >
            {signedIn ? statusText : '未登录'}
          </span>
        </div>

        {signedIn && account.user ? (
          <div className="space-y-3">
            <div
              className="p-3.5 rounded-2xl flex items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                  aria-hidden="true"
                >
                  <UserRound className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">{account.user.username}</div>
                  <div className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--text-tertiary)' }}>
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        backgroundColor:
                          account.phase === 'synced' && account.realtimeConnected
                            ? 'var(--accent-emerald)'
                            : account.phase === 'error'
                              ? 'var(--accent-rose)'
                              : 'var(--accent-gold-bright)',
                      }}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {statusText} · {formatRelativeSyncTime(account.lastSyncedAt)}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={busy}
                className="shrink-0 h-9 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 editorial-subtle cursor-pointer disabled:opacity-45"
              >
                {loggingOut ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>退出登录</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleQuickSync()}
              disabled={syncBusy || busy}
              className="w-full min-h-[42px] px-4 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
              style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
            >
              {syncBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {account.phase === 'connecting'
                  ? '正在连接…'
                  : isSyncing
                    ? '正在同步…'
                    : '立即同步'}
              </span>
            </button>

            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
              本地改动会在约 1 秒内自动上传，并通过实时连接推送到你的其他设备；断线会自动重连并合并离线期间的改动。退出登录后本机数据仍保留。
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {!serviceConfigured && (
              <div
                className="px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2"
                style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--text-primary)' }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
                <span>同步服务未配置（缺少 VITE_SYNC_API_BASE_URL），当前只能使用本机离线模式与本地备份。</span>
              </div>
            )}

            <div
              className="grid grid-cols-2 gap-1 p-1 rounded-2xl"
              style={{ backgroundColor: compact ? 'var(--bg-surface)' : 'var(--bg-subtle)' }}
            >
              {(
                [
                  { id: 'login', label: '登录账号' },
                  { id: 'register', label: '注册新账号' },
                ] as const
              ).map((item) => {
                const active = authMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setAuthMode(item.id);
                      setFormError(null);
                    }}
                    className="py-2 px-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                    style={
                      active
                        ? {
                            backgroundColor: compact ? 'var(--bg-subtle)' : 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                            boxShadow: compact ? undefined : '0 1px 4px rgba(0,0,0,0.08)',
                          }
                        : { color: 'var(--text-secondary)' }
                    }
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSubmitAuth} className="space-y-2.5" noValidate>
              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  用户名
                </span>
                <input
                  ref={usernameInputRef}
                  type="text"
                  name="username"
                  value={usernameInput}
                  onChange={(e) => {
                    setUsernameInput(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  disabled={!serviceConfigured || busy}
                  placeholder="3–20 位字母、数字、下划线或中文"
                  className="w-full h-10 px-3 rounded-xl text-xs disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  密码
                </span>
                <input
                  ref={passwordInputRef}
                  type="password"
                  name="password"
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                  disabled={!serviceConfigured || busy}
                  placeholder="至少 8 位"
                  className="w-full h-10 px-3 rounded-xl text-xs disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-hairline)',
                  }}
                />
              </label>

              {authMode === 'register' && (
                <label className="block space-y-1">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    确认密码
                  </span>
                  <input
                    ref={confirmInputRef}
                    type="password"
                    name="confirm-password"
                    value={confirmInput}
                    onChange={(e) => {
                      setConfirmInput(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    autoComplete="new-password"
                    disabled={!serviceConfigured || busy}
                    placeholder="再次输入密码"
                    className="w-full h-10 px-3 rounded-xl text-xs disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-hairline)',
                    }}
                  />
                </label>
              )}

              {formError && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2"
                  style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={!serviceConfigured || busy || isSyncing}
                className="w-full min-h-[42px] px-4 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
              >
                {busy || isSyncing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>
                  {busy || isSyncing
                    ? '正在连接…'
                    : authMode === 'register'
                      ? '注册并开启实时同步'
                      : '登录并开启实时同步'}
                </span>
              </button>
            </form>

            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
              首次登录会自动把本机已有进度合并进账号；若切换到其他账号，将以该账号云端数据为准。未登录时的进度始终保存在本机。
            </p>
          </div>
        )}

        {signedIn && account.error && (
          <div
            className="px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2"
            style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{account.error}</span>
          </div>
        )}
      </div>

      {/* 右：本地 JSON 数据主权（导出 / 严格校验恢复） */}
      <div
        className={`${compact ? 'p-4 rounded-2xl' : 'lg:col-span-5 editorial-card p-5'} flex flex-col justify-between gap-4`}
        style={compact ? { backgroundColor: 'var(--bg-subtle)' } : undefined}
      >
        <div className="space-y-2">
          <h2 className="text-base font-semibold tracking-tight flex items-center gap-2">
            <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
            <span>本地备份</span>
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            导出 JSON 文件永久存档，或从备份恢复本机全部进度与笔记；导入前严格校验，错误文件不影响现有数据。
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
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>导出 JSON 备份</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-3.5 rounded-2xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90"
              style={{
                backgroundColor: compact ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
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
                确认后将覆盖本机当前数据，顶部提示提供「撤销恢复」。撤销恢复仅限本机；若数据已自动同步到账号，需再同步一次才能让其他设备回到恢复前状态。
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
        </div>
      </div>
    </section>
  );
}
