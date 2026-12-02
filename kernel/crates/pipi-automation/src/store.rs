//! 纯文件存储：一个自动化一个目录，定义与运行记录都是 JSON。
//!
//! ```text
//! <root>/<automation-id>/automation.json
//! <root>/<automation-id>/runs/<run-id>.json
//! ```
//!
//! - 写入走 [`pipi_protocol::fs::write_atomic`]（同目录临时文件 + fsync + rename）；
//! - 读取前逐级 [`ensure_real_directory`] / [`ensure_real_file`]，符号链接
//!   fail-closed；
//! - 定义带 **revision**（解析后规范化 JSON 的 sha256），保存时用
//!   `expectedRevision` 做乐观并发：`None` 表示新建，`Some` 表示必须匹配现值；
//! - 运行记录按 `started_at_ms` 倒序，每个自动化只保留最近
//!   [`MAX_RUNS_PER_AUTOMATION`] 条。
//!
//! 存储实例持有一把进程内写锁，`save` / `set_enabled` / `delete` / `write_run`
//! 串行执行（与 `FileForumRepo` 同口径）。跨进程没有写者锁：桌面壳与 Web 宿主
//! 不应同时管理同一份自动化。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use pipi_protocol::automation::{
    AutomationDefinition, AutomationRun, AutomationRunStatus, AutomationStepStatus,
    MAX_DEFINITION_BYTES, MAX_RUN_BYTES, MAX_RUNS_PER_AUTOMATION, MAX_STEP_OUTPUT_BYTES,
};
use pipi_protocol::fs::{ensure_real_directory, ensure_real_file, write_atomic};
use pipi_protocol::now_millis;
use sha2::{Digest, Sha256};

use crate::validate::{ValidationError, is_valid_id, validate};

/// 错误信息里单步错误的上限。
const MAX_ERROR_BYTES: usize = 4 * 1024;
/// 输出截断后的提示。
const TRUNCATION_SUFFIX: &str = "\n...[truncated]";

/// 一个已解析的定义及其 revision。
#[derive(Debug, Clone, PartialEq)]
pub struct AutomationSummary {
    pub definition: AutomationDefinition,
    /// `sha256:<hex>`；保存时把它作为 `expectedRevision` 回传即可检测冲突。
    pub revision: String,
}

/// 列表项：无效定义不让整个列表失败，前端可以展示错误并让用户修文件。
#[derive(Debug, Clone, PartialEq)]
pub enum AutomationListEntry {
    Valid(AutomationSummary),
    Invalid { id: String, error: String },
}

impl AutomationListEntry {
    pub fn id(&self) -> &str {
        match self {
            Self::Valid(summary) => &summary.definition.id,
            Self::Invalid { id, .. } => id,
        }
    }
}

/// 自动化文件存储。
pub struct AutomationStore {
    root: PathBuf,
    write_lock: Mutex<()>,
}

impl AutomationStore {
    /// `root` 是 `<agent-dir>/automations`。不创建目录，首次 `save` 时才落盘。
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            write_lock: Mutex::new(()),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// 定义文件路径（供界面「打开 automation.json」使用）。
    pub fn definition_path(&self, id: &str) -> Result<PathBuf, String> {
        Ok(self.automation_dir(id)?.join("automation.json"))
    }

