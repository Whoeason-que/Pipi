// 趋势 + 模型合并卡：按天堆叠各模型的 token 用量，右侧图例随悬停切换明细。
// 交互取自用量仪表盘的堆叠柱形态：悬停柱看当天明细，悬停图例行高亮对应分段。
// 颜色全部来自主题令牌（accent 打头、avatar 前景补色相），不引入私有色板。
import { useCallback, useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { formatTokens } from "../chat-runtime";
import type { StatsDayView, StatsModelDayView } from "../types";
import { dayLabel, formatCost, formatCount } from "./format";

const SERIES_COLORS = [
  "var(--accent)",
  "var(--avatar-teal-fg)",
  "var(--avatar-amber-fg)",
  "var(--avatar-rose-fg)",
  "var(--avatar-blue-fg)",
];
// 「其他」与未归属用量共用中性色：它们是兜底桶，不该和具体模型抢注意力。
const OTHERS_COLOR = "var(--bar)";
const OTHERS_KEY = "__others__";
const UNKNOWN_KEY = "__unknown__";

interface SeriesEntry {
  key: string;
  label: string;
  color: string;
}

interface SegmentValue {
  tokens: number;
  calls: number;
  errors: number;
  cost?: number;
}

interface TrendChartProps {
  /** 补零后的日期序列（升序，最多 90 天）。 */
  days: StatsDayView[];
  /** 区间内的 (天, 模型) 用量组合；与 days 同口径（tokens 含缓存读写）。 */
  modelDays: StatsModelDayView[];
  maxTokens: number;
}

export default function TrendChart({ days, modelDays, maxTokens }: TrendChartProps) {
  const { locale, t } = useI18n();
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const [hoverSeries, setHoverSeries] = useState<string | null>(null);

  // modelDays 只含有活动的 (天, 模型) 组合；按天分桶供堆叠与图例取数。
  const byDay = useMemo(() => {
    const map = new Map<number, Map<string, StatsModelDayView>>();
    for (const item of modelDays) {
      const bucket = map.get(item.dayStart) ?? new Map<string, StatsModelDayView>();
      bucket.set(item.model, item);
      map.set(item.dayStart, bucket);
    }
    return map;
  }, [modelDays]);

  // 模型按区间总 token 排序：前五名各占一色；区间内完全没有模型归属
  // （如缺模型字段的旧会话）时整条趋势退回单色「未知」，不留白。
  const series = useMemo<SeriesEntry[]>(() => {
    const totals = new Map<string, number>();
    for (const item of modelDays) {
      totals.set(item.model, (totals.get(item.model) ?? 0) + item.tokens);
    }
    const ranked = [...totals.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    const entries = ranked
      .slice(0, SERIES_COLORS.length)
      .map(([model], index) => ({ key: model, label: model, color: SERIES_COLORS[index] }));
    if (entries.length === 0) {
      return [{ key: UNKNOWN_KEY, label: t("common.unknown"), color: SERIES_COLORS[0] }];
    }
    return entries;
  }, [modelDays, t]);

  const singleUnknown = series.length === 1 && series[0].key === UNKNOWN_KEY;

  // 一天里各 key 的用量。未进前五的模型与缺模型归属的用量都并入「其他」，
  // 用 day 总量减去已归属部分反推，保证堆叠总量与 day.tokens 严格一致。
  const valuesFor = useCallback(
    (day: StatsDayView): Map<string, SegmentValue> => {
      const values = new Map<string, SegmentValue>();
      if (singleUnknown) {
        values.set(UNKNOWN_KEY, {
          tokens: day.tokens,
          calls: day.assistantCalls,
          errors: day.assistantErrors,
          cost: day.cost,
        });
        return values;
      }
      const bucket = byDay.get(day.dayStart);
      let tokens = 0;
      let calls = 0;
      let errors = 0;
      let cost: number | undefined;
      for (const entry of series) {
        if (entry.key === OTHERS_KEY) continue;
        const item = bucket?.get(entry.key);
        if (item == null) continue;
        values.set(entry.key, {
          tokens: item.tokens,
          calls: item.calls,
          errors: item.errors,
          cost: item.cost,
        });
        tokens += item.tokens;
        calls += item.calls;
        errors += item.errors;
        if (item.cost != null) cost = (cost ?? 0) + item.cost;
      }
      const otherTokens = Math.max(0, day.tokens - tokens);
      const otherCalls = Math.max(0, day.assistantCalls - calls);
      if (otherTokens > 0 || otherCalls > 0) {
        values.set(OTHERS_KEY, {
          tokens: otherTokens,
          calls: otherCalls,
          errors: Math.max(0, day.assistantErrors - errors),
          cost: day.cost != null ? Math.max(0, day.cost - (cost ?? 0)) : undefined,
        });
      }
      return values;
    },
    [byDay, series, singleUnknown],
  );

  // 「其他」图例行只在确实存在兜底用量时出现。
  const hasOthers = useMemo(
    () =>
      !singleUnknown &&
      days.some((day) => {
        const values = valuesFor(day);
        return (values.get(OTHERS_KEY)?.tokens ?? 0) > 0;
      }),
    [days, valuesFor, singleUnknown],
  );

  const legend = useMemo<SeriesEntry[]>(() => {
    if (singleUnknown || hasOthers) {
      const extra: SeriesEntry = singleUnknown
        ? { key: UNKNOWN_KEY, label: t("common.unknown"), color: SERIES_COLORS[0] }
        : { key: OTHERS_KEY, label: t("stats.others"), color: OTHERS_COLOR };
      return [...series.filter((entry) => entry.key !== OTHERS_KEY), extra];
    }
    return series;
  }, [series, singleUnknown, hasOthers, t]);

  // 无悬停时图例显示区间合计；悬停某天则切到当天明细。
  const rangeTotals = useMemo(() => {
    const perSeries = new Map<string, SegmentValue>();
    let cost: number | undefined;
    for (const day of days) {
      for (const [key, value] of valuesFor(day)) {
        const acc = perSeries.get(key) ?? { tokens: 0, calls: 0, errors: 0 };
        acc.tokens += value.tokens;
        acc.calls += value.calls;
        acc.errors += value.errors;
        if (value.cost != null) acc.cost = (acc.cost ?? 0) + value.cost;
        perSeries.set(key, acc);
      }
      if (day.cost != null) cost = (cost ?? 0) + day.cost;
    }
    return { perSeries, cost };
  }, [days, valuesFor]);

  const activeDay = hoverDay != null ? days.find((day) => day.dayStart === hoverDay) : undefined;
  const active = useMemo(() => {
    if (activeDay) {
      return { perSeries: valuesFor(activeDay), cost: activeDay.cost };
    }
    return { perSeries: rangeTotals.perSeries, cost: rangeTotals.cost };
  }, [activeDay, valuesFor, rangeTotals]);

  const totalTokens = activeDay ? activeDay.tokens : days.reduce((sum, day) => sum + day.tokens, 0);
  const totalCalls = activeDay
    ? activeDay.assistantCalls
    : days.reduce((sum, day) => sum + day.assistantCalls, 0);

  return (
    <>
      <div className="stats-trend-chart">
        <div
          className="stats-trend"
          role="img"
          aria-label={t("stats.trend")}
          onMouseLeave={() => setHoverDay(null)}
        >
          {days.map((day) => {
            const values = valuesFor(day);
            const stack = legend
              .map((entry) => ({ entry, value: values.get(entry.key) }))
              .filter(
                (item): item is { entry: SeriesEntry; value: SegmentValue } =>
                  item.value != null && item.value.tokens > 0,
              );
            const height = maxTokens > 0 ? Math.max(2, (day.tokens / maxTokens) * 100) : 2;
            return (
              <div
                key={day.dayStart}
                className="stats-trend-col"
                onMouseEnter={() => setHoverDay(day.dayStart)}
                title={`${dayLabel(day.dayStart, locale)} · ${formatTokens(day.tokens)} tok · ${formatCount(day.assistantCalls)} ${t("stats.calls")}`}
              >
                <div className="stats-trend-bar" style={{ height: `${height}%` }}>
                  {day.tokens <= 0 ? (
                    <i className="stats-trend-seg stub" style={{ height: "100%" }} />
                  ) : (
                    [...stack].reverse().map(({ entry, value }) => (
                      <i
                        key={entry.key}
                        className={`stats-trend-seg${
                          hoverSeries != null && hoverSeries !== entry.key ? " dim" : ""
                        }`}
                        style={{
                          height: `${Math.max(0, (value.tokens / day.tokens) * 100)}%`,
                          background: entry.color,
                        }}
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="stats-trend-axis">
          <span>{dayLabel(days[0].dayStart, locale)}</span>
          <span>{dayLabel(days[days.length - 1].dayStart, locale)}</span>
        </div>
      </div>
      <div className="stats-trend-legend" onMouseLeave={() => setHoverSeries(null)}>
        <span className="stats-trend-legend-date">
          {activeDay
            ? dayLabel(activeDay.dayStart, locale)
            : `${dayLabel(days[0].dayStart, locale)} – ${dayLabel(days[days.length - 1].dayStart, locale)}`}
        </span>
        <div className="stats-trend-legend-rows">
          {legend.map((entry) => {
            const value = active.perSeries.get(entry.key) ?? { tokens: 0, calls: 0, errors: 0 };
            return (
              <button
                type="button"
                key={entry.key}
                className={`stats-legend-row${hoverSeries === entry.key ? " active" : ""}`}
                onMouseEnter={() => setHoverSeries(entry.key)}
                onFocus={() => setHoverSeries(entry.key)}
                onBlur={() => setHoverSeries(null)}
              >
                <i className="stats-legend-swatch" style={{ background: entry.color }} />
                <span className="stats-legend-name" title={entry.label}>{entry.label}</span>
                <span className="stats-legend-value">
                  {formatCount(value.calls)} · {formatTokens(value.tokens)}
                  {value.cost != null && value.cost > 0 && <b>{formatCost(value.cost)}</b>}
                  {value.errors > 0 && <em>{t("stats.failedCount", { count: value.errors })}</em>}
                </span>
              </button>
            );
          })}
        </div>
        <div className="stats-legend-total">
          <span>{t("stats.total")}</span>
          <span>
            {formatCount(totalCalls)} · {formatTokens(totalTokens)}
            {active.cost != null && active.cost > 0 && <b>{formatCost(active.cost)}</b>}
          </span>
        </div>
      </div>
    </>
  );
}
