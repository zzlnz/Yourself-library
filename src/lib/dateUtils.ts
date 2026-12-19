export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLastNDays(days: number, fromDate: Date = new Date()): string[] {
  const result: string[] = [];
  const base = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(base);
    d.setDate(base.getDate() - i);
    result.push(getLocalDateKey(d));
  }
  return result;
}

export function formatShortMonthDay(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

export function formatWordsCompact(words: number): string {
  if (words >= 10000) {
    return `${(words / 10000).toFixed(words >= 100000 ? 1 : 2).replace(/\.?0+$/, '')} 万词`;
  }
  return `${words.toLocaleString('en-US')} 词`;
}

export function formatHoursOneDecimal(totalMinutes: number): string {
  const hours = totalMinutes / 60;
  if (hours < 10) {
    return hours.toFixed(1);
  }
  return hours.toFixed(1).replace(/\.0$/, '');
}

export function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function formatRelativeSyncTime(timestamp?: number): string {
  if (!timestamp) return '尚未同步';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 30) return '刚刚同步';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前同步`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前同步`;
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