    /// 列出全部自动化。根目录不存在时返回空列表；损坏的定义作为 `Invalid` 返回。
    pub fn list(&self) -> Result<Vec<AutomationListEntry>, String> {
        if !self.ensure_root(false)? {
            return Ok(Vec::new());
        }
        let entries = fs::read_dir(&self.root).map_err(|error| {
            format!(
                "Cannot read automation root {}: {error}",
                self.root.display()
            )
        })?;
        let mut result = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| format!("Cannot enumerate automations: {error}"))?;
            let is_directory = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
            if !is_directory {
                continue;
            }
            let id = entry.file_name().to_string_lossy().into_owned();
            if !is_valid_id(&id) {
                continue;
            }
            match self.read(&id) {
                Ok((definition, revision)) => {
                    result.push(AutomationListEntry::Valid(AutomationSummary {
                        definition,
                        revision,
                    }));
                }
                Err(error) => result.push(AutomationListEntry::Invalid { id, error }),
            }
        }
        result.sort_by(|left, right| left.id().cmp(right.id()));
        Ok(result)
    }

    /// 读取定义；返回 `(definition, revision)`。
    pub fn read(&self, id: &str) -> Result<(AutomationDefinition, String), String> {
        let dir = self.automation_dir(id)?;
        if !self.ensure_root(false)? {
            return Err(format!("Automation \"{id}\" does not exist"));
        }
        if !ensure_real_directory(&dir, "automation directory")? {
            return Err(format!("Automation \"{id}\" does not exist"));
        }
        let path = dir.join("automation.json");
        if !ensure_real_file(&path, "automation definition")? {
            return Err(format!("Automation \"{id}\" does not exist"));
        }
        let bytes = read_limited(&path, MAX_DEFINITION_BYTES, "automation definition")?;
        let definition: AutomationDefinition = serde_json::from_slice(&bytes).map_err(|error| {
            format!("Invalid automation definition {}: {error}", path.display())
        })?;
        if definition.id != id {
            return Err(format!(
                "Automation id \"{}\" does not match its directory \"{id}\"",
                definition.id
            ));
        }
        validate(&definition).map_err(|errors| format_errors(id, &errors))?;
        let revision = definition_revision(&definition);
        Ok((definition, revision))
    }

    /// 创建或覆盖保存。`expected_revision = None` 只允许新建；`Some` 必须与
    /// 当前 revision 一致。
    pub fn save(
        &self,
        definition: &AutomationDefinition,
        expected_revision: Option<&str>,
    ) -> Result<String, String> {
        let _guard = self.lock()?;
        self.save_inner(definition, expected_revision)
    }

    /// 读取并修改 `enabled`，仍走 revision 冲突检测。
    pub fn set_enabled(
        &self,
        id: &str,
        enabled: bool,
        expected_revision: Option<&str>,
    ) -> Result<String, String> {
        let _guard = self.lock()?;
        let (mut definition, current) = self.read(id)?;
        if let Some(expected) = expected_revision
            && expected != current
        {
            return Err(conflict_message(id, expected, &current));
        }
        definition.enabled = enabled;
        self.save_inner(&definition, Some(&current))
    }

    /// 删除定义与全部运行记录。目录不存在视为成功（幂等）。
    pub fn delete(&self, id: &str) -> Result<(), String> {
        let _guard = self.lock()?;
        let dir = self.automation_dir(id)?;
        if !self.ensure_root(false)? {
            return Ok(());
        }
        if !ensure_real_directory(&dir, "automation directory")? {
            return Ok(());
        }
        fs::remove_dir_all(&dir)
            .map_err(|error| format!("Cannot delete automation \"{id}\": {error}"))
    }

    /// 写入（或更新）一条运行记录，并裁掉超出保留上限的最旧记录。
    pub fn write_run(&self, automation_id: &str, run: &AutomationRun) -> Result<(), String> {
        let _guard = self.lock()?;
        if run.automation_id != automation_id {
            return Err(format!(
                "Run belongs to automation \"{}\", not \"{automation_id}\"",
                run.automation_id
            ));
        }
        if !is_valid_id(&run.id) {
            return Err(format!("Invalid run id \"{}\"", run.id));
        }
        let dir = self.automation_dir(automation_id)?;
        self.ensure_root(true)?;
        if !ensure_real_directory(&dir, "automation directory")? {
            return Err(format!("Automation \"{automation_id}\" does not exist"));
        }
        let runs_dir = dir.join("runs");
        self.ensure_dir(&runs_dir, "automation runs directory")?;
        let path = runs_dir.join(format!("{}.json", run.id));
        let bytes = serde_json::to_vec_pretty(run)
            .map_err(|error| format!("Cannot serialize automation run: {error}"))?;
        if bytes.len() > MAX_RUN_BYTES {
            return Err(format!(
                "Automation run exceeds {MAX_RUN_BYTES} bytes; truncate step output"
            ));
        }
        write_atomic(&path, &bytes)
            .map_err(|error| format!("Cannot write automation run {}: {error}", path.display()))?;
        self.prune_runs(automation_id)
    }

    /// 最近一条运行记录。只扫描文件名并读取最新的那一份 —— 列表轮询不该为了
    /// 一个状态把 100 条历史全部解析一遍。
    pub fn latest_run(&self, automation_id: &str) -> Result<Option<AutomationRun>, String> {
        let Some(runs_dir) = self.existing_runs_dir(automation_id)? else {
            return Ok(None);
        };
        let Some((_, path)) = run_files(&runs_dir)?.into_iter().next() else {
            return Ok(None);
        };
        let bytes = read_limited(&path, MAX_RUN_BYTES, "automation run")?;
        let run: AutomationRun = serde_json::from_slice(&bytes)
            .map_err(|error| format!("Invalid automation run {}: {error}", path.display()))?;
        Ok(Some(run))
    }

    /// 按开始时间倒序返回最近 `limit` 条运行记录；损坏的记录被跳过。
    pub fn list_runs(
        &self,
        automation_id: &str,
        limit: usize,
    ) -> Result<Vec<AutomationRun>, String> {
        let Some(runs_dir) = self.existing_runs_dir(automation_id)? else {
            return Ok(Vec::new());
        };
        // 文件名以毫秒时间戳开头（固定 13 位），按名字倒序就是按开始时间倒序；
        // 只解析需要返回的那几条，不把 100 条历史全部读进内存。
        let mut runs = Vec::new();
        for (_, path) in run_files(&runs_dir)? {
            if runs.len() >= limit {
                break;
            }
            let Ok(bytes) = read_limited(&path, MAX_RUN_BYTES, "automation run") else {
                continue;
            };
            let Ok(run) = serde_json::from_slice::<AutomationRun>(&bytes) else {
                continue;
            };
            if run.automation_id == automation_id {
                runs.push(run);
            }
        }
        Ok(runs)
    }

    /// 读取单条运行记录。
    pub fn read_run(&self, automation_id: &str, run_id: &str) -> Result<AutomationRun, String> {
        if !is_valid_id(run_id) {
            return Err(format!("Invalid run id \"{run_id}\""));
        }
        let Some(runs_dir) = self.existing_runs_dir(automation_id)? else {
            return Err(format!(
                "Run \"{run_id}\" for automation \"{automation_id}\" does not exist"
            ));
        };
        let path = runs_dir.join(format!("{run_id}.json"));
        if !ensure_real_file(&path, "automation run")? {
            return Err(format!(
                "Run \"{run_id}\" for automation \"{automation_id}\" does not exist"
            ));
        }
        let bytes = read_limited(&path, MAX_RUN_BYTES, "automation run")?;
        let run: AutomationRun = serde_json::from_slice(&bytes)
            .map_err(|error| format!("Invalid automation run {}: {error}", path.display()))?;
        if run.id != run_id || run.automation_id != automation_id {
            return Err(format!(
                "Run id \"{}\" does not match its path \"{automation_id}/{run_id}\"",
                run.id
            ));
        }
        Ok(run)
    }

    /// 回收崩溃或异常退出遗留的 `running` 记录：只有不在 `is_active` 里的运行会被
    /// 收尾成 `failed`，正在进行的步骤标为 `cancelled`、未开始的步骤标为 `skipped`。
    /// 返回本次改写的记录数。
    pub fn reconcile_stale_runs(
        &self,
        is_active: impl Fn(&str, &str) -> bool,
    ) -> Result<usize, String> {
        let _guard = self.lock()?;
        if !self.ensure_root(false)? {
            return Ok(0);
        }
        let entries = fs::read_dir(&self.root).map_err(|error| {
            format!(
                "Cannot read automation root {}: {error}",
                self.root.display()
            )
        })?;
        let now = now_millis();
        let mut reconciled = 0;
        for entry in entries {
            let Ok(entry) = entry else { continue };
            if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                continue;
            }
            let automation_id = entry.file_name().to_string_lossy().into_owned();
            if !is_valid_id(&automation_id) {
                continue;
            }
            let Ok(Some(runs_dir)) = self.existing_runs_dir(&automation_id) else {
                continue;
            };
            let Ok(files) = run_files(&runs_dir) else {
                continue;
            };
            for (_, path) in files {
                let Ok(bytes) = read_limited(&path, MAX_RUN_BYTES, "automation run") else {
                    continue;
                };
                let Ok(mut run) = serde_json::from_slice::<AutomationRun>(&bytes) else {
                    continue;
                };
                if run.status != AutomationRunStatus::Running
                    || run.automation_id != automation_id
                    || is_active(&automation_id, &run.id)
                {
                    continue;
                }
                for step in &mut run.steps {
                    step.progress = None;
                    match step.status {
                        AutomationStepStatus::Running => {
                            step.status = AutomationStepStatus::Cancelled;
                            if let Some(started) = step.started_at_ms {
                                step.duration_ms = Some(now.saturating_sub(started));
                            }
                            step.error.get_or_insert_with(|| {
                                "Interrupted: host exited before this step completed".into()
                            });
                        }
                        AutomationStepStatus::Pending => {
                            step.status = AutomationStepStatus::Skipped;
                        }
                        _ => {}
                    }
                }
                run.status = AutomationRunStatus::Failed;
                run.finished_at_ms = Some(now);
                run.duration_ms = Some(now.saturating_sub(run.started_at_ms));
                run.error.get_or_insert_with(|| {
                    "Interrupted: host exited while this run was active".into()
                });
                let encoded = serde_json::to_vec_pretty(&run)
                    .map_err(|error| format!("Cannot serialize automation run: {error}"))?;
                if encoded.len() <= MAX_RUN_BYTES {
                    write_atomic(&path, &encoded).map_err(|error| {
                        format!("Cannot write automation run {}: {error}", path.display())
                    })?;
                    reconciled += 1;
                }
            }
        }
        Ok(reconciled)
    }

    fn save_inner(
        &self,
        definition: &AutomationDefinition,
        expected_revision: Option<&str>,
    ) -> Result<String, String> {
        validate(definition).map_err(|errors| format_errors(&definition.id, &errors))?;
        let bytes = serde_json::to_vec_pretty(definition)
            .map_err(|error| format!("Cannot serialize automation definition: {error}"))?;
        if bytes.len() > MAX_DEFINITION_BYTES {
            return Err(format!(
                "Automation definition exceeds {MAX_DEFINITION_BYTES} bytes"
            ));
        }

        let dir = self.automation_dir(&definition.id)?;
        self.ensure_root(true)?;
        let path = dir.join("automation.json");
        let exists = {
            ensure_real_directory(&dir, "automation directory")?;
            ensure_real_file(&path, "automation definition")?
        };
        if exists {
            let (_, current) = self.read(&definition.id)?;
            match expected_revision {
                None => {
                    return Err(format!(
                        "Automation \"{}\" already exists (revision {current})",
                        definition.id
                    ));
                }
                Some(expected) if expected != current => {
                    return Err(conflict_message(&definition.id, expected, &current));
                }
                Some(_) => {}
            }
        } else if let Some(expected) = expected_revision {
            return Err(format!(
                "Automation \"{}\" does not exist (expected revision {expected})",
                definition.id
            ));
        }

        self.ensure_dir(&dir, "automation directory")?;
        write_atomic(&path, &bytes).map_err(|error| {
            format!(
                "Cannot write automation definition {}: {error}",
                path.display()
            )
        })?;
        Ok(definition_revision(definition))
    }

    fn prune_runs(&self, automation_id: &str) -> Result<(), String> {
        let Some(runs_dir) = self.existing_runs_dir(automation_id)? else {
            return Ok(());
        };
        let mut runs = read_run_metadata(&runs_dir)?;
        if runs.len() <= MAX_RUNS_PER_AUTOMATION {
            return Ok(());
        }
        runs.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
        let remove = runs.len() - MAX_RUNS_PER_AUTOMATION;
        for (_, _, path) in runs.into_iter().take(remove) {
            let _ = fs::remove_file(path);
        }
        Ok(())
    }

    fn existing_runs_dir(&self, automation_id: &str) -> Result<Option<PathBuf>, String> {
        let dir = self.automation_dir(automation_id)?;
        if !self.ensure_root(false)? {
            return Ok(None);
        }
        if !ensure_real_directory(&dir, "automation directory")? {
            return Ok(None);
        }
        let runs_dir = dir.join("runs");
        if !ensure_real_directory(&runs_dir, "automation runs directory")? {
            return Ok(None);
        }
        Ok(Some(runs_dir))
    }

    fn automation_dir(&self, id: &str) -> Result<PathBuf, String> {
        if !is_valid_id(id) {
            return Err(format!("Invalid automation id \"{id}\""));
        }
        Ok(self.root.join(id))
    }

    fn ensure_root(&self, create: bool) -> Result<bool, String> {
        if ensure_real_directory(&self.root, "automation root")? {
            return Ok(true);
        }
        if !create {
            return Ok(false);
        }
        fs::create_dir_all(&self.root).map_err(|error| {
            format!(
                "Cannot create automation root {}: {error}",
                self.root.display()
            )
        })?;
        ensure_real_directory(&self.root, "automation root")?;
        Ok(true)
    }

    fn ensure_dir(&self, path: &Path, label: &str) -> Result<(), String> {
        if ensure_real_directory(path, label)? {
            return Ok(());
        }
        fs::create_dir_all(path)
            .map_err(|error| format!("Cannot create {label} {}: {error}", path.display()))?;
        ensure_real_directory(path, label)?;
        Ok(())
    }

    fn lock(&self) -> Result<MutexGuard<'_, ()>, String> {
        self.write_lock
            .lock()
            .map_err(|error| format!("Automation write lock is poisoned: {error}"))
    }
}

