//! 上下文压缩：策略 + 流水线。
//!
//! 设计要点（对齐 pi 的 `preparation` 与 codex 的 compaction 生命周期思路）：
//!
//! - **触发**由 runtime 决定（预算 + turn 边界），策略只回答「我能不能压」；
//! - **策略产出 [`Plan`]，不直接改历史** —— 于是不变量能统一校验、UI 能观测、
//!   落盘能回放，三件事都只依赖这一层；
//! - 策略分两类，这条线决定扩展成本：
//!   - **投影式**（[`project`] 路径）：**可从原始历史重算** —— 纯函数、确定性、
//!     不落盘，只在组装请求时应用（`transform_context`）。加一档不动会话格式。
//!   - **替换式**（[`compact`] 路径）：信息已丢失（摘要），必须落盘成 compaction
//!     条目并在回放时重建。
//!
//! 两类刻意分成两条路径：投影式是同步纯函数、可重算所以不落盘；替换式要发
//! 请求（async）且改变持久状态 —— 合成一条只会逼出「假的 async」，或让投影式
//! 拿到不该有的写权限。每条路径的档位是具象类型、顺序写死在入口里：加一档 =
//! 写一个策略 + 在入口里加一行调用。

mod edit;
mod llm;
mod tool_output;

use edit::LlmEdit;
use llm::LlmSummarize;
use tool_output::ToolOutputPrune;

use crate::context::{
    DEFAULT_RESERVE_TOKENS, context_tokens, estimate_context_tokens, prune_cut_index,
};
use pipi_protocol::compaction::normalize_threshold_percent;
use pipi_protocol::provider::Provider;
use pipi_protocol::{AbortSignal, Message, Model, StreamOptions, Usage};

