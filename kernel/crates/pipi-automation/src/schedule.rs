//! 调度计划：三种预设的下一次触发时间。
//!
//! 时间口径是本机时区。触发器只表达「墙上时间」，不保存时区偏移；同一份定义
//! 换机器后按新机器的本地时间解释（本地优先应用的取舍，见设计文档）。
//!
//! `interval` 以调用方给的锚点（上一次运行开始时间）加固定分钟数；
//! `daily` / `weekly` 返回**严格晚于**锚点的下一个墙上时刻。调度器负责决定
//! 锚点与「最多补跑一次」的策略。

use chrono::{
    DateTime, Datelike, Duration, Local, LocalResult, NaiveDateTime, NaiveTime, SecondsFormat,
    TimeZone, Utc,
};

use pipi_protocol::automation::{AutomationTrigger, SchedulePreset};

/// `interval` 的上限：7 天。
pub const MAX_INTERVAL_MINUTES: u32 = 7 * 24 * 60;

/// 调度计划错误。定义在保存前已校验，这里的错误用于防御性路径（手工改文件
/// 后绕过校验、未来字段组合变化）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScheduleError {
    /// 触发器字段组合不成立。
    InvalidTrigger,
    /// `HH:MM` 解析失败。
    InvalidTime(String),
    /// `interval` 分钟数越界。
    InvalidInterval(u32),
    /// 时区解析不出一个存在的本地时刻（极端 DST 边界）。
    UnresolvableTime,
}

impl std::fmt::Display for ScheduleError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidTrigger => formatter.write_str("Invalid schedule trigger"),
            Self::InvalidTime(value) => write!(formatter, "Invalid schedule time \"{value}\""),
            Self::InvalidInterval(minutes) => write!(
                formatter,
                "Invalid interval of {minutes} minutes (expected 1..={MAX_INTERVAL_MINUTES})"
            ),
            Self::UnresolvableTime => formatter.write_str("The local time cannot be resolved"),
        }
    }
}

impl std::error::Error for ScheduleError {}

/// 解析 `HH:MM`（严格两位小时与分钟，24 小时制）。
pub fn parse_wall_time(value: &str) -> Result<NaiveTime, ScheduleError> {
    let bytes = value.as_bytes();
    let valid_shape = bytes.len() == 5
        && bytes[0].is_ascii_digit()
        && bytes[1].is_ascii_digit()
        && bytes[2] == b':'
        && bytes[3].is_ascii_digit()
        && bytes[4].is_ascii_digit();
    if !valid_shape {
        return Err(ScheduleError::InvalidTime(value.to_string()));
    }
    let hour: u32 = value[0..2]
        .parse()
        .map_err(|_| ScheduleError::InvalidTime(value.to_string()))?;
    let minute: u32 = value[3..5]
        .parse()
        .map_err(|_| ScheduleError::InvalidTime(value.to_string()))?;
    NaiveTime::from_hms_opt(hour, minute, 0)
        .ok_or_else(|| ScheduleError::InvalidTime(value.to_string()))
}

/// 当前本机时间。调度器与实际执行共用这一处。
pub fn now_local() -> DateTime<Local> {
    Local::now()
}

/// 以 Unix 毫秒为锚点的下一次触发时间；供宿主调度器与 `nextRunAt` 展示共用。
pub fn next_run_at_ms(
    trigger: &AutomationTrigger,
    anchor_ms: u64,
) -> Result<Option<u64>, ScheduleError> {
    let anchor = local_from_millis(anchor_ms).ok_or(ScheduleError::UnresolvableTime)?;
    Ok(next_run_after(trigger, anchor)?.map(|time| time.timestamp_millis() as u64))
}

/// 把 Unix 毫秒格式化为本机时区 RFC3339（模板变量 `run.startedAt` 用）。
pub fn local_rfc3339(ms: u64) -> String {
    local_from_millis(ms)
        .map(|time| time.to_rfc3339_opts(SecondsFormat::Secs, false))
        .unwrap_or_default()
}

fn local_from_millis(ms: u64) -> Option<DateTime<Local>> {
    let millis = i64::try_from(ms).ok()?;
    DateTime::<Utc>::from_timestamp_millis(millis).map(|time| time.with_timezone(&Local))
}

/// 严格晚于 `after` 的下一次触发时间；`manual` 返回 `None`。
pub fn next_run_after(
    trigger: &AutomationTrigger,
    after: DateTime<Local>,
) -> Result<Option<DateTime<Local>>, ScheduleError> {
    if !trigger.is_scheduled() {
        return Ok(None);
    }
    match trigger.preset {
        Some(SchedulePreset::Interval) => {
            let minutes = trigger.minutes.ok_or(ScheduleError::InvalidTrigger)?;
            if !(1..=MAX_INTERVAL_MINUTES).contains(&minutes) {
                return Err(ScheduleError::InvalidInterval(minutes));
            }
            Ok(Some(after + Duration::minutes(i64::from(minutes))))
        }
        Some(SchedulePreset::Daily) => {
            let time = parse_wall_time(
                trigger
                    .time
                    .as_deref()
                    .ok_or(ScheduleError::InvalidTrigger)?,
            )?;
            for offset in 0..=2 {
                let date = after.date_naive() + Duration::days(offset);
                if let Some(candidate) = resolve_local(date.and_time(time))
                    && candidate > after
                {
                    return Ok(Some(candidate));
                }
            }
            Err(ScheduleError::UnresolvableTime)
        }
        Some(SchedulePreset::Weekly) => {
            let time = parse_wall_time(
                trigger
                    .time
                    .as_deref()
                    .ok_or(ScheduleError::InvalidTrigger)?,
            )?;
            let weekdays = trigger
                .weekdays
                .as_deref()
                .ok_or(ScheduleError::InvalidTrigger)?;
            for offset in 0..=7 {
                let date = after.date_naive() + Duration::days(offset);
                let weekday = date.weekday().number_from_monday() as u8;
                if !weekdays.contains(&weekday) {
                    continue;
                }
                if let Some(candidate) = resolve_local(date.and_time(time))
                    && candidate > after
                {
                    return Ok(Some(candidate));
                }
            }
            Err(ScheduleError::UnresolvableTime)
        }
        None => Err(ScheduleError::InvalidTrigger),
    }
}