/// 定义 revision：解析后规范化 JSON 的 sha256。字段顺序由结构体固定，因此
/// 手工改写的文件只要语义相同，revision 就相同。
pub fn definition_revision(definition: &AutomationDefinition) -> String {
    let bytes = serde_json::to_vec(definition)
        .expect("automation definitions only contain JSON-serializable values");
    let digest = Sha256::digest(bytes);
    format!("sha256:{}", pipi_protocol::text::hex(&digest))
}

/// 生成运行 id：`{millis}-{8hex}`（与论坛 id 同形，排序友好且路径安全）。
pub fn new_run_id() -> String {
    pipi_protocol::timestamped_id()
}

/// 截断步骤输出到 [`MAX_STEP_OUTPUT_BYTES`]，保留 UTF-8 边界。
pub fn truncate_output(text: &str) -> String {
    truncate(text, MAX_STEP_OUTPUT_BYTES)
}

/// 截断错误文本（4 KiB），保留 UTF-8 边界。
pub fn truncate_error(text: &str) -> String {
    truncate(text, MAX_ERROR_BYTES)
}

fn truncate(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut truncated = pipi_protocol::text::truncate_at_char_boundary(
        text,
        max_bytes.saturating_sub(TRUNCATION_SUFFIX.len()),
    )
    .to_string();
    truncated.push_str(TRUNCATION_SUFFIX);
    truncated
}

