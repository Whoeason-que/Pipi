//! 自动化任务的宿主侧：管理器、命令视图、执行器与调度器。
//!
//! 纯 crate `pipi-automation` 负责定义校验、计划计算、模板与文件存储；这里只做
//! **宿主装配**：把一次运行接到现有会话/沙箱/事件/通知上，并保存自动化级的
//! 单飞状态。
//!
//! ```text
//! automation_run  ──► start_automation_run ──► runner::execute_run
//!                                            ├─ Agent 步骤：create_session + run_agent_in_session
//!                                            └─ Shell 步骤：pipi_sandbox::tokio_agent_command
//! 调度器（30s tick）──► 同一入口（trigger = Schedule）
//! ```
//!
//! 运行记录先写 `running` 再执行；每步结束更新，终态按 `notifyOn` 发通知。
//! 同一 Agent 的同一个自动化同时只允许一个 run（single-flight），不同自动化
//! 互不影响。

mod runner;
mod scheduler;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use pipi_automation::{AutomationListEntry, AutomationStore, next_run_at_ms};
use pipi_protocol::automation::{AutomationDefinition, AutomationRun};
use pipi_protocol::{AbortSignal, now_millis};
use pipi_venv::agents;
use serde::Serialize;

use crate::runtime::RuntimeState;

/// 一个自动化的运行时键：Agent 名 + 自动化 id。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct AutomationKey {
    pub(crate) agent_name: String,
    pub(crate) automation_id: String,
}

impl AutomationKey {
    pub(crate) fn new(agent_name: &str, automation_id: &str) -> Self {
        Self {
            agent_name: agent_name.to_string(),
            automation_id: automation_id.to_string(),
        }
    }
}

/// 正在运行的一次自动化。`session_id` 在第一个 Agent 步骤创建会话后写入，
/// 供停止命令中止对应会话；压缩分叉后更新为新 id。
pub(crate) struct ActiveAutomation {
    pub(crate) run_id: String,
    pub(crate) abort: AbortSignal,
    pub(crate) session_id: Arc<Mutex<Option<String>>>,
}

impl Clone for ActiveAutomation {
    fn clone(&self) -> Self {
        Self {
            run_id: self.run_id.clone(),
            abort: self.abort.clone(),
            session_id: self.session_id.clone(),
        }
    }
}

/// 自动化运行态与调度器状态。跟着 [`RuntimeState`] 走，桌面与 Web 共用。
#[derive(Clone, Default)]
pub(crate) struct AutomationManager {
    active: Arc<Mutex<HashMap<AutomationKey, ActiveAutomation>>>,
    /// 调度器看到的上次检查时间（Unix 毫秒），只存在内存：重启后从「现在」开始，
    /// 不补跑停机期间错过的 `daily` / `weekly`。
    last_checked: Arc<Mutex<HashMap<AutomationKey, u64>>>,
    scheduler_started: Arc<AtomicBool>,
}

impl AutomationManager {
    fn active_lock(
        &self,
    ) -> Result<MutexGuard<'_, HashMap<AutomationKey, ActiveAutomation>>, String> {
        self.active
            .lock()
            .map_err(|error| format!("Automation state is poisoned: {error}"))
    }

    fn checked_lock(&self) -> Result<MutexGuard<'_, HashMap<AutomationKey, u64>>, String> {
        self.last_checked
            .lock()
            .map_err(|error| format!("Automation schedule state is poisoned: {error}"))
    }

    pub(crate) fn is_running(&self, agent_name: &str, automation_id: &str) -> bool {
        self.active_lock()
            .map(|active| active.contains_key(&AutomationKey::new(agent_name, automation_id)))
            .unwrap_or(true)
    }

    pub(crate) fn active(&self, agent_name: &str, automation_id: &str) -> Option<ActiveAutomation> {
        self.active_lock()
            .ok()?
            .get(&AutomationKey::new(agent_name, automation_id))
            .cloned()
    }

    pub(crate) fn active_values(&self) -> Vec<(AutomationKey, ActiveAutomation)> {
        self.active_lock()
            .map(|active| {
                active
                    .iter()
                    .map(|(key, value)| (key.clone(), value.clone()))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(crate) fn reserve(
        &self,
        key: AutomationKey,
        run_id: &str,
        abort: AbortSignal,
        session_id: Arc<Mutex<Option<String>>>,
    ) -> Result<(), String> {
        let mut active = self.active_lock()?;
        if let Some(existing) = active.get(&key) {
            return Err(format!(
                "Automation is already running (run {})",
                existing.run_id
            ));
        }
        active.insert(
            key,
            ActiveAutomation {
                run_id: run_id.to_string(),
                abort,
                session_id,
            },
        );
        Ok(())
    }

    pub(crate) fn finish(&self, key: &AutomationKey, run_id: &str) {
        if let Ok(mut active) = self.active_lock()
            && active
                .get(key)
                .is_some_and(|existing| existing.run_id == run_id)
        {
            active.remove(key);
        }
    }

    pub(crate) fn last_checked(&self, key: &AutomationKey) -> Option<u64> {
        self.checked_lock().ok()?.get(key).copied()
    }

    pub(crate) fn set_last_checked(&self, key: AutomationKey, value: u64) {
        if let Ok(mut checked) = self.checked_lock() {
            checked.insert(key, value);
        }
    }

    pub(crate) fn retain_checked(&self, keep: &std::collections::HashSet<AutomationKey>) {
        if let Ok(mut checked) = self.checked_lock() {
            checked.retain(|key, _| keep.contains(key));
        }
    }

    pub(crate) fn begin_scheduler(&self) -> bool {
        !self.scheduler_started.swap(true, Ordering::AcqRel)
    }
}

/// 一条自动化的界面视图。无效定义也返回，前端可以显示错误而不是让整个列表消失。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationView {
    pub agent_name: String,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition: Option<AutomationDefinition>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run: Option<AutomationRun>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_run_at_ms: Option<u64>,
}

/// 读取定义的命令结果（定义 + revision）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationReadView {
    pub definition: AutomationDefinition,
    pub revision: String,
}

