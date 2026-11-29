//! rmcp 适配层：连接、工具子集与进程组收尾。
//!
//! 请求多路复用、stdio 分帧、超时/取消都交给 rmcp；这里只做四件事：
//! 1. 把宿主装配好的 `Command` 交给 rmcp，并用 `process-wrap` 的
//!    `ProcessGroup` 保证整组收尾；
//! 2. 收紧 `tools/list`（页数 / 总字节 / 条数）并映射成宿主 DTO；
//! 3. 把 `tools/call` 的取消令牌接上 MCP 的 `notifications/cancelled`；
//! 4. 保留 stderr 尾，握手失败时带出来。

use std::collections::VecDeque;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use process_wrap::tokio::CommandWrap;
#[cfg(unix)]
use process_wrap::tokio::ProcessGroup;
use rmcp::model::{
    CallToolRequest, CallToolRequestParams, CancelledNotification, CancelledNotificationParam,
    ClientCapabilities, ClientConfig, ClientNotification, ClientRequest, Implementation,
    PaginatedRequestParams, ProtocolVersion, ServerResult,
};
use rmcp::service::{
    ClientInitializeError, MaybeSendFuture, NotificationContext, Peer, PeerRequestOptions,
    RunningService,
};
use rmcp::transport::TokioChildProcess;
use rmcp::{ClientHandler, ClientLifecycleMode, ClientServiceExt, RoleClient, ServiceError};
use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Mutex as AsyncMutex, watch};
use tokio_util::sync::CancellationToken;

use crate::error::McpError;
use crate::protocol::{self, CallToolResult, McpToolDef, ServerInfo};

/// 保留的 stderr 尾部行数（服务器崩溃时用于诊断）。
const STDERR_TAIL_LINES: usize = 32;
const MAX_STDERR_LINE_BYTES: usize = 8 * 1024;
/// `tools/list` 翻页上限，防止服务器给出循环 cursor。
const MAX_TOOL_PAGES: usize = 32;
const MAX_LIST_BYTES: usize = 16 * 1024 * 1024;
const MAX_LIST_TOOLS: usize = 2048;
/// 关闭时等服务器自己退出的宽限（先 TERM，再 KILL）。
const SHUTDOWN_GRACE: Duration = Duration::from_millis(1500);

/// 连接参数。`request_timeout` 是所有请求的默认超时（单次调用可覆盖）。
#[derive(Debug, Clone)]
pub struct ConnectOptions {
    pub client_name: String,
    pub client_version: String,
    pub initialize_timeout: Duration,
    pub request_timeout: Duration,
}

impl Default for ConnectOptions {
    fn default() -> Self {
        ConnectOptions {
            client_name: "pipi".into(),
            client_version: env!("CARGO_PKG_VERSION").into(),
            initialize_timeout: Duration::from_secs(20),
            request_timeout: Duration::from_secs(60),
        }
    }
}

/// `initialize` 时声明的客户端身份与能力。
///
/// 能力显式留空：Pipi 只消费 tools，不声明 sampling / elicitation / roots。
struct Handler {
    changed: watch::Sender<u64>,
    client_name: String,
    client_version: String,
}

impl ClientHandler for Handler {
    fn get_info(&self) -> ClientConfig {
        ClientConfig::new(
            ClientCapabilities::default(),
            Implementation::new(self.client_name.clone(), self.client_version.clone()),
        )
        .with_protocol_version(ProtocolVersion::V_2025_06_18)
    }

    fn on_tool_list_changed(
        &self,
        _context: NotificationContext<RoleClient>,
    ) -> impl std::future::Future<Output = ()> + MaybeSendFuture + '_ {
        let changed = self.changed.clone();
        async move {
            let version = *changed.borrow();
            let _ = changed.send(version.wrapping_add(1));
        }
    }
}

