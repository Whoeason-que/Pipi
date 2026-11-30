//! 会话初始化、查询和控制的宿主入口。
use super::*;

/// 一次性取回完整的会话状态（info、消息列表与用量统计）。
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub info: SessionInfo,
    pub messages: Vec<Message>,
    pub stats: pipi_agent::stats::SessionStats,
    pub queue: crate::events::PromptQueueSnapshot,
    pub questions: Vec<pipi_protocol::interaction::QuestionRecord>,
    pub questions_revision: u64,
    pub approvals: Vec<crate::approvals::ApprovalRequest>,
}

/// 列出指定 Agent 的会话摘要。
pub fn list_sessions(agent_name: &str) -> Result<Vec<SessionSummary>, String> {
    let def = agents::load_agent(agent_name)?;
    Ok(session_repo(&def)?.list())
}

/// 列出某父会话名下的一次性子运行摘要（Subagent 面板的数据源）。
pub fn list_subagent_sessions(
    agent_name: &str,
    parent_session_id: &str,
) -> Result<Vec<SessionSummary>, String> {
    validate_session_id(parent_session_id)?;
    let def = agents::load_agent(agent_name)?;
    Ok(session_repo(&def)?.list_subagent_sessions(parent_session_id))
}

impl RuntimeState {
    /// 从会话载体读回并载入一条会话（账本重建）。不插入 map —— 调用方
    /// 在全部前置步骤成功后再插入。
    pub(super) fn load_session_object(
        def: &AgentDefinition,
        repo: Arc<dyn SessionRepo>,
        session_id: &str,
    ) -> Result<HostSession, String> {
        let (log, entries) = repo.open_with_entries(session_id)?;
        // 首条 SubagentRun 标记 = 一次性子运行的会话；发轮入口据此拒绝续跑。
        let is_subagent_child = matches!(
            entries.first().map(|entry| &entry.kind),
            Some(pipi_protocol::session::EntryKind::SubagentRun { .. })
        );
        let questions = pipi_protocol::interaction::restore_questions(&entries)?;
        let engine = AgentSession::restore(
            SessionStorage {
                log,
                repo: Some(repo),
            },
            entries,
            def.provider.clone(),
            AbortSignal::new(),
        )?;
        Ok(HostSession::new(
            def.clone(),
            engine,
            false,
            is_subagent_child,
            super::questions::recovered_queue(&questions),
            questions,
        ))
    }
    /// 确保会话已在槽中：未打开时从载体载入并插入；载入失败时 map 保持不变。
    pub(super) fn ensure_session_loaded(
        &self,
        sessions: &mut HashMap<SessionKey, HostSession>,
        agent_name: &str,
        session_id: &str,
    ) -> Result<(), String> {
        let key = SessionKey::new(agent_name, session_id);
        if sessions.contains_key(&key) {
            return Ok(());
        }
        let def = agents::load_agent(agent_name)?;
        let repo = session_repo(&def)?;
        if !repo.exists(session_id)? {
            return Err("Session does not exist".into());
        }
        let session = Self::load_session_object(&def, repo, session_id)?;
        sessions.insert(key, session);
        Ok(())
    }
    pub(super) fn create_session_object(
        def: &AgentDefinition,
        repo: Arc<dyn SessionRepo>,
        model: Option<&Model>,
    ) -> Result<(HostSession, String), String> {
        let log = repo.create()?;
        let id = log.session_id().to_string();
        let engine = AgentSession::create(
            SessionStorage {
                log,
                repo: Some(repo),
            },
            def.provider.clone(),
            model.cloned(),
            AbortSignal::new(),
        )?;
        Ok((
            HostSession::new(
                def.clone(),
                engine,
                false,
                false,
                Default::default(),
                Vec::new(),
            ),
            id,
        ))
    }
    fn create_test_session_object(def: &AgentDefinition) -> (HostSession, String) {
        let log = Box::new(MemoryLog::new());
        let id = log.session_id().to_string();
        let engine = AgentSession::create(
            SessionStorage { log, repo: None },
            def.provider.clone(),
            None,
            AbortSignal::new(),
        )
        .expect("空的临时账本初始化不执行落盘");
        (
            HostSession::new(
                def.clone(),
                engine,
                true,
                false,
                Default::default(),
                Vec::new(),
            ),
            id,
        )
    }

