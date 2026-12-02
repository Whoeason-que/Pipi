//! 正常退出：关闭运行入口，中止并等待会话收尾，最后重试尚未提交的缓冲。
use super::*;
use std::time::Duration;

impl RuntimeState {
    pub(super) fn ensure_not_shutting_down(&self) -> Result<(), String> {
        if self.shutting_down.load(Ordering::Acquire) {
            Err("Application is shutting down; quit again to retry saving".into())
        } else {
            Ok(())
        }
    }

    /// 调度器与宿主后台任务读取的退出标志。
    pub(crate) fn shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::Acquire)
    }

    /// 失败后保留宿主与账本；再次调用会重试，绝不取消正在收尾的任务。
    pub async fn shutdown(&self) -> Result<(), String> {
        {
            // 与 send_prompt / compact_now 共用锁，禁止检查后又启动新一轮。
            let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
            self.shutting_down.store(true, Ordering::Release);
            for session in sessions.values() {
                session.queue.wake.notify_one();
                session.engine.stop()?;
            }
        }
        // 自动化可能正在 Shell 步骤里：先 abort，再等执行器把终态记录落盘。
        // 这一步在 sessions 锁之外做（stop_automation 会再次拿会话锁）。
        self.abort_automations();
        tokio::time::timeout(Duration::from_secs(15), async {
            self.background.shutdown().await?;
            // 用户终端也是长驻子进程：整组 HUP/TERM，再在宽限期后 KILL。
            self.terminals.shutdown().await;
            // MCP 服务器是长驻子进程：先关 stdin 再整组收尾，别把 npx 的孙进程留下。
            self.mcp.shutdown_all().await;
            if !self.wait_automations_idle(Duration::from_secs(5)).await {
                eprintln!("pipi: automation runs did not finish before shutdown timeout");
            }
            loop {
                let running = self
                    .sessions
                    .lock()
                    .map_err(|e| e.to_string())?
                    .values()
                    .try_fold(false, |running, session| {
                        Ok::<_, String>(running || session.engine.snapshot()?.running)
                    })?;
                if !running {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let sessions = self.sessions.clone();
            tokio::task::spawn_blocking(move || {
                let sessions = sessions.lock().map_err(|e| e.to_string())?;
                for (key, session) in sessions.iter() {
                    session.engine.commit_idle().map_err(|error| {
                        format!(
                            "Cannot save session {}/{}: {error}",
                            key.agent_name, key.session_id
                        )
                    })?;
                }
                Ok::<_, String>(())
            })
            .await
            .map_err(|error| format!("Cannot finish saving sessions: {error}"))?
        })
        .await
        .map_err(|_| "Stopping and saving sessions timed out; quit again to retry".to_string())?
    }
}
