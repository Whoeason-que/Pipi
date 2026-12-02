/**
 * 时间格式化原语：消息时间线、侧栏年龄、自动化、技能栏与统计共用。
 *
 * 规则是产品口径，不要在这里「顺手统一」成别的格式：
 * - `formatClock` 恒为 24 小时 `HH:MM:SS`（不受 locale 影响）；
 * - `formatCommitTime` 同一天只给时分秒，跨天补 `M/D HH:MM`；
 * - `compactAge` 不足 1 分钟显示 `1m`，到 9 周截断，超过两个月返回空串，
 *   由调用方省略该列（绝对时间放 `title`）。
 */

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

// Intl.DateTimeFormat 构造代价高；按 locale + 选项缓存，列表渲染复用同一实例。
const formatterCache = new Map<string, Intl.DateTimeFormat>();

/**
 * 取一个缓存的 `Intl.DateTimeFormat`。
 *
 * `locale` 传 `undefined` 表示跟随运行环境默认语言（等价于
 * `Date#toLocaleString([], …)`）；显式传 `"zh-CN"` / `"en-US"` 时按该语言格式化。
 */
export function dateTimeFormatter(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale ?? ""}\u0000${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

/** 短月/日 + 2 位时分（自动化「下次运行」与运行详情）。 */
export function formatShortDateTime(timestamp: number, locale?: string): string {
  return dateTimeFormatter(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(timestamp);
}

/** 只有 2 位时分（自动化运行历史）。 */
export function formatTimeOfDay(timestamp: number, locale?: string): string {
  return dateTimeFormatter(locale, { hour: "2-digit", minute: "2-digit" }).format(timestamp);
}

/** 数字月/日 + 时分秒（待发消息的计划发送时间）。 */
export function formatScheduledAt(timestamp: number, locale?: string): string {
  return dateTimeFormatter(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(timestamp);
}

/** 完整本地日期时间，用作 `title` 里的绝对时间与技能安装时间。 */
export function formatFullDateTime(timestamp: number, locale?: string): string {
  // 显式列全 dt 字段：`Intl.DateTimeFormat` 的默认选项只给日期，
  // 与 `Date#toLocaleString()`（日期 + 时间）不同。
  return dateTimeFormatter(locale, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).format(timestamp);
}