    /// 返回该 Agent 在应用运行期唯一的临时测试会话；没有则在内存中创建。
    pub fn ensure_test_session(&self, agent_name: &str) -> Result<SessionInfo, String> {
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        if let Some(session) = sessions.iter().find_map(|(key, session)| {
            (key.agent_name == agent_name && session.temporary).then_some(session)
        }) {
            return self.session_info_of(session);
        }

        // 定义读取也放在 sessions 锁内，与 save_agent_definition 的「写文件 +
        // 丢弃旧测试」串行，避免并发保存时用保存前的快照新建测试会话。
        let definition = agents::load_agent(agent_name)?;
        let (session, session_id) = Self::create_test_session_object(&definition);
        let info = self.session_info_of(&session)?;
        sessions.insert(SessionKey::new(agent_name, &session_id), session);
        Ok(info)
    }

    /// 丢弃该 Agent 的空闲临时上下文并用最新保存的 Agent 定义新建一条。
    pub fn reset_test_session(&self, agent_name: &str) -> Result<SessionInfo, String> {
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        if sessions.iter().any(|(key, session)| {
            key.agent_name == agent_name && session.temporary && self.session_occupied(session)
        }) {
            return Err(
                "Temporary test is still running or has uncompleted managed background tasks; please stop or terminate them before resetting or saving settings".into(),
            );
        }
        self.discard_temporary_sessions(&mut sessions, agent_name);
        let definition = agents::load_agent(agent_name)?;
        let (session, session_id) = Self::create_test_session_object(&definition);
        let info = self.session_info_of(&session)?;
        sessions.insert(SessionKey::new(agent_name, &session_id), session);
        Ok(info)
    }