/// 工具结果正文：文本逐块拼接，图片给占位符（摘要与编辑共用）。
fn tool_result_body(content: &[pipi_protocol::ToolResultContent]) -> String {
    content
        .iter()
        .map(|part| match part {
            pipi_protocol::ToolResultContent::Text { text } => text.clone(),
            pipi_protocol::ToolResultContent::Image { .. } => "[image]".into(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// 保留近期原文轮次的 token 预算（对齐 pi 的 keepRecentTokens 默认值）。
pub const KEEP_RECENT_TOKENS: u64 = 20_000;

/// 摘要请求的最大输出预算（含模型的思考 token）。对齐 pi：最多使用预留空间的 80%。
pub const SUMMARY_MAX_TOKENS: u32 = (DEFAULT_RESERVE_TOKENS as u32) * 4 / 5;

/// 显式压缩目标下摘要输出的硬顶。只用于 `summary_max_for` 的目标缩放路径；
/// 未配置目标的 Agent 仍走 [`SUMMARY_MAX_TOKENS`]，行为不变。
pub const SUMMARY_MAX_TOKENS_CEILING: u32 = 20_000;

/// 小窗口仍给摘要留出基本的输出空间；这不是大窗口的固定上限。
const MIN_SUMMARY_MAX_TOKENS: u32 = 1_024;

/// 旧工具输出清理：最近这么多个工具输出保持原样（还在用的细节别动）。
pub const TOOL_OUTPUT_KEEP: usize = 6;

/// 小于这个字符数的工具输出不值得清理 —— 占位符本身也要花 token。
pub const TOOL_OUTPUT_MIN_CHARS: usize = 400;

/// Agent 主导的编辑式压缩：只在完整历史能塞进一次模型调用时使用（默认 100k）。
/// 超过这个量的历史继续走摘要，避免一次编辑调用比摘要还贵。
pub const AGENT_EDIT_MAX_INPUT_TOKENS: u64 = 100_000;

/// 编辑调用的输出上限（返回的是一份索引清单，正常远小于这个数）。
pub const AGENT_EDIT_MAX_OUTPUT_TOKENS: u32 = 4_096;

/// 替换式压缩的触发方式：摘要（现有）或 Agent 编辑（新增）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CompactMode {
    #[default]
    Summary,
    Edit,
}

/// 压缩预算。默认值集中在这里，从模型的上下文窗口推导；调参只改这一处。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Budget {
    /// 模型上下文窗口；0 表示未知（不启用压缩）。
    pub context_window: u64,
    /// 自动压缩阈值：上下文占用达到窗口的这个百分比时触发（1–100）。
    /// 越界值在 [`Budget::from_window`] 里归一化，所以这里始终是合法值。
    pub threshold_percent: u8,
    /// 给模型回复预留的空间。
    pub reserve: u64,
    /// 保留近期原文轮次的 token 预算。
    pub keep_recent: u64,
    /// 摘要请求的输出 token 上限。
    pub summary_max: u32,
    /// 可选的压缩后上下文目标（占压缩前估算 token 的百分比）；None 保持旧尾部预算。
    pub target_percent: Option<u8>,
    /// 保留最近几个工具输出的原文。
    pub tool_output_keep: usize,
    /// 小于这个字符数的工具输出不值得清理。
    pub tool_output_min_chars: usize,
}

impl Budget {
    /// `threshold_percent` 越界（0 或 >100）时退回默认值 —— 手改过的
    /// agent.json 不该让压缩失效或变得不可预期。
    pub fn from_window(context_window: u64, threshold_percent: u8) -> Budget {
        let threshold_percent = normalize_threshold_percent(threshold_percent);
        let trigger_tokens = context_window.saturating_mul(threshold_percent as u64) / 100;
        // keep_budget 会为摘要扣两倍预算；小窗口最多用剩余空间的 1/4，
        // 这样还有至少一半可用于保留近期原文（直到 keep_recent 上限）。
        let available = trigger_tokens.saturating_sub(DEFAULT_RESERVE_TOKENS);
        let summary_max =
            (available / 4).clamp(MIN_SUMMARY_MAX_TOKENS as u64, SUMMARY_MAX_TOKENS as u64) as u32;
        Budget {
            context_window,
            threshold_percent,
            reserve: DEFAULT_RESERVE_TOKENS,
            keep_recent: KEEP_RECENT_TOKENS,
            summary_max,
            target_percent: None,
            tool_output_keep: TOOL_OUTPUT_KEEP,
            tool_output_min_chars: TOOL_OUTPUT_MIN_CHARS,
        }
    }

    /// 只改变摘要后的目标，不改变自动压缩的触发线。
    pub fn with_target_percent(mut self, target_percent: Option<u8>) -> Budget {
        self.target_percent = target_percent.filter(|value| (1..=99).contains(value));
        self
    }

    /// 本次摘要的输出上限。
    ///
    /// 显式配置了压缩目标（`compactTargetPercent`）时，按压缩前整段历史的估算
    /// token 的同一百分比给摘要留输出空间，并收敛到
    /// [`MIN_SUMMARY_MAX_TOKENS`, `SUMMARY_MAX_TOKENS_CEILING`]；没有目标时沿用
    /// 固定预算 [`Budget::summary_max`]（旧 Agent 行为不变）。
    ///
    /// `tokens_before` 是压缩前整段历史的估算 token（`Preparation::tokens()`），
    /// 不是只算被摘要的那一段。
    pub fn summary_max_for(&self, tokens_before: u64) -> u32 {
        match self.target_percent {
            Some(percent) => (tokens_before.saturating_mul(percent as u64) / 100).clamp(
                MIN_SUMMARY_MAX_TOKENS as u64,
                SUMMARY_MAX_TOKENS_CEILING as u64,
            ) as u32,
            None => self.summary_max,
        }
    }

    /// 触发阈值：占用超过「窗口 × 百分比」才值得动用压缩。
    ///
    /// 这是压缩**唯一**的触发口径 —— 投影式（清理 / 硬裁）、替换式（摘要）
    /// 与手动压缩的预检都读它，不要再各算一套。
    pub fn trigger_tokens(&self) -> u64 {
        self.context_window
            .saturating_mul(self.threshold_percent as u64)
            / 100
    }

    /// 保留尾部的预算：先给摘要自身与模型回复留位置，再收敛到 `keep_recent` 以内。
    pub fn keep_budget(&self) -> u64 {
        self.max_tail_budget().min(self.keep_recent)
    }

    fn max_tail_budget(&self) -> u64 {
        self.trigger_tokens()
            .saturating_sub(self.reserve)
            .saturating_sub(self.summary_max as u64 * 2)
    }

    /// 本次摘要保留原文的预算。显式目标包含摘要，因此先扣摘要输出上限；
    /// 实际结果还会受 user 轮次边界和 token 估算误差影响。
    pub fn keep_budget_for(&self, tokens_before: u64) -> u64 {
        match self.target_percent {
            None => self.keep_budget(),
            Some(percent) => {
                let target_tokens = tokens_before.saturating_mul(percent as u64) / 100;
                target_tokens
                    .saturating_sub(self.summary_max as u64)
                    .min(self.max_tail_budget())
            }
        }
    }
}

/// 一次压缩的只读输入（pi 的 preparation：策略只看到「压什么、留多少」）。
pub struct Preparation<'a> {
    pub messages: &'a [Message],
    pub budget: Budget,
}

impl<'a> Preparation<'a> {
    pub fn new(messages: &'a [Message], budget: Budget) -> Self {
        Preparation { messages, budget }
    }

    /// 当前历史的估算 token（投影式策略用：只依赖原始历史，可重算）。
    pub fn estimated_tokens(&self) -> u64 {
        estimate_context_tokens(self.messages)
    }

    /// 当前上下文占用：有有效助手 usage 时以它为锚（见 [`context_tokens`]）。
    /// 替换式策略（摘要预算）与触发判断用它，口径与 `needs_compaction` 一致。
    pub fn tokens(&self) -> u64 {
        context_tokens(self.messages)
    }

    /// 投影式策略的超线判断。用估算而不是锚定值：清理/裁剪会改变历史，
    /// 而锚定值来自旧请求，不随投影下降，拿它判断会过度裁剪。
    pub fn over_budget(&self) -> bool {
        self.estimated_tokens() > self.budget.trigger_tokens()
    }

    /// 历史首条若是上次注入的摘要，取出正文 —— 重复压缩时交回给模型，
    /// 避免措辞与事实逐轮漂移（pi 的 previousSummary 语义）。
    pub fn previous_summary(&self) -> Option<&str> {
        self.messages
            .first()
            .and_then(pipi_protocol::session::summary_text)
    }
}

/// 替换式策略的执行环境（投影式忽略它）。
pub struct StrategyEnv<'a> {
    pub provider: &'a dyn Provider,
    pub model: &'a Model,
    pub options: &'a StreamOptions,
    pub abort: AbortSignal,
    /// 摘要调用失败重发策略（与对话共用同一份，见 [`crate::retry`]）。
    pub retry: crate::retry::RetryPolicy,
}