struct Inner {
    peer: Peer<RoleClient>,
    /// 只有 `connect` 起的连接才有 service；关闭时用它走 rmcp 的 close。
    service: AsyncMutex<Option<RunningService<RoleClient, Handler>>>,
    /// 进程组 id（`ProcessGroup::leader()` 下等于子进程 pid）。
    #[cfg_attr(not(unix), allow(dead_code))]
    pgid: Option<u32>,
    closed: AtomicBool,
    stderr: Arc<Mutex<VecDeque<String>>>,
    info: ServerInfo,
    /// `notifications/tools/list_changed` 的版本号。
    changed: watch::Sender<u64>,
    request_timeout: Duration,
}

/// 一个 MCP 服务器连接。可克隆：底层共享同一个 rmcp peer 与同一把关闭锁。
#[derive(Clone)]
pub struct McpClient {
    inner: Arc<Inner>,
}

impl McpClient {
    /// spawn 服务器并完成 `initialize` 握手。
    ///
    /// `command` 由调用方装配（沙箱、env、工作目录都在这里之前决定）；本函数
    /// 只补 stdio、进程组与 rmcp 的握手。握手失败时会把刚起的进程收干净。
    pub async fn connect(command: Command, options: ConnectOptions) -> Result<McpClient, McpError> {
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut command_wrap = CommandWrap::from(command);
        #[cfg(unix)]
        command_wrap.wrap(ProcessGroup::leader());
        let (transport, stderr) = TokioChildProcess::builder(command_wrap)
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| McpError::Spawn(error.to_string()))?;
        let pgid = transport.id();
        let stderr_tail = Arc::new(Mutex::new(VecDeque::new()));
        if let Some(stderr) = stderr {
            spawn_stderr(stderr_tail.clone(), stderr);
        }

        let (changed, _) = watch::channel(0u64);
        let handler = Handler {
            changed: changed.clone(),
            client_name: options.client_name.clone(),
            client_version: options.client_version.clone(),
        };
        let served = tokio::time::timeout(
            options.initialize_timeout,
            handler.serve_with_lifecycle(transport, ClientLifecycleMode::Initialize),
        )
        .await;
        let service = match served {
            Ok(Ok(service)) => service,
            Ok(Err(error)) => {
                let error = map_initialize_error(error);
                return Err(finish_initialize_error(error, &stderr_tail, pgid).await);
            }
            Err(_) => {
                let error = McpError::Timeout {
                    method: "initialize".into(),
                    after: options.initialize_timeout,
                };
                return Err(finish_initialize_error(error, &stderr_tail, pgid).await);
            }
        };

        let info = service
            .peer_info()
            .as_deref()
            .map(protocol::map_server_info)
            .unwrap_or_default();
        if info.protocol_version.is_empty() {
            drop(service);
            let error = McpError::Protocol("initialize response is missing protocolVersion".into());
            return Err(finish_initialize_error(error, &stderr_tail, pgid).await);
        }
        // 日期串按字典序就是时间序。
        if info.protocol_version.as_str() < protocol::MIN_PROTOCOL_VERSION {
            let version = info.protocol_version.clone();
            drop(service);
            let error = McpError::Protocol(format!(
                "server speaks MCP {version}, older than the supported {}",
                protocol::MIN_PROTOCOL_VERSION
            ));
            return Err(finish_initialize_error(error, &stderr_tail, pgid).await);
        }

