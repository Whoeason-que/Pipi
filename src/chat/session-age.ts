/** 24 小时时钟（HH:MM:SS），消息时间戳与提交时间共用。 */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 同一天只显示时分秒；跨天补上「月/日」，避免旧提交只剩一个时间。 */
export function formatCommitTime(timestamp: number): string {
  const date = new Date(timestamp);
  const time = formatClock(timestamp);
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.getMonth() + 1}/${date.getDate()} ${time.slice(0, 5)}`;
}

/** 侧栏与右栏共用的紧凑时长（1m/2h/3d/5w）；超过两个月不显示，绝对时间放 title。 */
export function compactAge(timestamp: number, now = Date.now()): string {
  const minutes = Math.trunc((now - timestamp) / 60_000);
  if (minutes < 1) return "1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.trunc(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.trunc(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.trunc(days / 7);
  if (weeks < 9) return `${weeks}w`;
  return "";
}