/// 把墙上时间解析成本机时刻。
///
/// - 重复的时刻（夏令时回拨）取较早者；
/// - 不存在的时刻（夏令时前拨）顺延到下一个存在的分钟，最多找 2 小时。
fn resolve_local(value: NaiveDateTime) -> Option<DateTime<Local>> {
    match Local.from_local_datetime(&value) {
        LocalResult::Single(time) => Some(time),
        LocalResult::Ambiguous(earliest, _) => Some(earliest),
        LocalResult::None => {
            let mut candidate = value;
            for _ in 0..120 {
                candidate += Duration::minutes(1);
                match Local.from_local_datetime(&candidate) {
                    LocalResult::Single(time) => return Some(time),
                    LocalResult::Ambiguous(earliest, _) => return Some(earliest),
                    LocalResult::None => {}
                }
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> DateTime<Local> {
        Local
            .with_ymd_and_hms(year, month, day, hour, minute, 0)
            .earliest()
            .expect("test wall time must exist")
    }

    #[test]
    fn manual_has_no_next_run() {
        assert_eq!(
            next_run_after(&AutomationTrigger::manual(), local(2026, 11, 15, 8, 0)).unwrap(),
            None
        );
    }

    #[test]
    fn interval_adds_minutes_from_anchor() {
        let trigger = AutomationTrigger::interval(30);
        let next = next_run_after(&trigger, local(2026, 11, 15, 8, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 15, 8, 30));
    }

    #[test]
    fn interval_bounds_are_enforced() {
        for minutes in [0, MAX_INTERVAL_MINUTES + 1] {
            assert!(next_run_after(&AutomationTrigger::interval(minutes), now_local()).is_err());
        }
    }

    #[test]
    fn daily_before_time_is_today() {
        let trigger = AutomationTrigger::daily("09:00");
        let next = next_run_after(&trigger, local(2026, 11, 15, 8, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 15, 9, 0));
    }

    #[test]
    fn daily_after_time_is_tomorrow() {
        let trigger = AutomationTrigger::daily("09:00");
        let next = next_run_after(&trigger, local(2026, 11, 15, 10, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 16, 9, 0));
    }

    #[test]
    fn daily_at_exact_time_is_strictly_after() {
        let trigger = AutomationTrigger::daily("09:00");
        let next = next_run_after(&trigger, local(2026, 11, 15, 9, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 16, 9, 0));
    }

    #[test]
    fn weekly_picks_the_next_matching_weekday() {
        // 2026-11-15 是周日；下一个周一是 11-16。
        let trigger = AutomationTrigger::weekly("09:00", vec![1]);
        let next = next_run_after(&trigger, local(2026, 11, 15, 8, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 16, 9, 0));
    }

    #[test]
    fn weekly_today_after_time_rolls_to_next_week() {
        // 周一 10:00 已过，下一个周一在 11-23。
        let trigger = AutomationTrigger::weekly("09:00", vec![1]);
        let next = next_run_after(&trigger, local(2026, 11, 16, 10, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 23, 9, 0));
    }

    #[test]
    fn weekly_with_multiple_days_uses_the_earliest() {
        // 周日 08:00，周二与周四都匹配；下一个是周二 11-17。
        let trigger = AutomationTrigger::weekly("09:00", vec![2, 4]);
        let next = next_run_after(&trigger, local(2026, 11, 15, 8, 0))
            .unwrap()
            .unwrap();
        assert_eq!(next, local(2026, 11, 17, 9, 0));
    }

    #[test]
    fn wall_time_requires_strict_hh_mm() {
        assert!(parse_wall_time("09:00").is_ok());
        assert!(parse_wall_time("00:00").is_ok());
        assert!(parse_wall_time("23:59").is_ok());
        for invalid in ["9:00", "09:0", "24:00", "09:60", "0900", "", "09:00:00"] {
            assert!(
                parse_wall_time(invalid).is_err(),
                "{invalid} should be rejected"
            );
        }
    }

    #[test]
    fn schedule_without_preset_is_rejected() {
        let mut trigger = AutomationTrigger::daily("09:00");
        trigger.preset = None;
        assert_eq!(
            next_run_after(&trigger, now_local()),
            Err(ScheduleError::InvalidTrigger)
        );
    }
}
