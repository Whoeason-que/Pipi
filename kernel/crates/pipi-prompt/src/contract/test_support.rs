//! av 单元测试共享夹具。
//!
//! 由 `lib.rs` 以 `#[cfg(test)] mod test_support;` 声明（默认路径 `src/test_support.rs`）
//! 声明；测试文件通过 `use crate::contract::test_support::...;` 引用。
//! 临时目录统一走 `pipi_test_support::temp_dir(prefix)`，调用方自行清理。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;

use crate::contract::discovery::{Layer, LayerKind};
use crate::contract::schema::AgentToml;

/// 隔离的 `AV_HOME` 守卫：安装 / 同步类测试会改 `AV_HOME`（进程级环境变量）。
///
/// 锁必须用 [`pipi_test_support::HOME_LOCK`] —— 同一个测试二进制里还有 Agent
/// 注册表等用例在改 `HOME`，各自持锁就会互相踩踏（合并成 pipi-prompt 后曾因此
/// 偶发失败）。
pub(crate) struct AvHomeGuard {
    previous: Option<String>,
    _lock: MutexGuard<'static, ()>,
}

impl AvHomeGuard {
    pub(crate) fn set(dir: &Path) -> Self {
        let lock = pipi_test_support::HOME_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let previous = std::env::var("AV_HOME").ok();
        pipi_test_support::set_env_var("AV_HOME", dir);
        Self {
            previous,
            _lock: lock,
        }
    }
}

impl Drop for AvHomeGuard {
    fn drop(&mut self) {
        // SAFETY: `_lock` 在 drop 体之后才释放，此处仍持 HOME_LOCK
        match &self.previous {
            Some(value) => pipi_test_support::set_env_var("AV_HOME", value),
            None => pipi_test_support::remove_env_var("AV_HOME"),
        }
    }
}

/// 隔离的 `AV_HOME` 临时目录 + 守卫（调用方自行清理目录）。
pub(crate) fn setup_av_home(label: &str) -> (PathBuf, AvHomeGuard) {
    let home = pipi_test_support::temp_dir(&format!("av-install-{label}"));
    let guard = AvHomeGuard::set(&home);
    (home, guard)
}

/// 构造一个通过校验的契约层（label 同时作为 path）。
///
/// 默认按**项目层**构造（测试里的 label 多为 `agent.toml` / `agent.local.toml`
/// 这类项目层文件）；需要 Agent 层的层专属语义时用 [`agent_layer`]。
pub(crate) fn layer(label: &str, text: &str) -> Layer {
    layer_of_kind(label, text, LayerKind::Project)
}

/// 构造一个 Agent 定义目录的契约层（`~/.pipi/agents/<name>/agent.toml`）。
pub(crate) fn agent_layer(label: &str, text: &str) -> Layer {
    layer_of_kind(label, text, LayerKind::Agent)
}

pub(crate) fn layer_of_kind(label: &str, text: &str, kind: LayerKind) -> Layer {
    let config: AgentToml = toml::from_str(text).unwrap();
    config.validate().unwrap();
    Layer {
        kind,
        label: label.to_string(),
        path: PathBuf::from(label),
        config,
    }
}

/// 写一个带 frontmatter 的技能目录（`<dir>/<name>/SKILL.md`），返回技能目录。
pub(crate) fn write_skill(dir: &Path, name: &str, body: &str) -> PathBuf {
    let skill = dir.join(name);
    fs::create_dir_all(&skill).unwrap();
    fs::write(
        skill.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: {name} skill\n---\n{body}"),
    )
    .unwrap();
    skill
}

/// 安装管线测试用的静默日志回调。
pub(crate) fn noop_log() -> impl FnMut(String) {
    |_| {}
}

/// 建一个本地 git 仓库（含 `skills/pdf`、tag `v1`），返回 (仓库路径, HEAD commit)。
///
/// 统一了 install 与 sources 两份夹具：环境变量取并集（author/committer +
/// `GIT_TERMINAL_PROMPT=0` + `GIT_LFS_SKIP_SMUDGE=1`），返回值取 sources 版
/// （调用方需要 HEAD 修订）。
pub(crate) fn make_repo(label: &str) -> (PathBuf, String) {
    let repo = pipi_test_support::temp_dir(&format!("av-{label}"));
    let run = |args: &[&str]| -> String {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(&repo)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_LFS_SKIP_SMUDGE", "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    };
    run(&["init", "--quiet"]);
    write_skill(&repo.join("skills"), "pdf", "v1");
    run(&["add", "-A"]);
    run(&["commit", "--quiet", "-m", "init"]);
    run(&["tag", "v1"]);
    let head = run(&["rev-parse", "HEAD"]);
    (repo, head.trim().to_string())
}