fn read_limited(path: &Path, max_bytes: usize, label: &str) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path)
        .map_err(|error| format!("Cannot read {label} {}: {error}", path.display()))?;
    if metadata.len() > max_bytes as u64 {
        return Err(format!(
            "{label} {} exceeds {max_bytes} bytes",
            path.display()
        ));
    }
    let bytes = fs::read(path)
        .map_err(|error| format!("Cannot read {label} {}: {error}", path.display()))?;
    if bytes.len() > max_bytes {
        return Err(format!(
            "{label} {} exceeds {max_bytes} bytes",
            path.display()
        ));
    }
    Ok(bytes)
}

/// 运行记录文件，按文件名（毫秒时间戳）倒序。
fn run_files(runs_dir: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let entries = fs::read_dir(runs_dir)
        .map_err(|error| format!("Cannot read runs directory {}: {error}", runs_dir.display()))?;
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("Cannot enumerate runs: {error}"))?;
        let is_file = entry
            .file_type()
            .map(|kind| kind.is_file())
            .unwrap_or(false);
        if !is_file {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        files.push((entry.file_name().to_string_lossy().into_owned(), path));
    }
    files.sort_by(|left, right| right.0.cmp(&left.0));
    Ok(files)
}

fn read_run_metadata(runs_dir: &Path) -> Result<Vec<(u64, String, PathBuf)>, String> {
    let mut runs = Vec::new();
    for (_, path) in run_files(runs_dir)? {
        let Ok(bytes) = read_limited(&path, MAX_RUN_BYTES, "automation run") else {
            continue;
        };
        let Ok(run) = serde_json::from_slice::<AutomationRun>(&bytes) else {
            continue;
        };
        runs.push((run.started_at_ms, run.id, path));
    }
    Ok(runs)
}

