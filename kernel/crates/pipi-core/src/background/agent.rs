use std::sync::Arc;

use crate::tools::agent::{AgentRunResult, AgentRunStatus};
use crate::tools::background::BackgroundAgentSessionSink;
use pipi_protocol::tools::ToolOutput;
use pipi_protocol::{AbortSignal, BackgroundTaskStatus, ToolResultContent};

use super::persist::{PersistedRecord, append_record, record_output};
use super::state::JobCore;
use super::{ChildAgentRunner, ChildRun};

pub(super) struct AgentJobEntry {
    pub(super) core: JobCore,
    pub(super) abort: AbortSignal,
}

impl AgentJobEntry {
    /// 终态：子会话 id 与回复正文补进 info，再统一落 status/error。
    pub(super) fn finish(
        &self,
        status: BackgroundTaskStatus,
        result: Option<&AgentRunResult>,
        error: Option<String>,
    ) {
        self.core.finish_with(status, error, |info| {
            if let Some(result) = result {
                info.child_session_id = Some(result.session_id.clone());
                info.result = Some(result.response.clone());
            }
        });
    }
}

impl Drop for AgentJobEntry {
    fn drop(&mut self) {
        if self.core.is_active() {
            self.abort.abort();
        }
    }
}

fn tool_output_text(output: &ToolOutput) -> String {
    output
        .content
        .iter()
        .filter_map(|content| match content {
            ToolResultContent::Text { text } => Some(text.as_str()),
            ToolResultContent::Image { .. } => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) async fn run_agent_job(
    entry: Arc<AgentJobEntry>,
    child_runner: Arc<dyn ChildAgentRunner>,
    run: ChildRun,
    abort: AbortSignal,
    session_sink: Option<BackgroundAgentSessionSink>,
) {
    let (progress_tx, mut progress_rx) = tokio::sync::mpsc::unbounded_channel::<ToolOutput>();
    // async move 块持有参数所有权：两个分支的 future 类型不同，统一装箱。
    let child: std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<AgentRunResult, String>> + Send>,
    > = match run {
        ChildRun::Named {
            target_agent,
            prompt,
        } => Box::pin(async move {
            child_runner
                .run_child(
                    &target_agent,
                    &prompt,
                    abort,
                    Some(progress_tx),
                    session_sink,
                )
                .await
        }),
        ChildRun::Ephemeral(request) => Box::pin(async move {
            child_runner
                .run_ephemeral_child(request, abort, Some(progress_tx), session_sink)
                .await
        }),
    };
    tokio::pin!(child);
    let outcome = loop {
        tokio::select! {
            result = &mut child => break result,
            update = progress_rx.recv() => match update {
                Some(update) => {
                    record_output(&entry.core, "agent", tool_output_text(&update)).await;
                }
                None => break child.await,
            },
        }
    };
    while let Ok(update) = progress_rx.try_recv() {
        record_output(&entry.core, "agent", tool_output_text(&update)).await;
    }

    let (status, result, error) = match outcome {
        Ok(result) => {
            let status = match result.status {
                AgentRunStatus::Completed => BackgroundTaskStatus::Completed,
                AgentRunStatus::Aborted => BackgroundTaskStatus::Terminated,
                AgentRunStatus::Failed | AgentRunStatus::Pending => BackgroundTaskStatus::Failed,
            };
            (status, Some(result), None)
        }
        Err(error) => (BackgroundTaskStatus::Failed, None, Some(error)),
    };
    entry.finish(status, result.as_ref(), error);
    if let Ok(snapshot) = entry.core.snapshot(0) {
        let _ = append_record(
            &entry.core.metadata_path,
            &PersistedRecord {
                kind: "finished".into(),
                task: Some(snapshot.task),
                output: None,
            },
        )
        .await;
    }
    entry
        .core
        .finished
        .store(true, std::sync::atomic::Ordering::Release);
}
