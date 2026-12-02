//! 统计的 token / 成本累加口径：所有派生结构共用同一套实现，避免前端或各分支各算一遍。

use super::{DayStats, ModelDayStats, ModelStats, SessionStatsRow, StatsTotals};

pub(super) fn token_total(input: u64, output: u64, cache_read: u64, cache_write: u64) -> u64 {
    input + output + cache_read + cache_write
}

macro_rules! impl_add_usage {
    ($ty:ty, $calls:ident) => {
        impl $ty {
            pub(super) fn add_call(&mut self, usage: &pipi_protocol::Usage, cost: Option<f64>) {
                self.$calls += 1;
                self.input += usage.input;
                self.output += usage.output;
                self.cache_read += usage.cache_read;
                self.cache_write += usage.cache_write;
                self.tokens =
                    token_total(self.input, self.output, self.cache_read, self.cache_write);
                if let Some(value) = cost {
                    self.cost = Some(round_cost(self.cost.unwrap_or(0.0) + value));
                } else {
                    self.unpriced_calls += 1;
                }
            }
        }
    };
}

impl_add_usage!(StatsTotals, assistant_calls);
impl_add_usage!(DayStats, assistant_calls);
impl_add_usage!(ModelStats, calls);
impl_add_usage!(ModelDayStats, calls);
impl_add_usage!(SessionStatsRow, assistant_calls);

fn round_cost(value: f64) -> f64 {
    (value * 1_000_000.0).round() / 1_000_000.0
}