fn format_errors(id: &str, errors: &[ValidationError]) -> String {
    let details = errors
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("; ");
    format!("Invalid automation \"{id}\": {details}")
}

fn conflict_message(id: &str, expected: &str, actual: &str) -> String {
    format!("Revision conflict for automation \"{id}\": expected {expected}, actual {actual}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipi_protocol::automation::{
        AUTOMATION_VERSION, AutomationStep, AutomationTrigger, NotifyOn, StepKind,
    };

    fn definition(name: &str) -> AutomationDefinition {
        AutomationDefinition {
            version: AUTOMATION_VERSION,
            id: "daily-deps".into(),
            name: name.into(),
            enabled: true,
            trigger: AutomationTrigger::manual(),
            steps: vec![AutomationStep {
                id: "check".into(),
                kind: StepKind::Agent,
                name: "检查".into(),
                prompt: Some("check".into()),
                command: None,
                timeout_seconds: 600,
                continue_on_error: false,
                max_subagents: None,
            }],
            notify_on: NotifyOn::Failure,
        }
    }

    #[test]
    fn revision_is_stable_and_changes_with_content() {
        let first = definition("A");
        let second = definition("B");
        assert_eq!(definition_revision(&first), definition_revision(&first));
        assert_ne!(definition_revision(&first), definition_revision(&second));
        assert!(definition_revision(&first).starts_with("sha256:"));
        assert_eq!(definition_revision(&first).len(), 7 + 64);
    }

    #[test]
    fn truncation_respects_utf8_boundaries_and_reports_it() {
        let text = "中".repeat(MAX_STEP_OUTPUT_BYTES);
        let truncated = truncate_output(&text);
        assert!(truncated.len() <= MAX_STEP_OUTPUT_BYTES);
        assert!(truncated.ends_with(TRUNCATION_SUFFIX));
        assert!(truncated.is_char_boundary(truncated.len()));
        assert_eq!(truncate_output("short"), "short");
    }

    #[test]
    fn error_truncation_has_its_own_limit() {
        let text = "x".repeat(MAX_ERROR_BYTES + 10);
        let truncated = truncate_error(&text);
        assert!(truncated.len() <= MAX_ERROR_BYTES);
        assert!(truncated.ends_with(TRUNCATION_SUFFIX));
    }

    #[test]
    fn run_ids_are_sortable_and_path_safe() {
        let id = new_run_id();
        assert!(is_valid_id(&id));
        assert!(id.len() <= 64);
    }
}
