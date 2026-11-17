//! Git projection and local operations for the user-selected workspace.

use serde::{Deserialize, Serialize};

use super::paths::{relative, resolve, root};

mod actions;
mod command;
mod diff;
mod filters;
mod history;
mod hunks;
mod repository;
mod status;

pub use actions::{WorkspaceGitOperation, git_action};
pub use diff::{diff, diff_with_mode};
pub use history::{WorkspaceGitCommit, WorkspaceGitCommitFile, commit_diff, commit_files, history};
pub use status::changes;

use command::git;
use repository::{discover_repositories, repository};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRepoInfo {
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub branches: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChange {
    pub path: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    /// 增删行数：相对 HEAD 的净变更，未跟踪文件按全文行数计新增。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub additions: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deletions: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChanges {
    pub workspace: String,
    pub is_repo: bool,
    pub files: Vec<WorkspaceChange>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub repositories: Vec<WorkspaceRepoInfo>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDiff {
    pub path: String,
    pub base: String,
    pub patch: String,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hunk_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository_path: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceDiffMode {
    #[default]
    Combined,
    Staged,
    Working,
    Untracked,
}

#[cfg(test)]
#[allow(clippy::await_holding_lock)]
mod tests {
    use super::*;
    use std::path::Path;

    fn run(dir: &Path, args: &[&str]) {
        assert!(
            std::process::Command::new("git")
                .current_dir(dir)
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
    }

    #[tokio::test]
    async fn git_reads_never_execute_repository_filters_or_fsmonitor() {
        let _guard = pipi_test_support::HOME_LOCK.lock().unwrap();
        let dir = pipi_test_support::temp_dir("preview-git");
        run(&dir, &["init"]);
        run(&dir, &["config", "user.name", "test"]);
        run(&dir, &["config", "user.email", "test@example.invalid"]);
        std::fs::write(dir.join("a.txt"), "before\n").unwrap();
        run(&dir, &["add", "a.txt"]);
        run(&dir, &["commit", "-m", "initial"]);
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil diff=evil\n").unwrap();
        run(
            &dir,
            &["config", "filter.evil.clean", "touch FILTER_EXECUTED; cat"],
        );
        run(
            &dir,
            &[
                "config",
                "filter.evil.process",
                "touch PROCESS_EXECUTED; cat",
            ],
        );
        run(
            &dir,
            &["config", "core.fsmonitor", "touch FSMONITOR_EXECUTED"],
        );
        std::fs::write(dir.join("a.txt"), "after\n").unwrap();
        let repo = repository(&dir).await.unwrap().unwrap();
        let result = git(
            &dir,
            &repo.overrides,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                "--",
                "a.txt",
            ],
        )
        .await
        .unwrap();
        assert!(String::from_utf8(result).unwrap().contains("+after"));
        for marker in ["FILTER_EXECUTED", "PROCESS_EXECUTED", "FSMONITOR_EXECUTED"] {
            assert!(!dir.join(marker).exists());
        }
    }

    #[tokio::test]
    async fn pipi_toml_declares_sub_repositories_and_diffs_correctly() {
        let _guard = pipi_test_support::HOME_LOCK.lock().unwrap();
        let workspace = pipi_test_support::temp_dir("multi-repo-workspace");

        // 根目录不是 git 仓库，但有两个子仓库 sub1 和 sub2
        let sub1 = workspace.join("sub1");
        let sub2 = workspace.join("packages").join("sub2");
        std::fs::create_dir_all(&sub1).unwrap();
        std::fs::create_dir_all(&sub2).unwrap();

        run(&sub1, &["init", "-b", "main"]);
        run(&sub1, &["config", "user.name", "test"]);
        run(&sub1, &["config", "user.email", "test@example.invalid"]);
        std::fs::write(sub1.join("file1.txt"), "hello sub1\n").unwrap();
        run(&sub1, &["add", "file1.txt"]);
        run(&sub1, &["commit", "-m", "init sub1"]);
        std::fs::write(sub1.join("file1.txt"), "modified sub1\n").unwrap();

        run(&sub2, &["init", "-b", "feature-x"]);
        run(&sub2, &["config", "user.name", "test"]);
        run(&sub2, &["config", "user.email", "test@example.invalid"]);
        std::fs::write(sub2.join("file2.txt"), "hello sub2\n").unwrap();
        run(&sub2, &["add", "file2.txt"]);
        run(&sub2, &["commit", "-m", "init sub2"]);
        std::fs::write(sub2.join("new_file.txt"), "new file in sub2\n").unwrap();

        // 写 pipi.toml 声明这两个仓库
        let pipi_toml_content = r#"
[git]
repositories = [
    { path = "sub1", name = "SubRepo 1" },
    { path = "packages/sub2", name = "SubRepo 2" },
]
"#;
        std::fs::write(workspace.join("pipi.toml"), pipi_toml_content).unwrap();

        let changes_res = changes(workspace.to_str().unwrap()).await.unwrap();
        assert!(changes_res.is_repo);
        assert_eq!(changes_res.repositories.len(), 2);
        assert_eq!(changes_res.repositories[0].name, "SubRepo 1");
        assert_eq!(changes_res.repositories[0].path, "sub1");
        assert_eq!(changes_res.repositories[0].branch.as_deref(), Some("main"));

        assert_eq!(changes_res.repositories[1].name, "SubRepo 2");
        assert_eq!(changes_res.repositories[1].path, "packages/sub2");
        assert_eq!(
            changes_res.repositories[1].branch.as_deref(),
            Some("feature-x")
        );

        // 验证文件改动被正确归类并包含仓库信息
        let file1_change = changes_res
            .files
            .iter()
            .find(|f| f.path == "sub1/file1.txt")
            .expect("sub1/file1.txt");
        assert_eq!(file1_change.repository.as_deref(), Some("SubRepo 1"));

        let file2_change = changes_res
            .files
            .iter()
            .find(|f| f.path == "packages/sub2/new_file.txt")
            .expect("sub2 new file");
        assert_eq!(file2_change.repository.as_deref(), Some("SubRepo 2"));

        // 测试 diff 对两个子仓库分别正确工作
        let diff1 = diff(workspace.to_str().unwrap(), "sub1/file1.txt")
            .await
            .unwrap();
        assert_eq!(diff1.path, "sub1/file1.txt");
        assert!(diff1.patch.contains("-hello sub1"));
        assert!(diff1.patch.contains("+modified sub1"));

        let diff2 = diff(workspace.to_str().unwrap(), "packages/sub2/new_file.txt")
            .await
            .unwrap();
        assert_eq!(diff2.path, "packages/sub2/new_file.txt");
        assert_eq!(diff2.base, "untracked");
        assert!(diff2.patch.contains("+new file in sub2"));
    }

    #[tokio::test]
    async fn pipi_toml_rejects_escaping_repositories() {
        let _guard = pipi_test_support::HOME_LOCK.lock().unwrap();
        let workspace = pipi_test_support::temp_dir("safe-workspace");
        let outside = pipi_test_support::temp_dir("outside-repo");
        run(&outside, &["init"]);

        // pipi.toml 尝试穿越出工作区
        let pipi_toml_content = r#"
[git]
repositories = [
    "../outside-repo",
]
"#;
        std::fs::write(workspace.join("pipi.toml"), pipi_toml_content).unwrap();

        let changes_res = changes(workspace.to_str().unwrap()).await.unwrap();
        assert!(!changes_res.is_repo);
        assert!(changes_res.repositories.is_empty());
        assert!(changes_res.files.is_empty());
    }
}