/// 一次 Agent 编辑的审计信息（策略产出，runtime 换算成条目 id 落盘）。
#[derive(Debug, Clone, Default)]
pub struct EditOps {
    /// 被清成占位符的工具结果（原历史下标 + 占位文本）。
    pub cleared: Vec<ClearedOp>,
    /// 整条删除的原历史下标。
    pub removed: Vec<usize>,
    /// 剥掉 Thinking 块的 assistant 原历史下标。
    pub thinking_removed: Vec<usize>,
    /// 给 UI / git 摘要看的说明。
    pub note: String,
}

/// 一条工具结果清理操作。
#[derive(Debug, Clone)]
pub struct ClearedOp {
    pub index: usize,
    pub text: String,
}

/// 策略产出的「改写计划」。
///
/// 策略不直接改历史：不变量统一校验、UI 可观测、落盘可回放都依赖这一层。
#[derive(Debug, Clone, Default)]
pub struct Plan {
    /// 就地改写（消息下标 → 新消息）。投影式与编辑式用它。
    pub rewrites: Vec<(usize, Message)>,
    /// 整条删除的消息下标（编辑式用它；不得与保留/注入混用）。
    pub removals: Vec<usize>,
    /// 丢弃此下标之前的消息（摘要用）。`None` = 不丢。
    pub keep_from: Option<usize>,
    /// 注入历史头部的消息（摘要消息）。
    pub injections: Vec<Message>,
    /// 生成摘要/编辑计划那次调用的用量（计入会话账本）。
    pub usage: Option<Usage>,
    /// Agent 编辑的审计信息；摘要/投影保持 `None`。
    pub edit: Option<EditOps>,
}

impl Plan {
    pub fn is_noop(&self) -> bool {
        self.rewrites.is_empty()
            && self.removals.is_empty()
            && self.keep_from.is_none()
            && self.injections.is_empty()
    }

    /// 应用计划。**调用前必须过 [`validate`]**（就地改写/删除不可与保留/注入
    /// 混用，否则下标语义会错位）。
    pub fn apply(&self, messages: &[Message]) -> Vec<Message> {
        // 编辑式路径：rewrites/removals 都按**原始下标**解释；先标记删除、
        // 再改写、最后展平，避免删除导致后续下标漂移。
        if !self.removals.is_empty() || !self.rewrites.is_empty() {
            let mut slots: Vec<Option<Message>> = messages.iter().cloned().map(Some).collect();
            for index in &self.removals {
                if let Some(slot) = slots.get_mut(*index) {
                    *slot = None;
                }
            }
            for (index, replacement) in &self.rewrites {
                if let Some(slot) = slots.get_mut(*index) {
                    *slot = Some(replacement.clone());
                }
            }
            return slots.into_iter().flatten().collect();
        }
        let start = self.keep_from.unwrap_or(0).min(messages.len());
        let mut out: Vec<Message> = self.injections.clone();
        out.extend(messages[start..].iter().cloned());
        out
    }
}