        let peer = service.peer().clone();
        let inner = Arc::new(Inner {
            peer,
            service: AsyncMutex::new(Some(service)),
            pgid,
            closed: AtomicBool::new(false),
            stderr: stderr_tail,
            info,
            changed,
            request_timeout: options.request_timeout,
        });
        Ok(McpClient { inner })
    }

    /// 服务器声明支持的全部工具（自动翻页）。
    pub async fn tools(&self) -> Result<Vec<McpToolDef>, McpError> {
        let mut tools = Vec::new();
        let mut cursor: Option<String> = None;
        let mut total_bytes = 0usize;
        for _ in 0..MAX_TOOL_PAGES {
            let params = cursor
                .clone()
                .map(|cursor| PaginatedRequestParams::default().with_cursor(Some(cursor)));
            // `list_tools` 内部用 `send_request_cancel_on_drop`：超时丢弃 future
            // 会顺带发 `notifications/cancelled`，连接仍可继续用。
            let page = tokio::time::timeout(
                self.inner.request_timeout,
                self.inner.peer.list_tools(params),
            )
            .await
            .map_err(|_| McpError::Timeout {
                method: "tools/list".into(),
                after: self.inner.request_timeout,
            })?
            .map_err(|error| {
                self.note_transport(&error);
                map_service_error("tools/list", error)
            })?;
            total_bytes = total_bytes.saturating_add(
                serde_json::to_vec(&page).map_or(MAX_LIST_BYTES + 1, |value| value.len()),
            );
            if total_bytes > MAX_LIST_BYTES {
                return Err(McpError::Protocol(
                    "tools/list exceeds total size limit".into(),
                ));
            }
            if tools.len() + page.tools.len() > MAX_LIST_TOOLS {
                return Err(McpError::Protocol(
                    "tools/list exceeds tool count limit".into(),
                ));
            }
            cursor = page.next_cursor;
            tools.extend(page.tools.into_iter().map(protocol::map_tool));
            if cursor.as_deref().is_none_or(str::is_empty) {
                break;
            }
        }
        Ok(tools)
    }

    /// 调用工具。`timeout = None` 用客户端默认请求超时；`cancel = None` 表示
    /// 不绑定取消令牌。取消时发 `notifications/cancelled`（MCP 的取消是建议性
    /// 的：服务器可能仍然执行完，只是我们不再等结果）。
    pub async fn call_tool(
        &self,
        name: &str,
        arguments: Value,
        timeout: Option<Duration>,
        cancel: Option<&CancellationToken>,
    ) -> Result<CallToolResult, McpError> {
        let timeout = timeout.unwrap_or(self.inner.request_timeout);
        let arguments = match arguments {
            Value::Object(arguments) => arguments,
            _ => serde_json::Map::new(),
        };
        let params = CallToolRequestParams::new(name.to_string()).with_arguments(arguments);
        let request = ClientRequest::CallToolRequest(CallToolRequest::new(params));
        let handle = self
            .inner
            .peer
            .send_cancellable_request(request, PeerRequestOptions::with_timeout(timeout))
            .await
            .map_err(|error| {
                self.note_transport(&error);
                map_service_error("tools/call", error)
            })?;

        // `await_response` 会消费 handle；先取出发取消通知所需的两样东西。
        let id = handle.id.clone();
        let peer = handle.peer.clone();
        let cancelled = async move {
            match cancel {
                Some(token) => token.cancelled().await,
                None => std::future::pending::<()>().await,
            }
        };
        tokio::select! {
            biased;
            _ = cancelled => {
                let params = CancelledNotificationParam::new(
                    Some(id),
                    Some(format!("tools/call \"{name}\" cancelled by the client")),
                );
                let notification =
                    ClientNotification::CancelledNotification(CancelledNotification::new(params));
                // 取消不能反过来卡在写通道上：尽最大努力在 250ms 内发出通知，
                // 发不出去也只影响服务器的提前中止，不影响调用方立刻返回。
                tokio::spawn(async move {
                    let _ = tokio::time::timeout(
                        Duration::from_millis(250),
                        peer.send_notification(notification),
                    )
                    .await;
                });
                Err(McpError::Cancelled)
            }
            result = handle.await_response() => {
                match result {
                    Ok(ServerResult::CallToolResult(result)) => {
                        Ok(protocol::map_call_result(result))
                    }
                    Ok(_) => Err(McpError::Protocol(
                        "unexpected tools/call response".into(),
                    )),
                    Err(error) => {
                        self.note_transport(&error);
                        Err(map_service_error("tools/call", error))
                    }
                }
            }
        }
    }

    pub fn server_info(&self) -> ServerInfo {
        self.inner.info.clone()
    }

    /// 服务器 stderr 的尾部（最近 [`STDERR_TAIL_LINES`] 行），用于失败诊断。
    pub fn stderr_tail(&self) -> String {
        let tail = lock_stderr(&self.inner.stderr);
        tail.iter().cloned().collect::<Vec<_>>().join("\n")
    }

    pub fn is_closed(&self) -> bool {
        self.inner.closed.load(Ordering::SeqCst) || self.inner.peer.is_transport_closed()
    }

    /// 工具列表版本号的观察者；`changed()` 返回后重新 [`tools`](Self::tools)。
    pub fn watch_tools(&self) -> watch::Receiver<u64> {
        self.inner.changed.subscribe()
    }

    /// 关闭连接：先整组 TERM，再让 rmcp 关 stdin 并等待，最后整组 KILL。
    ///
    /// 只杀直接子进程会留下 `npx` / `uvx` 的孙进程继续持有管道。
    pub async fn shutdown(&self) {
        self.inner.closed.store(true, Ordering::SeqCst);
        let Some(mut service) = self.inner.service.lock().await.take() else {
            return;
        };
        #[cfg(unix)]
        if let Some(pgid) = self.inner.pgid {
            // 先给服务器（和它的子孙）一个优雅退出的窗口；rmcp 的 close 也会
            // 关 stdin / 取消读循环，但取消可能直接 drop transport 触发 SIGKILL。
            let _ = signal_group(pgid, GroupSignal::Term);
        }
        let _ = service.close_with_timeout(SHUTDOWN_GRACE).await;
        #[cfg(unix)]
        if let Some(pgid) = self.inner.pgid {
            let _ = wait_group_gone(pgid, SHUTDOWN_GRACE).await;
            let _ = signal_group(pgid, GroupSignal::Kill);
        }
        drop(service);
    }

    /// 连接断开时让 `is_closed` 立刻反映出来（`peer.is_transport_closed` 要等
    /// service 任务收尾，可能晚一拍）。
    fn note_transport(&self, error: &ServiceError) {
        if matches!(
            error,
            ServiceError::TransportClosed | ServiceError::TransportSend(_)
        ) {
            self.inner.closed.store(true, Ordering::SeqCst);
        }
    }
}

