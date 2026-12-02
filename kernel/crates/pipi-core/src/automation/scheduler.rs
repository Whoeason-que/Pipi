//! 自动化调度器：30 秒 tick，按预设计算 due，最多补跑一次。
//!
//! 与 `background_wake` 同一生命周期模式：宿主在 `Arc::new(RuntimeState)` 之后
//! 调用一次 `start_automation_scheduler`；任务只持 `Weak`，不延长 RuntimeState
//! 的生命周期。`last_checked` 只在内存里：停机会丢掉，重启从「现在」开始，
//! 不补跑停机期间错过的 `daily` / `weekly`。

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use pipi_automation::{AutomationListEntry, next_run_at_ms};
use pipi_protocol::automation::SchedulePreset;
use pipi_protocol::now_millis;
use pipi_prompt::agents;

use super::{AutomationKey, store_for_agent};
use crate::runtime::RuntimeState;

const TICK: Duration = Duration::from_secs(30);

impl RuntimeState {
    /// 启动自动化调度器。宿主拿到 `Arc<RuntimeState>` 后调用一次。
    /// 启动时先回收上次宿主异常退出遗留的 `running` 记录，避免前端一直轮询僵尸运行。
    pub fn start_automation_scheduler(self: &Arc<Self>) {
        if !self.automation_manager().begin_scheduler() {
            return;
        }
        let weak = Arc::downgrade(self);
        self.spawn_background(async move {
            if let Some(runtime) = weak.upgrade() {
                let manager = runtime.automation_manager().clone();
                if let Ok(reconciled) =
                    tokio::task::spawn_blocking(move || reconcile_stale_runs(&manager)).await
                    && reconciled > 0
                {
                    eprintln!("pipi: reconciled {reconciled} stale automation run(s) on startup");
                }
            }
            let mut ticker = tokio::time::interval(TICK);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticker.tick().await;
                let Some(runtime) = weak.upgrade() else {
                    break;
                };
                if runtime.shutting_down() {
                    break;
                }
                tick(&runtime).await;
            }
        });
    }

    /// 扫描所有活跃 Agent 的自动化存储，把不属于当前进程活动运行的 `running`
    /// 记录收尾成 `failed`。供启动与回归测试复用。
    pub fn reconcile_stale_automations(&self) -> usize {
        reconcile_stale_runs(self.automation_manager())
    }
}

fn reconcile_stale_runs(manager: &super::AutomationManager) -> usize {
    let Ok(agents) = agents::list_agents() else {
        return 0;
    };
    let mut total = 0;
    for agent in agents {
        let Ok(store) = store_for_agent(&agent.name) else {
            continue;
        };
        let agent_name = agent.name.as_str();
        match store.reconcile_stale_runs(|automation_id, run_id| {
            manager
                .active(agent_name, automation_id)
                .is_some_and(|active| active.run_id == run_id)
        }) {
            Ok(count) => total += count,
            Err(error) => eprintln!(
                "pipi: failed to reconcile stale automation runs for {agent_name}: {error}"
            ),
        }
    }
    total
}

async fn tick(runtime: &Arc<RuntimeState>) {
    let manager = runtime.automation_manager().clone();
    let due = tokio::task::spawn_blocking(move || collect_due(&manager)).await;
    let due = match due {
        Ok(due) => due,
        Err(error) => {
            eprintln!("pipi: automation scheduler task failed: {error}");
            return;
        }
    };
    for (agent_name, automation_id) in due {
        match runtime.start_automation_run(
            &agent_name,
            &automation_id,
            pipi_protocol::automation::AutomationRunTrigger::Schedule,
            "",
        ) {
            Ok(run) => eprintln!(
                "pipi: automation {}/{} started run {}",
                agent_name, automation_id, run.id
            ),
            // 单飞冲突是正常竞态（手动运行刚好插入），静默跳过。
            Err(error) if error.contains("already running") => {}
            Err(error) => {
                eprintln!("pipi: cannot start automation {agent_name}/{automation_id}: {error}")
            }
        }
    }
}