/// 计划校验：压缩的硬不变量只在这一处检查，任何策略都绕不过（fail-closed）。
pub fn validate(messages: &[Message], plan: &Plan) -> Result<(), String> {
    if (!plan.rewrites.is_empty() || !plan.removals.is_empty())
        && (plan.keep_from.is_some() || !plan.injections.is_empty())
    {
        return Err("计划同时使用就地改写/删除与保留/注入：下标语义会错位".into());
    }
    let mut removed = std::collections::HashSet::new();
    for index in &plan.removals {
        if *index >= messages.len() {
            return Err(format!("删除下标越界：{index}"));
        }
        removed.insert(*index);
    }
    for (index, replacement) in &plan.rewrites {
        if removed.contains(index) {
            return Err(format!("同一条消息不能既删除又改写：{index}"));
        }
        let Some(original) = messages.get(*index) else {
            return Err(format!("就地改写下标越界：{index}"));
        };
        if original.role() != replacement.role() {
            return Err(format!(
                "就地改写不得改变消息角色：{} → {}",
                original.role(),
                replacement.role()
            ));
        }
    }
    if let Some(start) = plan.keep_from {
        if start > messages.len() {
            return Err(format!("保留起点越界：{start}"));
        }
        // 保留段的第一条不能是工具结果 —— 它的 assistant tool_call 已被摘要
        // 带走，端点会按协议拒绝（与 prune_oldest 同一不变量）。
        if let Some(first) = messages.get(start)
            && first.role() == "toolResult"
        {
            return Err("保留起点落在工具结果上：会孤立 toolResult".into());
        }
    }
    Ok(())
}

/// 应用后的历史不得比应用前**更破损**。
///
/// 用「破损度」而不是「是否合法」来判：历史里本来就可能有中段悬挂（被中断
/// 的运行留下无主调用，发送前才由 `context::repair_tool_pairing` 兜底），
/// 那种破损不是压缩造成的 —— 若要求输出必须绝对合法，一档压缩会因为别人的
/// 旧伤被整档禁用。只要求「不新增破损」。
pub fn validate_result(before: &[Message], after: &[Message]) -> Result<(), String> {
    let (missing_before, orphan_before) = pairing_damage(before);
    let (missing_after, orphan_after) = pairing_damage(after);
    if missing_after > missing_before || orphan_after > orphan_before {
        return Err(format!(
            "压缩后的历史破坏了工具配对不变量：无主调用 {missing_before}→{missing_after}、\
             孤儿结果 {orphan_before}→{orphan_after}"
        ));
    }
    Ok(())
}

/// 破损度：没有结果回答的 tool_call 数、找不到对应调用的孤儿 tool_result 数。
fn pairing_damage(messages: &[Message]) -> (usize, usize) {
    use std::collections::HashSet;
    let calls: HashSet<&str> = messages
        .iter()
        .flat_map(|message| message.tool_calls())
        .filter_map(|block| match block {
            pipi_protocol::ContentBlock::ToolCall { id, .. } => Some(id.as_str()),
            _ => None,
        })
        .collect();
    let results: HashSet<&str> = messages
        .iter()
        .filter_map(|message| match message {
            Message::ToolResult { tool_call_id, .. } => Some(tool_call_id.as_str()),
            _ => None,
        })
        .collect();
    (
        calls.difference(&results).count(),
        results.difference(&calls).count(),
    )
}

/// 硬裁剪（投影式，保底档）：超预算时从最旧的完整轮次开始丢弃。
struct BoundaryPrune;

impl BoundaryPrune {
    pub(super) const NAME: &'static str = "boundary-prune";

    pub(super) fn plan(&self, prep: &Preparation<'_>) -> Plan {
        Plan {
            // 硬裁是最后一档：裁到触发线为止（裁完不该马上又触发压缩）
            keep_from: prune_cut_index(prep.messages, prep.budget.trigger_tokens()),
            ..Default::default()
        }
    }
}

/// 应用投影式流水线（组装请求时调用）。
///
/// 结果**不落盘**：回放时用同一份逻辑重算，于是 live 与重开自然一致 ——
/// 这是「可重算就不持久化」这条规则的直接收益。顺序即成本顺序：先清旧工具
/// 输出（不花 LLM 调用、不动对话结构），仍超预算才硬裁；每档看到的是前一档
/// 应用后的历史。任何一档出问题只跳过它自己，不影响其余档与会话。
pub fn project(messages: Vec<Message>, budget: Budget) -> Vec<Message> {
    if budget.context_window == 0 {
        return messages;
    }
    // 与 `Preparation::over_budget` 同一口径：估算没过触发线时两档都不会生效，
    // 先短路可以省掉后面两次全量估算（工具参数序列化是主要成本）。
    if estimate_context_tokens(&messages) <= budget.trigger_tokens() {
        return messages;
    }
    let current = apply_projection(messages, budget, ToolOutputPrune::NAME, |prep| {
        ToolOutputPrune.plan_if_applies(prep)
    });
    // 硬裁的 `plan` 自己会回答「是否需要裁」（`prune_cut_index` 返回 None 即
    // no-op），所以这里不必再先做一次全量 token 估算。
    apply_projection(current, budget, BoundaryPrune::NAME, |prep| {
        Some(BoundaryPrune.plan(prep))
    })
}