fn map_service_error(method: &str, error: ServiceError) -> McpError {
    match error {
        ServiceError::McpError(error) => McpError::Rpc {
            code: error.code.0 as i64,
            message: error.message.into_owned(),
        },
        ServiceError::TransportClosed => McpError::Closed,
        // 写 stdio 失败与读端 EOF 是同一件事的两面：服务器已经走了，调用方
        // 应当按「连接关闭、可重连」处理，而不是把它当成可诊断的 I/O 故障。
        ServiceError::TransportSend(_) => McpError::Closed,
        ServiceError::Timeout { timeout } => McpError::Timeout {
            method: method.to_string(),
            after: timeout,
        },
        ServiceError::Cancelled { .. } => McpError::Cancelled,
        ServiceError::UnexpectedResponse => McpError::Protocol("unexpected MCP response".into()),
        other => McpError::Protocol(other.to_string()),
    }
}

fn map_initialize_error(error: ClientInitializeError) -> McpError {
    match error {
        ClientInitializeError::ConnectionClosed(_) => McpError::Closed,
        ClientInitializeError::TransportError { error, context } => {
            McpError::Io(format!("{context}: {error}"))
        }
        ClientInitializeError::JsonRpcError(error) => McpError::Rpc {
            code: error.code.0 as i64,
            message: error.message.into_owned(),
        },
        ClientInitializeError::Cancelled => McpError::Cancelled,
        other => McpError::Protocol(other.to_string()),
    }
}