/// 在阻塞线程里枚举定义与运行记录，避免调度任务在异步 worker 上做文件 I/O。
fn collect_due(manager: &super::AutomationManager) -> Vec<(String, String)> {
    let now = now_millis();
    let mut seen = HashSet::new();
    let mut due = Vec::new();
    let agents = match agents::list_agents() {
        Ok(agents) => agents,
        Err(error) => {
            eprintln!("pipi: automation scheduler cannot list Agents: {error}");
            return Vec::new();
        }
    };
    for agent in agents {
        let store = match store_for_agent(&agent.name) {
            Ok(store) => store,
            Err(_) => continue,
        };
        let entries = match store.list() {
            Ok(entries) => entries,
            Err(error) => {
                eprintln!(
                    "pipi: automation scheduler cannot read {}: {error}",
                    agent.name
                );
                continue;
            }
        };
        for entry in entries {
            let AutomationListEntry::Valid(summary) = entry else {
                continue;
            };
            let definition = &summary.definition;
            if !definition.enabled || !definition.trigger.is_scheduled() {
                continue;
            }
            let key = AutomationKey::new(&agent.name, &definition.id);
            seen.insert(key.clone());
            let last_checked = manager.last_checked(&key).unwrap_or(now);
            let last_run = store.latest_run(&definition.id).ok().flatten();
            let anchor = match definition.trigger.preset {
                Some(SchedulePreset::Interval) => last_run
                    .as_ref()
                    .map(|run| run.started_at_ms)
                    .unwrap_or(last_checked),
                // daily / weekly 用上次检查时间做锚，才能发现「这期间跨过了时刻」；
                // 用上次运行时间会在运行耗时跨越时刻时漏掉下一天。
                _ => last_checked,
            };
            let next = next_run_at_ms(&definition.trigger, anchor).ok().flatten();
            let is_due = next.is_some_and(|next| next <= now);
            manager.set_last_checked(key, now);
            if is_due && !manager.is_running(&agent.name, &definition.id) {
                due.push((agent.name.clone(), definition.id.clone()));
            }
        }
    }
    manager.retain_checked(&seen);
    due
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipi_protocol::automation::{
        AUTOMATION_VERSION, AutomationDefinition, AutomationStep, AutomationTrigger, NotifyOn,
        StepKind,
    };
    use pipi_test_support::{HOME_LOCK, remove_env_var, set_env_var, temp_dir};

    #[test]
    fn daily_is_due_once_after_the_anchor_crosses_the_wall_time() {
        let _guard = HOME_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let previous = ["HOME", "PIPI_HOME", "AV_HOME"].map(|key| (key, std::env::var_os(key)));
        let home = temp_dir("pipi-automation-scheduler");
        set_env_var("HOME", &home);
        set_env_var("PIPI_HOME", home.join("pipi"));
        set_env_var("AV_HOME", home.join("av"));
        let workspace = home.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        agents::create_agent(
            "scheduler-test",
            "调度回归",
            workspace.to_str(),
            None,
            None,
            None,
        )
        .unwrap();

        let store = store_for_agent("scheduler-test").unwrap();
        store
            .save(
                &AutomationDefinition {
                    version: AUTOMATION_VERSION,
                    id: "daily".into(),
                    name: "每日".into(),
                    enabled: true,
                    trigger: AutomationTrigger::daily("00:00"),
                    steps: vec![AutomationStep {
                        id: "noop".into(),
                        kind: StepKind::Shell,
                        name: "noop".into(),
                        prompt: None,
                        command: Some("true".into()),
                        timeout_seconds: 30,
                        continue_on_error: false,
                        max_subagents: None,
                    }],
                    notify_on: NotifyOn::Never,
                },
                None,
            )
            .unwrap();

        let manager = super::super::AutomationManager::default();
        let key = AutomationKey::new("scheduler-test", "daily");
        manager.set_last_checked(key, now_millis().saturating_sub(48 * 60 * 60 * 1000));
        let due = collect_due(&manager);
        assert!(
            due.iter()
                .any(|(agent, id)| agent == "scheduler-test" && id == "daily"),
            "48h-old anchor must be due: {due:?}"
        );

        // 检查后 last_checked 推进到 now，下一次触发在未来的墙上时刻。
        let due_again = collect_due(&manager);
        assert!(due_again.is_empty(), "must not fire twice: {due_again:?}");

        let _ = std::fs::remove_dir_all(&home);
        for (key, value) in previous {
            match value {
                Some(value) => set_env_var(key, value),
                None => remove_env_var(key),
            }
        }
    }
}
