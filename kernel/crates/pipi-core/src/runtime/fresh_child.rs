//! 新起会话的子运行管线：`run_agent`（按定义装配）与 inline 一次性运行
//! 只在「如何造出 `AgentSession`、用哪个模型与提示词」上不同；从
//! `reserve_run` 起的准备、失败落盘、进度转发与超时收尾是同一份代码，
//! 统一收在这里。挂在已有会话上的子运行走 [`super::child`] 的另一条路。

use super::child::forward_progress;
use super::*;

/// 子运行的装配口径：按 Agent 定义（configured）还是一次性 inline
/// （调用者本轮的模型 + 完整角色说明）。
pub(super) enum FreshChild<'a> {
    Configured,
    OneOff {
        model: &'a Model,
        instructions: &'a str,
    },
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn run_fresh_child(
    definition: &AgentDefinition,
    engine: AgentSession,
    prompt: &str,
    kind: FreshChild<'_>,
    timeout: std::time::Duration,
    progress: Option<ChildProgressTx>,
    session_sink: Option<BackgroundAgentSessionSink>,
    mcp: Option<&crate::mcp::McpManager>,
) -> Result<AgentRunResult, String> {
    let reservation = engine.reserve_run(AbortPolicy::Preserve)?;
    let session_id = reservation.session_id()?;
    let run_id = reservation.run_id();
    if let Some(sink) = session_sink {
        sink(definition.name.clone(), session_id.clone(), run_id);
    }
    let prepared_inputs = (|| {
        // 子运行同样一轮只准备一次：契约解析失败（含素材与 store 技能）与
        // 工具上下文、提示词组装共用同一份结果、同一套 fail-closed 口径。
        let prepared = agents::prepare_agent(definition)?;
        let (tool_context, resolved_env) = agents::build_tool_context(
            definition,
            &prepared,
            Some(session_id.clone()),
            engine.abort_signal(),
        )?;
        append_declared_env(&engine, &resolved_env)?;
        let model_override = match &kind {
            FreshChild::Configured => None,
            FreshChild::OneOff { model, .. } => Some(*model),
        };
        let resolved = resolve_model(definition, model_override, Some(&resolved_env.vars))?;
        Ok::<_, String>((prepared, tool_context, resolved_env, resolved))
    })();
    let (prepared, tool_context, resolved_env, resolved) = match prepared_inputs {
        Ok(inputs) => inputs,
        Err(error) => {
            let name = configured_model_label(definition);
            let result = reservation.fail_start(prompt, &name, error)?;
            return Ok(result_from_messages(
                &definition.name,
                &result.session_id,
                &result.messages,
            ));
        }
    };
    let mut registry = pipi_tools::builtin_registry(&tool_context);
    if let Some(mcp) = mcp
        && definition.mcp_servers.iter().any(|server| server.enabled)
    {
        mcp.ensure_ready(definition, &resolved_env.vars, &engine.abort_signal())
            .await;
        for spec in mcp.tools_for(&definition.name) {
            registry.push(Arc::new(crate::mcp::McpTool::new(
                mcp.clone(),
                definition.name.clone(),
                spec,
            )));
        }
    }
    let tools = Arc::new(registry);
    let system_prompt = match match kind {
        FreshChild::Configured => {
            agents::build_system_prompt_with_tools(definition, &prepared, &tools.wire_tools())
        }
        FreshChild::OneOff { instructions, .. } => Ok(agents::build_subagent_system_prompt(
            definition,
            &tools.wire_tools(),
            instructions,
        )),
    } {
        Ok(prompt_text) => prompt_text,
        Err(error) => {
            let name = configured_model_label(definition);
            let result = reservation.fail_start(prompt, &name, error)?;
            return Ok(result_from_messages(
                &definition.name,
                &result.session_id,
                &result.messages,
            ));
        }
    };
    let ResolvedModel {
        model,
        api_key,
        auto_protocol,
    } = resolved;
    let progress_sink: EventEmitter = {
        let turns = Arc::new(AtomicUsize::new(0));
        Arc::new(move |event| {
            let RuntimeEvent::AgentEvent(envelope) = event else {
                return;
            };
            forward_progress(progress.as_ref(), &turns, &envelope.event);
        })
    };
    let request = RunRequest {
        prompt: prompt.into(),
        user_content: None,
        system_prompt,
        model: model.clone(),
        provider: provider_for(),
        tools,
        tool_context,
        tool_gate: None,
        options: run_stream_options(api_key, &model, &session_id, auto_protocol),
        retry: load_settings().retry.policy(),
        tool_execution: ToolExecutionMode::Parallel,
        budget: (model.context_window > 0).then(|| {
            Budget::from_window(model.context_window, definition.compact_threshold_percent())
        }),
        compaction: None,
        timeout: Some(RunTimeout {
            duration: timeout,
            message: format!(
                "Subtask run timed out ({} seconds), terminated",
                timeout.as_secs()
            ),
        }),
    };
    let outcome = reservation
        .prepare(
            request,
            make_session_hooks(progress_sink, definition.name.clone(), None),
        )?
        .run()
        .await?;
    Ok(result_from_messages(
        &definition.name,
        &outcome.session_id,
        &outcome.messages,
    ))
}

/// 子运行在模型解析前失败时写进会话的模型显示名：provider 显示名 →
/// 模型 id → `unconfigured`。
fn configured_model_label(definition: &AgentDefinition) -> String {
    definition
        .provider
        .as_ref()
        .map(|m| m.display_name().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| (!definition.model.is_empty()).then(|| definition.model.clone()))
        .unwrap_or_else(|| "unconfigured".into())
}