/// 握手失败：收干净进程组，并把 stderr 尾附进错误。
async fn finish_initialize_error(
    error: McpError,
    stderr: &Arc<Mutex<VecDeque<String>>>,
    pgid: Option<u32>,
) -> McpError {
    #[cfg(not(unix))]
    let _ = pgid;
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        let _ = signal_group(pgid, GroupSignal::Term);
        let _ = wait_group_gone(pgid, SHUTDOWN_GRACE).await;
        let _ = signal_group(pgid, GroupSignal::Kill);
    }
    let stderr = lock_stderr(stderr)
        .iter()
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    if stderr.trim().is_empty() {
        error
    } else {
        McpError::Initialize {
            error: Box::new(error),
            stderr,
        }
    }
}

fn spawn_stderr(stderr: Arc<Mutex<VecDeque<String>>>, stream: tokio::process::ChildStderr) {
    tokio::spawn(async move {
        let mut reader = BufReader::new(stream);
        while let Ok(Some(line)) = bounded_line(&mut reader, MAX_STDERR_LINE_BYTES).await {
            let mut tail = lock_stderr(&stderr);
            if tail.len() == STDERR_TAIL_LINES {
                tail.pop_front();
            }
            tail.push_back(line.trim_end().to_string());
        }
    });
}

/// Read bounded lines without allowing `read_line` to allocate an arbitrary frame.
async fn bounded_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max: usize,
) -> std::io::Result<Option<String>> {
    let mut bytes = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            break;
        }
        let count = available
            .iter()
            .position(|&byte| byte == b'\n')
            .map_or(available.len(), |i| i + 1);
        if bytes.len() + count > max {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "MCP message exceeds size limit",
            ));
        }
        bytes.extend_from_slice(&available[..count]);
        let done = available[count - 1] == b'\n';
        reader.consume(count);
        if done {
            break;
        }
    }
    if bytes.is_empty() {
        return Ok(None);
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}

fn lock_stderr(stderr: &Mutex<VecDeque<String>>) -> MutexGuard<'_, VecDeque<String>> {
    stderr
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(unix)]
#[derive(Clone, Copy)]
enum GroupSignal {
    Term,
    Kill,
}

#[cfg(unix)]
fn signal_group(pgid: u32, signal: GroupSignal) -> Result<(), McpError> {
    use nix::sys::signal::{Signal, killpg};
    use nix::unistd::Pid;

    let signal = match signal {
        GroupSignal::Term => Signal::SIGTERM,
        GroupSignal::Kill => Signal::SIGKILL,
    };
    match killpg(Pid::from_raw(pgid as i32), signal) {
        Ok(()) | Err(nix::errno::Errno::ESRCH) => Ok(()),
        Err(error) => Err(McpError::Io(format!(
            "failed to signal server process group {pgid}: {error}"
        ))),
    }
}

#[cfg(unix)]
fn group_exists(pgid: u32) -> bool {
    use nix::sys::signal::{Signal, kill};
    use nix::unistd::Pid;

    match kill(Pid::from_raw(-(pgid as i32)), None::<Signal>) {
        Ok(()) => true,
        Err(nix::errno::Errno::ESRCH) => false,
        Err(_) => true,
    }
}

#[cfg(unix)]
async fn wait_group_gone(pgid: u32, grace: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + grace;
    loop {
        if !group_exists(pgid) {
            return true;
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[tokio::test]
    async fn inbound_frames_are_bounded_before_json_decoding() {
        let (mut writer, reader) = tokio::io::duplex(128);
        let sending = tokio::spawn(async move {
            let _ = writer.write_all(&vec![b'x'; 1025]).await;
        });
        let mut reader = BufReader::new(reader);
        let error = bounded_line(&mut reader, 1024).await.unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
        drop(reader);
        sending.await.unwrap();
    }
}