/// 保存 / 启停命令结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRevisionView {
    pub revision: String,
}

/// Agent 的自动化存储根（`<agent-dir>/automations`）。先校验 Agent 存在。
pub(crate) fn store_for_agent(agent_name: &str) -> Result<AutomationStore, String> {
    agents::load_agent(agent_name)?;
    let dir = agents::agent_dir(agent_name)
        .ok_or_else(|| format!("Cannot resolve the directory for Agent \"{agent_name}\""))?;
    Ok(AutomationStore::new(dir.join("automations")))
}

impl RuntimeState {
    pub(crate) fn automation_manager(&self) -> &AutomationManager {
        &self.automation
    }

    /// 列出自动化。`agent_name = None` 时汇总所有活跃 Agent，供前端一次拉取。
    pub fn automation_views(
        &self,
        agent_name: Option<&str>,
    ) -> Result<Vec<AutomationView>, String> {
        let agent_names: Vec<String> = match agent_name {
            Some(name) => {
                agents::load_agent(name)?;
                vec![name.to_string()]
            }
            None => agents::list_agents()?
                .into_iter()
                .map(|agent| agent.name)
                .collect(),
        };

        let mut views = Vec::new();
        for name in agent_names {
            let store = store_for_agent(&name)?;
            for entry in store.list()? {
                match entry {
                    AutomationListEntry::Valid(summary) => {
                        // 列表只带运行摘要：步骤输出可能有数百 KiB，轮询不需要。
                        let last_run = store.latest_run(&summary.definition.id)?.map(|mut run| {
                            run.steps.clear();
                            run.error = None;
                            run
                        });
                        let next_run = next_run_for(&summary.definition, last_run.as_ref());
                        views.push(AutomationView {
                            agent_name: name.clone(),
                            id: summary.definition.id.clone(),
                            running: self.automation.is_running(&name, &summary.definition.id),
                            definition: Some(summary.definition),
                            revision: Some(summary.revision),
                            error: None,
                            last_run,
                            next_run_at_ms: next_run,
                        });
                    }
                    AutomationListEntry::Invalid { id, error } => views.push(AutomationView {
                        agent_name: name.clone(),
                        id,
                        definition: None,
                        revision: None,
                        error: Some(error),
                        running: false,
                        last_run: None,
                        next_run_at_ms: None,
                    }),
                }
            }
        }
        views.sort_by(|left, right| {
            left.agent_name
                .cmp(&right.agent_name)
                .then_with(|| left.id.cmp(&right.id))
        });
        Ok(views)
    }

    /// 中止某次自动化运行；`run_id` 非空时只停止匹配的那一次。
    /// 没有匹配的运行是幂等 no-op（停止按钮可能来得比终态晚）。
    pub fn stop_automation(
        &self,
        agent_name: &str,
        automation_id: &str,
        run_id: Option<&str>,
    ) -> Result<(), String> {
        let Some(active) = self.automation.active(agent_name, automation_id) else {
            return Ok(());
        };
        if run_id.is_some_and(|expected| expected != active.run_id) {
            return Ok(());
        }
        active.abort.abort();
        let session_id: Option<String> = active
            .session_id
            .lock()
            .map_err(|error| format!("Automation session state is poisoned: {error}"))?
            .as_ref()
            .cloned();
        if let Some(session_id) = session_id {
            // 自动化会话可能刚好自然结束；停止是尽力而为。
            let _ = self.stop_run(agent_name, &session_id);
        }
        Ok(())
    }

    /// 中止某个 Agent 的全部自动化（归档 / 删除 Agent 之前调用）。
    pub(crate) fn abort_automations_for_agent(&self, agent_name: &str) {
        for (key, active) in self.automation.active_values() {
            if key.agent_name != agent_name {
                continue;
            }
            active.abort.abort();
            let session_id = active
                .session_id
                .lock()
                .ok()
                .and_then(|session| session.as_ref().cloned());
            if let Some(session_id) = session_id {
                let _ = self.stop_run(&key.agent_name, &session_id);
            }
        }
    }

    /// 宿主退出：中止全部自动化，并尽量停止它们的 Agent 会话。
    pub(crate) fn abort_automations(&self) {
        for (key, active) in self.automation.active_values() {
            active.abort.abort();
            let session_id = active
                .session_id
                .lock()
                .ok()
                .and_then(|session| session.as_ref().cloned());
            if let Some(session_id) = session_id {
                let _ = self.stop_run(&key.agent_name, &session_id);
            }
        }
    }

    /// 等自动化运行收尾（终态记录落盘）。超时返回 false，不阻塞退出流程。
    pub(crate) async fn wait_automations_idle(&self, timeout: std::time::Duration) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if self.automation.active_values().is_empty() {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }
}

/// 下一次触发时间（界面展示）。手动或停用为 `None`。
fn next_run_for(
    definition: &AutomationDefinition,
    last_run: Option<&AutomationRun>,
) -> Option<u64> {
    if !definition.enabled || !definition.trigger.is_scheduled() {
        return None;
    }
    let anchor = last_run
        .map(|run| run.started_at_ms)
        .unwrap_or_else(now_millis);
    next_run_at_ms(&definition.trigger, anchor).ok().flatten()
}