/// 跑一档投影策略：不适用、空计划或校验失败都只跳过这一档。
fn apply_projection(
    current: Vec<Message>,
    budget: Budget,
    name: &'static str,
    plan_for: impl FnOnce(&Preparation<'_>) -> Option<Plan>,
) -> Vec<Message> {
    let plan = match plan_for(&Preparation::new(&current, budget)) {
        Some(plan) if !plan.is_noop() => plan,
        _ => return current,
    };
    if let Err(error) = validate(&current, &plan) {
        eprintln!("pipi: 投影式压缩「{name}」计划不合法，已跳过: {error}");
        return current;
    }
    let next = plan.apply(&current);
    if let Err(error) = validate_result(&current, &next) {
        eprintln!("pipi: 投影式压缩「{name}」结果不合法，已跳过: {error}");
        return current;
    }
    next
}

/// 替换式压缩的结果（runtime 据此落盘 compaction 条目）。
#[derive(Debug, Clone)]
pub struct Compacted {
    /// 压缩后的完整消息历史（注入的消息在前，保留的原文在后）。
    pub messages: Vec<Message>,
    /// 被摘要替换掉的消息条数。
    pub replaced: usize,
    /// 产出它的策略名（诊断与 UI）。
    pub strategy: &'static str,
    /// 保留区间在**输入历史**里的起点下标 —— runtime 换算成条目 id 落盘
    /// （`keep_from_entry`），回放时才留得住这段原文。
    pub keep_from: Option<usize>,
    /// 摘要/编辑调用的用量（计入会话账本）。
    pub usage: Option<Usage>,
    /// Agent 编辑的审计信息；摘要保持 `None`。
    pub edit: Option<EditOps>,
}

/// 跑一次替换式压缩：返回可落盘的结果。
///
/// 「何时压」不在这里 —— 自动路径由 runtime 用 [`needs_compaction`] 判过阈值，
/// 手动路径是「用户点了就压」；本函数只负责「怎么压」。所以这里不检查阈值，
/// 只要求**有东西可压**（历史太长、至少能切出一段旧轮次），否则返回可读错误
/// （手动路径会把它显示给用户）。
pub async fn compact(
    messages: &[Message],
    budget: Budget,
    env: &StrategyEnv<'_>,
    mode: CompactMode,
) -> Result<Compacted, String> {
    if messages.is_empty() {
        return Err("空上下文无需压缩".into());
    }
    let prep = Preparation::new(messages, budget);
    let (plan, strategy) = match mode {
        CompactMode::Summary => (LlmSummarize.run(&prep, env).await?, LlmSummarize::NAME),
        CompactMode::Edit => (LlmEdit.run(&prep, env).await?, LlmEdit::NAME),
    };
    if plan.is_noop() {
        return Err("没有可用的压缩策略".into());
    }
    validate(messages, &plan)?;
    let out = plan.apply(messages);
    validate_result(messages, &out)?;
    let replaced = match mode {
        CompactMode::Summary => plan.keep_from.unwrap_or(messages.len()),
        CompactMode::Edit => plan.edit.as_ref().map_or(0, |ops| {
            ops.removed.len() + ops.cleared.len() + ops.thinking_removed.len()
        }),
    };
    Ok(Compacted {
        replaced,
        messages: out,
        strategy,
        keep_from: plan.keep_from,
        usage: plan.usage,
        edit: plan.edit,
    })
}

/// 压缩决策：上下文是否达到触发线（供 runtime 在 turn 边界检查）。
///
/// 手动压缩不读这个函数 —— 手动就是「现在压，不管阈值」。
pub fn needs_compaction(messages: &[Message], budget: Budget) -> bool {
    if budget.context_window == 0 {
        return false;
    }
    context_tokens(messages) > budget.trigger_tokens()
}

/// 从被摘要的消息中提取文件操作（read → 读取清单，write/edit → 修改清单）。
/// 搜索类工具的路径参数是搜索根而非文件，bash 参数不可靠，都跳过。
fn file_operations(messages: &[Message]) -> (Vec<String>, Vec<String>) {
    use std::collections::BTreeSet;
    let mut read = BTreeSet::new();
    let mut modified = BTreeSet::new();
    for message in messages {
        let Message::Assistant { content, .. } = message else {
            continue;
        };
        for block in content {
            let pipi_protocol::ContentBlock::ToolCall {
                name, arguments, ..
            } = block
            else {
                continue;
            };
            let Some(path) = arguments["path"].as_str() else {
                continue;
            };
            match name.as_str() {
                "read" => {
                    read.insert(path.to_string());
                }
                "write" | "edit" => {
                    modified.insert(path.to_string());
                }
                _ => {}
            }
        }
    }
    (read.into_iter().collect(), modified.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::tool_output::CLEARED_TOOL_RESULT_PREFIX;
    use super::*;
    use crate::context::estimate_tokens;
    use crate::test_support::{assistant_text, tool_result};
    use pipi_protocol::compaction::DEFAULT_THRESHOLD_PERCENT;
    use pipi_protocol::{ContentBlock, StopReason};

    fn tool_call(name: &str, path: &str) -> Message {
        Message::Assistant {
            content: vec![ContentBlock::ToolCall {
                id: "c1".into(),
                name: name.into(),
                arguments: serde_json::json!({ "path": path }),
            }],
            api: String::new(),
            provider: String::new(),
            model: String::new(),
            usage: Default::default(),
            stop_reason: StopReason::ToolUse,
            error_message: None,
            error_kind: None,
            timestamp: 0,
            duration_ms: None,
        }
    }

    #[test]
    fn file_operations_extracts_read_and_modified_paths() {
        let messages = vec![
            Message::user_text("go"),
            tool_call("read", "b.rs"),
            tool_call("read", "a.rs"),
            tool_call("write", "a.rs"),
            tool_call("edit", "c.rs"),
            tool_call("bash", "irrelevant"),
            tool_result("t1", "bash", "done"),
        ];
        let (read, modified) = file_operations(&messages);
        assert_eq!(read, vec!["a.rs".to_string(), "b.rs".to_string()]);
        assert_eq!(modified, vec!["a.rs".to_string(), "c.rs".to_string()]);
    }

    #[test]
    fn budget_derives_threshold_from_window_percent() {
        // 默认 75%：20 万窗口 → 15 万触发
        let budget = Budget::from_window(200_000, DEFAULT_THRESHOLD_PERCENT);
        assert_eq!(budget.trigger_tokens(), 150_000);
        assert_eq!(budget.summary_max, SUMMARY_MAX_TOKENS);
        assert_eq!(budget.keep_budget(), KEEP_RECENT_TOKENS);
        assert_eq!(budget.keep_budget_for(440_000), KEEP_RECENT_TOKENS);
        let target = budget.with_target_percent(Some(20));
        assert_eq!(target.trigger_tokens(), budget.trigger_tokens());
        assert_eq!(
            target.keep_budget_for(440_000),
            88_000 - SUMMARY_MAX_TOKENS as u64
        );
        assert_eq!(
            target.with_target_percent(Some(0)).keep_budget_for(440_000),
            KEEP_RECENT_TOKENS
        );
        // 百分比可调：50% 更早压
        assert_eq!(Budget::from_window(200_000, 50).trigger_tokens(), 100_000);
        // 窗口小：保留预算被触发线压住，不会超过可用空间
        let small = Budget::from_window(30_000, 75);
        assert_eq!(small.summary_max, 1_529);
        assert_eq!(
            small.keep_budget(),
            22_500 - DEFAULT_RESERVE_TOKENS - small.summary_max as u64 * 2
        );
        // 越界百分比退回默认（手改 agent.json 不该让压缩失效）
        assert_eq!(Budget::from_window(200_000, 0).threshold_percent, 75);
        assert_eq!(Budget::from_window(200_000, 200).threshold_percent, 75);
        assert_eq!(normalize_threshold_percent(1), 1);
        assert_eq!(normalize_threshold_percent(100), 100);
        assert_eq!(estimate_tokens(&Message::user_text("abcdefgh")), 2);
    }

    /// 显式压缩目标下，摘要上限跟着「压缩前上下文 × 目标百分比」缩放并封顶 20k；
    /// 没配目标时保持旧的固定预算。
    #[test]
    fn summary_max_scales_with_the_configured_target() {
        let targeted = Budget::from_window(1_000_000, 50).with_target_percent(Some(10));
        assert_eq!(targeted.summary_max_for(500_000), 20_000);
        assert_eq!(targeted.summary_max_for(150_000), 15_000);
        assert_eq!(targeted.summary_max_for(5_000), MIN_SUMMARY_MAX_TOKENS);
        assert_eq!(
            Budget::from_window(1_000_000, 50).summary_max_for(500_000),
            SUMMARY_MAX_TOKENS
        );
    }

    #[test]
    fn needs_compaction_respects_zero_window() {
        assert!(!needs_compaction(
            &[Message::user_text("hi")],
            Budget::from_window(0, 75)
        ));
        assert!(needs_compaction(
            &[Message::user_text("x".repeat(100_000))],
            Budget::from_window(10_000, 75)
        ));
    }

    #[test]
    fn needs_compaction_trusts_real_usage_over_estimate() {
        // 估算只有几十 token，但供应商报告的真实占用已超阈值：必须触发
        let budget = Budget::from_window(10_000, 75);
        let messages = vec![
            Message::User {
                content: "hi".into(),
                timestamp: 1,
            },
            Message::Assistant {
                content: vec![ContentBlock::Text { text: "ok".into() }],
                api: String::new(),
                provider: String::new(),
                model: String::new(),
                usage: pipi_protocol::Usage {
                    total_tokens: 9_000,
                    ..Default::default()
                },
                stop_reason: StopReason::Stop,
                error_message: None,
                error_kind: None,
                timestamp: 10,
                duration_ms: None,
            },
        ];
        assert!(estimate_context_tokens(&messages) < budget.trigger_tokens());
        assert!(needs_compaction(&messages, budget));
    }

    #[test]
    fn validate_rejects_illegal_plans() {
        let messages = vec![
            Message::user_text("hi"),
            assistant_text("ok"),
            tool_result("t1", "bash", "body"),
        ];
        // 下标越界
        assert!(
            validate(
                &messages,
                &Plan {
                    rewrites: vec![(9, tool_result("t1", "bash", "x"))],
                    ..Default::default()
                }
            )
            .is_err()
        );
        // 就地改写不得改角色
        assert!(
            validate(
                &messages,
                &Plan {
                    rewrites: vec![(2, assistant_text("x"))],
                    ..Default::default()
                }
            )
            .is_err()
        );
        // 就地改写与保留混用（下标会错位）
        assert!(
            validate(
                &messages,
                &Plan {
                    rewrites: vec![(2, tool_result("t1", "bash", "x"))],
                    keep_from: Some(1),
                    ..Default::default()
                }
            )
            .is_err()
        );
        // 保留起点落在工具结果上
        assert!(
            validate(
                &messages,
                &Plan {
                    keep_from: Some(2),
                    ..Default::default()
                }
            )
            .is_err()
        );
        // 合法：只保留尾部
        assert!(
            validate(
                &messages,
                &Plan {
                    keep_from: Some(1),
                    ..Default::default()
                }
            )
            .is_ok()
        );
    }

    #[test]
    fn plan_apply_keeps_tail_and_injects_summary() {
        let messages = vec![
            Message::user_text("old"),
            assistant_text("old answer"),
            Message::user_text("new"),
        ];
        let plan = Plan {
            keep_from: Some(2),
            injections: vec![pipi_protocol::session::summary_message("旧摘要")],
            ..Default::default()
        };
        let out = plan.apply(&messages);
        assert_eq!(out.len(), 2);
        assert_eq!(
            pipi_protocol::session::summary_text(&out[0]),
            Some("旧摘要")
        );
        assert_eq!(out[1].role(), "user");
        validate_result(&messages, &out).unwrap();
    }

    #[test]
    fn validate_result_only_rejects_new_damage() {
        // 输入本来就有的破损不算在压缩头上（中段悬挂由发送前兜底）
        let orphan = |id: &str| Message::ToolResult {
            tool_call_id: id.into(),
            tool_name: "bash".into(),
            content: vec![pipi_protocol::ToolResultContent::Text { text: "x".into() }],
            is_error: false,
            details: None,
            timestamp: 0,
        };
        let already_broken = vec![Message::user_text("hi"), orphan("o1")];
        assert!(validate_result(&already_broken, &already_broken.clone()).is_ok());
        // 新增孤儿结果 → 拒绝
        let mut worse = already_broken.clone();
        worse.push(orphan("o2"));
        assert!(validate_result(&already_broken, &worse).is_err());
        // 新增无主调用 → 拒绝
        let mut missing = vec![Message::user_text("hi")];
        missing.push(assistant_call("t9"));
        assert!(validate_result(&[Message::user_text("hi")], &missing).is_err());
        let healthy = vec![
            Message::user_text("hi"),
            Message::Assistant {
                content: vec![ContentBlock::ToolCall {
                    id: "t1".into(),
                    name: "bash".into(),
                    arguments: serde_json::json!({}),
                }],
                api: String::new(),
                provider: String::new(),
                model: String::new(),
                usage: Default::default(),
                stop_reason: StopReason::ToolUse,
                error_message: None,
                error_kind: None,
                timestamp: 0,
                duration_ms: None,
            },
            tool_result("t1", "bash", "ok"),
        ];
        assert!(validate_result(&healthy, &healthy.clone()).is_ok());
        // 保留段切在工具结果上会孤立它 → 拒绝
        let cut = vec![healthy[2].clone()];
        assert!(validate_result(&healthy, &cut).is_err());
    }

    fn assistant_call(id: &str) -> Message {
        Message::Assistant {
            content: vec![ContentBlock::ToolCall {
                id: id.into(),
                name: "bash".into(),
                arguments: serde_json::json!({}),
            }],
            api: String::new(),
            provider: String::new(),
            model: String::new(),
            usage: Default::default(),
            stop_reason: StopReason::ToolUse,
            error_message: None,
            error_kind: None,
            timestamp: 0,
            duration_ms: None,
        }
    }

    #[test]
    fn projection_pipeline_is_noop_without_pressure() {
        let messages = vec![
            Message::user_text("hi"),
            assistant_text("ok"),
            tool_result("t1", "bash", &"x".repeat(20_000)),
        ];
        // 窗口足够大：既不清理也不裁剪（细节保留到真需要时）
        assert_eq!(
            project(
                messages.clone(),
                Budget::from_window(1_000_000, DEFAULT_THRESHOLD_PERCENT)
            ),
            messages
        );
    }

    #[test]
    fn projection_pipeline_clears_tool_outputs_before_hard_pruning() {
        // 多轮历史：每轮一个很大的工具输出，整体超预算
        let mut messages = Vec::new();
        for turn in 0..8 {
            messages.push(Message::user_text(format!("问题 {turn}")));
            messages.push(assistant_text(&"思考".repeat(50)));
            messages.push(tool_result("t1", "bash", &"输出".repeat(8_000)));
        }
        // 阈值从实测估算值反推（CJK 按字节算，别口算）：设在「清掉最旧 2 个
        // 工具输出就落回阈值内」的位置，于是只有清理档生效、硬裁不该触发
        let total = estimate_context_tokens(&messages);
        let per_result = estimate_tokens(&messages[2]);
        let cleared = 8 - TOOL_OUTPUT_KEEP;
        let trigger = total - per_result * cleared as u64 + 100;
        // 触发线直接用窗口表达（百分比 100 = 触发线即窗口），与百分比口径解耦
        let budget = Budget {
            context_window: trigger,
            threshold_percent: 100,
            ..Budget::from_window(trigger, 100)
        };
        assert!(total > budget.trigger_tokens(), "总 {total} 应超阈值");
        let after = project(messages, budget);
        // 结构不变：条数一致、工具结果仍在原位（配对不受影响）
        assert_eq!(after.len(), 24);
        validate_result(&after, &after.clone()).unwrap();
        let tool_outputs: Vec<&Message> =
            after.iter().filter(|m| m.role() == "toolResult").collect();
        assert_eq!(tool_outputs.len(), 8);
        // 前 8-KEEP 个被清理，最近 KEEP 个保留原文
        for message in &tool_outputs[..8 - TOOL_OUTPUT_KEEP] {
            let Message::ToolResult { content, .. } = message else {
                unreachable!()
            };
            let pipi_protocol::ToolResultContent::Text { text } = &content[0] else {
                unreachable!()
            };
            assert!(
                text.starts_with(CLEARED_TOOL_RESULT_PREFIX),
                "旧输出应被清理: {text}"
            );
        }
        let Message::ToolResult { content, .. } = tool_outputs[7] else {
            unreachable!()
        };
        let pipi_protocol::ToolResultContent::Text { text } = &content[0] else {
            unreachable!()
        };
        assert!(
            !text.starts_with(CLEARED_TOOL_RESULT_PREFIX),
            "最近的输出应保留原文"
        );
    }

    #[test]
    fn projection_is_idempotent() {
        let mut messages = Vec::new();
        for turn in 0..8 {
            messages.push(Message::user_text(format!("问题 {turn}")));
            messages.push(tool_result("t1", "bash", &"输出".repeat(8_000)));
        }
        let total = estimate_context_tokens(&messages);
        let per_result = estimate_tokens(&messages[1]);
        let trigger = total - per_result * 4 + 100;
        let budget = Budget {
            context_window: trigger,
            threshold_percent: 100,
            ..Budget::from_window(trigger, 100)
        };
        let once = project(messages, budget);
        let twice = project(once.clone(), budget);
        assert_eq!(once, twice, "投影必须可重复应用（回放时重算不会变形）");
    }
}