    /// 打开（续写）一个已有会话。已经打开时是幂等的空操作 —— 同一个 Agent 的
    /// 多条会话可以同时打开，打开其中一条不影响别的。
    /// 一步返回会话快照（包含 info、消息历史与统计信息）。
    pub fn open_session(
        &self,
        agent_name: &str,
        session_id: &str,
    ) -> Result<SessionSnapshot, String> {
        validate_session_id(session_id)?;
        let def = agents::load_agent(agent_name)?;
        // 预热 MCP：打开会话时就把服务器拉起来，第一轮提示词之前通常已经连好。
        self.prefetch_mcp(&def);
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        let key = SessionKey::new(agent_name, session_id);
        self.ensure_session_loaded(&mut sessions, agent_name, session_id)?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "Session does not exist".to_string())?;
        let info = self.session_info_of(session)?;
        let messages = session.engine.message_history()?;
        let stats = session.engine.stats()?;
        let approvals = self.approvals.pending(&crate::approvals::ApprovalOwner {
            agent_name: agent_name.into(),
            session_id: session_id.into(),
            run_id: info.run_id,
        })?;
        Ok(SessionSnapshot {
            info,
            messages,
            stats,
            queue: session.queue.snapshot.clone(),
            questions: session.questions.clone(),
            questions_revision: session.questions_revision,
            approvals,
        })
    }

    /// 先建立可查询的身份，再由 send_prompt 启动运行；创建本身不调用模型。
    pub fn create_session(&self, agent_name: &str) -> Result<SessionInfo, String> {
        let def = agents::load_agent(agent_name)?;
        self.prefetch_mcp(&def);
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        let (session, id) = Self::create_session_object(&def, session_repo(&def)?, None)?;
        let info = self.session_info_of(&session)?;
        sessions.insert(SessionKey::new(agent_name, &id), session);
        Ok(info)
    }

    /// 分叉一个会话（可指定截断至某个 entry_id，留空则分叉到当前 tip）。
    pub fn fork_session(
        &self,
        agent_name: &str,
        session_id: &str,
        up_to_entry_id: Option<&str>,
    ) -> Result<SessionInfo, String> {
        validate_session_id(session_id)?;
        let def = agents::load_agent(agent_name)?;
        let repo = session_repo(&def)?;
        if !repo.exists(session_id)? {
            return Err("Source session does not exist".into());
        }

        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        // 源会话正在跑时不允许分叉（分叉会复制一份半途的历史）
        if sessions
            .get(&SessionKey::new(agent_name, session_id))
            .is_some_and(|session| self.session_occupied(session))
        {
            return Err(format!(
                "Session \"{session_id}\" is running or has background tasks; please stop or terminate them before forking"
            ));
        }
        // 分叉从已提交的 tip 复制：源会话槽里可能还留着缓冲的记账条目
        // （如只调思考档位、未随轮提交的 model_change），先落盘再 fork ——
        // 否则 repo.fork 以「有未提交条目」拒绝，分叉也拿不到最新档位。
        if let Some(source) = sessions.get(&SessionKey::new(agent_name, session_id)) {
            source.engine.commit_idle()?;
        }

        // A fork must not duplicate a live question or an undelivered answer.
        // Read the durable source too: the source session may not be open.
        let source_questions =
            if let Some(source) = sessions.get(&SessionKey::new(agent_name, session_id)) {
                source.questions.clone()
            } else {
                pipi_protocol::interaction::restore_questions(&repo.entries(session_id)?)?
            };
        if source_questions.iter().any(|q| {
            matches!(
                q.status,
                pipi_protocol::interaction::QuestionState::Pending
                    | pipi_protocol::interaction::QuestionState::Answered { .. }
            )
        }) {
            return Err(
                "Answer pending questions and deliver their answers before forking this session"
                    .into(),
            );
        }

        let writer = repo.fork(session_id, up_to_entry_id)?;
        let new_session_id = writer.session_id().to_string();
        // 手动分叉同样带上 notebook：分出来的是同一次工作的延续。
        if let Err(error) = agents::carry_notebook(agent_name, session_id, &new_session_id) {
            eprintln!("pipi: failed to carry the notebook to the forked session: {error}");
        }

        let entries = repo.entries(&new_session_id)?;
        let questions = pipi_protocol::interaction::restore_questions(&entries)?;
        let engine = AgentSession::restore(
            SessionStorage {
                log: writer,
                repo: Some(repo),
            },
            entries,
            def.provider.clone(),
            AbortSignal::new(),
        )?;
        let session = HostSession::new(def, engine, false, false, Default::default(), questions);
        let info = self.session_info_of(&session)?;
        sessions.insert(SessionKey::new(agent_name, &new_session_id), session);
        Ok(info)
    }

    /// 某条会话（Agent + 会话 id）的信息；没有打开返回 None。
    pub fn session_info(
        &self,
        agent_name: &str,
        session_id: &str,
    ) -> Result<Option<SessionInfo>, String> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|error| format!("Cannot read session slot: {error}"))?;
        match sessions.get(&SessionKey::new(agent_name, session_id)) {
            Some(session) => Ok(Some(self.session_info_of(session)?)),
            None => Ok(None),
        }
    }

    /// 所有打开中的会话。前端据此知道「哪些 Agent 正在跑」——多 Agent 并发下
    /// 运行态是集合而不是单值。
    pub fn session_infos(&self) -> Result<Vec<SessionInfo>, String> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|error| format!("Cannot read session slot: {error}"))?;
        let mut infos = Vec::with_capacity(sessions.len());
        for session in sessions.values() {
            infos.push(self.session_info_of(session)?);
        }
        Ok(infos)
    }

    pub(super) fn session_info_of(&self, session: &HostSession) -> Result<SessionInfo, String> {
        let snapshot = session.engine.snapshot()?;
        let owner = BackgroundTaskOwner::new(
            session.agent.name.clone(),
            snapshot.session_id.clone(),
            snapshot.run_id,
        );
        let key = SessionKey::new(&session.agent.name, &snapshot.session_id);
        let (permission_mode, permission_revision) = self.permission_modes.snapshot(&key)?;
        Ok(SessionInfo {
            agent_name: session.agent.name.clone(),
            session_id: snapshot.session_id,
            temporary: snapshot.temporary,
            running: snapshot.running,
            background_tasks: self.background.active_count(&owner),
            run_id: snapshot.run_id,
            permission_mode,
            permission_revision,
            active_permission_mode: if snapshot.running {
                session.active_permission_mode
            } else {
                None
            },
            is_custom_model: snapshot.selected_model.is_some(),
            model: snapshot
                .selected_model
                .or_else(|| session.agent.provider.clone()),
            resume_available: snapshot.resume_available,
        })
    }
    fn session_has_active_background_tasks(&self, session: &HostSession) -> bool {
        let Ok(snapshot) = session.engine.snapshot() else {
            return true;
        };
        let owner = BackgroundTaskOwner::new(
            session.agent.name.clone(),
            snapshot.session_id,
            snapshot.run_id,
        );
        self.background.active_count(&owner) > 0
    }

    pub(super) fn session_occupied(&self, session: &HostSession) -> bool {
        session.engine.snapshot().map(|s| s.running).unwrap_or(true)
            || !session.queue.snapshot.messages.is_empty()
            || self.session_has_active_background_tasks(session)
    }

    /// 让文件级会话变更可以作用于当前仍显示在前端的空闲会话。
    ///
    /// `Session` 持有追加文件的 writer；先从槽中移除并在本函数返回前释放它，
    /// 再由调用方在同一把 sessions 锁内移动/删除文件。运行中或仍有托管后台
    /// 任务时不允许脱离，避免后台继续向已归档/已删除的路径写入。
    pub(super) fn detach_idle_session(
        &self,
        sessions: &mut HashMap<SessionKey, HostSession>,
        agent_name: &str,
        session_id: &str,
        operation: &str,
    ) -> Result<(), String> {
        let key = SessionKey::new(agent_name, session_id);
        if sessions
            .get(&key)
            .is_some_and(|session| self.session_occupied(session))
        {
            return Err(format!(
                "Session \"{session_id}\" is running, has queued messages or managed background tasks; please cancel queued messages and stop or terminate tasks before {operation}"
            ));
        }
        // 脱离前把缓冲的记账条目落盘（如只调思考档位、还没随轮提交的
        // model_change）：归档随后会拒绝带恢复条目的会话，删除多一次提交
        // 也无害。提交失败不拦脱离 —— 归档路径还会被 repo.archive 拦住。
        if let Some(session) = sessions.get(&key) {
            let _ = session.engine.commit_idle();
        }
        sessions.remove(&key);
        Ok(())
    }

    /// 为某条会话设置或切换模型配置。
    /// 传入 None 时恢复为 Agent 默认模型。
    pub fn set_session_model(
        &self,
        agent_name: &str,
        session_id: &str,
        model: Option<Model>,
    ) -> Result<(), String> {
        let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        let Some(session) = sessions.get(&SessionKey::new(agent_name, session_id)) else {
            return Err(format!("Session \"{session_id}\" is not open"));
        };
        if session.engine.snapshot().map(|s| s.running).unwrap_or(true) {
            return Err(
                "Session is running, please wait for completion or stop it before switching models"
                    .into(),
            );
        }

        let effective_target = model.clone().or_else(|| session.agent.provider.clone());
        if let Some(target) = &effective_target {
            let _ = resolve_model(&session.agent, Some(target), None)?;
        }
        session.engine.set_model(model, effective_target)
    }

    /// 某条会话是否正在跑一轮。
    pub fn session_running(&self, agent_name: &str, session_id: &str) -> bool {
        self.sessions
            .lock()
            .map(|sessions| {
                sessions
                    .get(&SessionKey::new(agent_name, session_id))
                    .map(|session| session.engine.snapshot().map(|s| s.running).unwrap_or(true))
                    .unwrap_or(false)
            })
            .unwrap_or(false)
    }

    /// 停止某条会话的当前一轮；这条会话没有打开时是空操作。只停这一条 ——
    /// 同一个 Agent 的其他会话照跑。
    pub fn stop_run(&self, agent_name: &str, session_id: &str) -> Result<(), String> {
        self.stop_run_if(agent_name, session_id, None)
    }

    /// 停止会话当前运行；`expected_run_id` 非空时只停止匹配的轮次。
    /// 传输超时后的迟到请求带旧 run id 时应是无害的 no-op。
    pub fn stop_run_if(
        &self,
        agent_name: &str,
        session_id: &str,
        expected_run_id: Option<usize>,
    ) -> Result<(), String> {
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(session) = sessions.get_mut(&SessionKey::new(agent_name, session_id)) {
            if let Some(expected) = expected_run_id
                && session.engine.snapshot()?.run_id != expected
            {
                return Ok(());
            }
            if session.engine.snapshot()?.running || !session.queue.snapshot.messages.is_empty() {
                session.queue.snapshot.paused = true;
                self.publish_queue(session)?;
            }
            session.queue.wake.notify_one();
            session.engine.stop()?;
        }
        Ok(())
    }

    /// 查询某条会话拥有的托管后台任务。宿主查询与 Agent 的 query tool 共用同一
    /// owner 边界，避免通过 UI / Web command 看到别的 session 的任务。
    pub async fn query_background_tasks(
        &self,
        agent_name: &str,
        session_id: &str,
        query: crate::tools::background::BackgroundTaskQuery,
    ) -> Result<Vec<pipi_protocol::BackgroundTaskSnapshot>, String> {
        let run_id = {
            let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
            let Some(session) = sessions.get(&SessionKey::new(agent_name, session_id)) else {
                return Err(format!("Session \"{session_id}\" is not open"));
            };
            session.engine.snapshot()?.run_id
        };
        let owner = BackgroundTaskOwner::new(agent_name, session_id, run_id);
        self.background.query(&owner, query).await
    }

    /// 由宿主终止或向指定后台任务写入 stdin；实际控制仍由 app manager 执行。
    pub async fn manage_background_task(
        &self,
        agent_name: &str,
        session_id: &str,
        job_id: &str,
        action: &str,
        data: Option<String>,
    ) -> Result<pipi_protocol::BackgroundTaskSnapshot, String> {
        let run_id = {
            let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
            let Some(session) = sessions.get(&SessionKey::new(agent_name, session_id)) else {
                return Err(format!("Session \"{session_id}\" is not open"));
            };
            session.engine.snapshot()?.run_id
        };
        let command =
            crate::tools::background::BackgroundTaskCommand::from_action(action, data.as_deref())?;
        let owner = BackgroundTaskOwner::new(agent_name, session_id, run_id);
        self.background.manage(&owner, job_id, command).await
    }

    /// 运行中插话（pi 的 steering）：消息注入该会话正在跑的下一轮上下文。
    /// 仅在会话正在运行时接受；消息本体由 loop 注入时经 emitter 落盘。
    /// 运行结束瞬间提交的插话由收割逻辑接住，不会丢。
    pub fn steer(&self, agent_name: &str, session_id: &str, message: &str) -> Result<(), String> {
        self.steer_with_images(agent_name, session_id, message, &[])
    }
    pub fn steer_with_images(
        &self,
        agent_name: &str,
        session_id: &str,
        message: &str,
        images: &[pipi_protocol::UserImage],
    ) -> Result<(), String> {
        let message = message.trim();
        let content = attachments::user_content(message, images)?;
        let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        let Some(session) = sessions.get(&SessionKey::new(agent_name, session_id)) else {
            return Err(format!("Session \"{session_id}\" is not open"));
        };
        if !session.engine.snapshot().map(|s| s.running).unwrap_or(true) {
            return Err("Session is not running, please send message directly".into());
        }
        session
            .engine
            .steer_content(content.unwrap_or_else(|| message.into()))
    }

    /// 释放某个 Agent 名下**所有空闲**的会话（不落盘，文件留在磁盘上）。
    /// 正在跑的那条保留 —— 后台运行不会因为「离开这个 Agent」被清掉。
    pub fn new_session(&self, agent_name: &str) -> Result<(), String> {
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        self.ensure_not_shutting_down()?;
        sessions.retain(|key, session| {
            key.agent_name != agent_name || session.temporary || self.session_occupied(session)
        });
        Ok(())
    }

    pub async fn session_messages(
        &self,
        agent_name: &str,
        session_id: &str,
    ) -> Result<Vec<Message>, String> {
        let messages = {
            let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
            sessions
                .get(&SessionKey::new(agent_name, session_id))
                .map(|session| session.engine.messages())
        };
        match messages {
            Some(messages) => Ok(messages.await),
            None => Ok(Vec::new()),
        }
    }

    pub fn session_stats(
        &self,
        agent_name: &str,
        session_id: &str,
    ) -> Result<pipi_agent::stats::SessionStats, String> {
        let sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        match sessions.get(&SessionKey::new(agent_name, session_id)) {
            Some(session) => session.engine.stats(),
            None => Ok(Default::default()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// 回归：桌面壳的 Tauri command 跑在 GTK 主线程上，那里没有 reactor。
    /// 核心必须把运行 spawn 到注入的运行时上，而不是依赖调用线程的上下文 ——
    /// 修复前这里会 panic（there is no reactor running），且 panic 发生在主线程、
    /// 直接中止整个进程。
    #[test]
    fn spawn_run_works_without_ambient_reactor() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let state = RuntimeState::new(runtime.handle().clone());
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = done.clone();

        // 关键：不套 runtime.block_on —— 模拟「调用线程不在运行时里」
        state.spawn_run(async move {
            flag.store(true, Ordering::SeqCst);
        });
        assert!(!done.load(Ordering::SeqCst), "任务不该在调用线程上同步执行");

        runtime.block_on(async {
            tokio::task::yield_now().await;
        });
        assert!(
            done.load(Ordering::SeqCst),
            "任务必须落在注入的运行时上执行"
        );
    }
}
