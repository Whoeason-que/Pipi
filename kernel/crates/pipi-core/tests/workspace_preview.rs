//! 走公开命令入口验证路径边界、普通/未出生仓库、删除/特殊文件名与子工作区。
#![allow(clippy::await_holding_lock)] // HOME_LOCK 必须覆盖整个异步测试
use std::{ffi::OsString, path::Path};

use pipi_core::commands::{
    self, ListWorkspaceFilesArgs, PreviewWorkspaceFileArgs, WorkspaceChangesArgs, WorkspaceDiffArgs,
};
use pipi_test_support::{HOME_LOCK, remove_env_var, set_env_var, temp_dir};

struct Environment(Vec<(&'static str, Option<OsString>)>);
impl Environment {
    fn isolated(home: &Path) -> Self {
        let saved = ["HOME", "PIPI_HOME", "AV_HOME"]
            .into_iter()
            .map(|key| (key, std::env::var_os(key)))
            .collect();
        set_env_var("HOME", home);
        set_env_var("PIPI_HOME", home.join(".pipi"));
        set_env_var("AV_HOME", home.join(".av"));
        Self(saved)
    }
}
impl Drop for Environment {
    fn drop(&mut self) {
        for (key, value) in &self.0 {
            match value {
                Some(value) => set_env_var(key, value),
                None => remove_env_var(key),
            }
        }
    }
}
fn git(root: &Path, args: &[&str]) {
    git_output(root, args);
}

fn git_output(root: &Path, args: &[&str]) -> Vec<u8> {
    let output = std::process::Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}
async fn patch(path: &str) -> pipi_core::workspace::WorkspaceDiff {
    commands::workspace_diff(WorkspaceDiffArgs {
        agent_name: "preview".into(),
        path: path.into(),
        mode: None,
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn workspace_commands_cover_file_preview_and_git_lifecycle_without_changing_files() {
    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-command-home");
    let _env = Environment::isolated(&home);
    let root = home.join("project");
    std::fs::create_dir_all(&root).unwrap();
    pipi_prompt::agents::create_agent(
        "preview",
        "test",
        Some(root.to_str().unwrap()),
        None,
        None,
        None,
    )
    .unwrap();
    std::fs::write(root.join("中文 file.txt"), "original\n").unwrap();
    let listing = commands::list_workspace_files(ListWorkspaceFilesArgs {
        agent_name: "preview".into(),
        path: "".into(),
    })
    .await
    .unwrap();
    assert!(
        listing
            .entries
            .iter()
            .any(|item| item.path == "中文 file.txt")
    );
    let direct_listing = commands::list_workspace_files(ListWorkspaceFilesArgs {
        agent_name: root.to_str().unwrap().into(),
        path: "".into(),
    })
    .await
    .unwrap();
    assert!(
        direct_listing
            .entries
            .iter()
            .any(|item| item.path == "中文 file.txt")
    );
    let file = commands::preview_workspace_file(PreviewWorkspaceFileArgs {
        agent_name: "preview".into(),
        path: "中文 file.txt".into(),
    })
    .await
    .unwrap();
    assert_eq!(file.content.as_deref(), Some("original\n"));
    assert_eq!(file.version.len(), 64);
    for path in ["../outside", ".git/config", "/etc/passwd"] {
        assert!(
            commands::preview_workspace_file(PreviewWorkspaceFileArgs {
                agent_name: "preview".into(),
                path: path.into()
            })
            .await
            .is_err()
        );
        assert!(
            commands::workspace_diff(WorkspaceDiffArgs {
                agent_name: "preview".into(),
                path: path.into(),
                mode: None,
            })
            .await
            .is_err()
        );
    }
    assert!(
        !commands::workspace_changes(WorkspaceChangesArgs {
            agent_name: "preview".into()
        })
        .await
        .unwrap()
        .is_repo
    );
    git(&root, &["init"]);
    git(&root, &["config", "user.name", "test"]);
    git(&root, &["config", "user.email", "test@example.invalid"]);
    assert_eq!(patch("中文 file.txt").await.base, "untracked");
    git(&root, &["add", "中文 file.txt"]);
    assert!(patch("中文 file.txt").await.patch.contains("+original"));
    git(&root, &["commit", "-m", "initial"]);
    std::fs::write(root.join("中文 file.txt"), "staged\n").unwrap();
    git(&root, &["add", "中文 file.txt"]);
    std::fs::write(root.join("中文 file.txt"), "current\n").unwrap();
    let diff = patch("中文 file.txt").await;
    assert_eq!(diff.base, "HEAD");
    assert!(diff.patch.contains("-original"));
    assert!(diff.patch.contains("+current"));
    assert!(!diff.patch.contains("+staged"));
    std::fs::write(root.join("--odd\nfile.txt"), "new\n").unwrap();
    std::fs::remove_file(root.join("中文 file.txt")).unwrap();
    let changes = commands::workspace_changes(WorkspaceChangesArgs {
        agent_name: "preview".into(),
    })
    .await
    .unwrap();
    assert!(
        changes
            .files
            .iter()
            .any(|item| item.path == "--odd\nfile.txt")
    );
    assert!(
        changes
            .files
            .iter()
            .any(|item| item.path == "中文 file.txt" && item.status.contains('D'))
    );
    // 行数：未跟踪文件按全文行数计新增，删除文件按 HEAD → 工作区计删除。
    assert_eq!(
        changes
            .files
            .iter()
            .find(|item| item.path == "--odd\nfile.txt")
            .and_then(|item| item.additions),
        Some(1)
    );
    assert_eq!(
        changes
            .files
            .iter()
            .find(|item| item.path == "中文 file.txt")
            .and_then(|item| item.deletions),
        Some(1)
    );
    assert!(patch("中文 file.txt").await.patch.contains("-original"));
    assert!(patch("--odd\nfile.txt").await.patch.contains("+new"));
    // Agent 指向子目录时，不能把父仓库其余文件列进来。
    std::fs::create_dir(root.join("nested")).unwrap();
    std::fs::write(root.join("nested/inside.txt"), "inside\n").unwrap();
    let mut def = pipi_prompt::agents::load_agent("preview").unwrap();
    def.workspace = Some(root.join("nested").to_string_lossy().into_owned());
    pipi_prompt::agents::save_agent(&def).unwrap();
    let changes = commands::workspace_changes(WorkspaceChangesArgs {
        agent_name: "preview".into(),
    })
    .await
    .unwrap();
    assert_eq!(changes.files.len(), 1);
    assert_eq!(changes.files[0].path, "inside.txt");
    assert_eq!(changes.files[0].additions, Some(1));
    assert_eq!(
        std::fs::read_to_string(root.join("--odd\nfile.txt")).unwrap(),
        "new\n"
    );
    std::fs::remove_dir_all(&home).unwrap();
}

#[tokio::test]
async fn file_actions_check_versions_and_protect_workspace_boundaries() {
    use pipi_core::{
        commands::{FindWorkspaceFilesArgs, WorkspaceFileActionArgs},
        workspace::WorkspaceFileOperation::*,
    };

    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-file-actions");
    let _env = Environment::isolated(&home);
    let root = home.join("project");
    std::fs::create_dir(&root).unwrap();
    let agent_name = root.to_str().unwrap();
    let apply = |path: &str, operation| {
        commands::workspace_file_action(WorkspaceFileActionArgs {
            agent_name: agent_name.into(),
            path: path.into(),
            operation,
        })
    };
    apply("src", CreateFolder).await.unwrap();
    apply("src/app.ts", CreateFile).await.unwrap();
    let original = commands::preview_workspace_file(PreviewWorkspaceFileArgs {
        agent_name: agent_name.into(),
        path: "src/app.ts".into(),
    })
    .await
    .unwrap();
    let saved = apply(
        "src/app.ts",
        Save {
            content: "export const app = 1;\n".into(),
            version: original.version.clone(),
        },
    )
    .await
    .unwrap()
    .unwrap();
    assert_ne!(saved.version, original.version);
    assert!(
        apply(
            "src/app.ts",
            Save {
                content: "stale".into(),
                version: original.version
            }
        )
        .await
        .is_err()
    );
    assert!(apply("src/app.ts", CreateFile).await.is_err());
    assert!(apply("../escape", CreateFile).await.is_err());
    assert!(apply(".git/config", CreateFile).await.is_err());
    apply(
        "src/app.ts",
        Rename {
            destination: "src/application.ts".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        commands::find_workspace_files(FindWorkspaceFilesArgs {
            agent_name: agent_name.into(),
            query: "applts".into(),
        })
        .await
        .unwrap(),
        vec!["src/application.ts"]
    );
    apply(
        "src",
        Copy {
            destination: "copy".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join("copy/application.ts")).unwrap(),
        saved.content.unwrap()
    );
    apply("copy", Delete).await.unwrap();
    assert!(!root.join("copy").exists());
    std::fs::create_dir(root.join("src/.git")).unwrap();
    assert!(apply("src", Delete).await.is_err());
    assert!(root.join("src/.git").is_dir());
    std::fs::remove_dir_all(&home).unwrap();
}

#[tokio::test]
async fn git_actions_preserve_separate_index_and_working_versions() {
    use pipi_core::{
        commands::WorkspaceGitActionArgs,
        workspace::{WorkspaceDiffMode, WorkspaceGitOperation::*},
    };

    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-git-actions");
    let _env = Environment::isolated(&home);
    let root = home.join("project");
    std::fs::create_dir(&root).unwrap();
    let agent_name = root.to_str().unwrap();
    let apply = |operation| {
        commands::workspace_git_action(WorkspaceGitActionArgs {
            agent_name: agent_name.into(),
            repository: String::new(),
            operation,
        })
    };
    apply(Init).await.unwrap();
    git(&root, &["config", "user.name", "Fixture"]);
    git(&root, &["config", "user.email", "fixture@example.invalid"]);
    let name = "memory [spec].txt";
    let file = root.join(name);
    let paths = vec![name.to_owned()];
    std::fs::write(&file, "untracked\n").unwrap();
    let diff = |mode| {
        commands::workspace_diff(WorkspaceDiffArgs {
            agent_name: agent_name.into(),
            path: name.into(),
            mode: Some(mode),
        })
    };

    assert!(
        diff(WorkspaceDiffMode::Untracked)
            .await
            .unwrap()
            .patch
            .contains("+untracked")
    );
    apply(Stage {
        paths: paths.clone(),
    })
    .await
    .unwrap();
    assert_eq!(
        diff(WorkspaceDiffMode::Staged).await.unwrap().base,
        "Empty tree"
    );
    apply(Unstage {
        paths: paths.clone(),
    })
    .await
    .unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "untracked\n");
    apply(Stage {
        paths: paths.clone(),
    })
    .await
    .unwrap();
    let hooks = root.join(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    std::fs::write(
        hooks.join("pre-commit"),
        "#!/bin/sh\necho unexpected > HOOK_RAN\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            hooks.join("pre-commit"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    apply(Commit {
        message: "Initial snapshot".into(),
    })
    .await
    .unwrap();
    assert!(!root.join("HOOK_RAN").exists());

    std::fs::write(&file, "staged\n").unwrap();
    apply(Stage {
        paths: paths.clone(),
    })
    .await
    .unwrap();
    std::fs::write(&file, "working\n").unwrap();
    let staged = diff(WorkspaceDiffMode::Staged).await.unwrap();
    assert_eq!(staged.base, "HEAD");
    assert!(staged.patch.contains("+staged") && !staged.patch.contains("+working"));
    let working = diff(WorkspaceDiffMode::Working).await.unwrap();
    assert_eq!(working.base, "Index");
    assert!(working.patch.contains("-staged") && working.patch.contains("+working"));
    apply(Discard {
        path: name.into(),
        untracked: false,
    })
    .await
    .unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "staged\n");
    std::fs::write(&file, "keep outside the commit\n").unwrap();
    apply(Commit {
        message: "Commit only the index".into(),
    })
    .await
    .unwrap();
    assert!(
        diff(WorkspaceDiffMode::Staged)
            .await
            .unwrap()
            .patch
            .is_empty()
    );
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        "keep outside the commit\n"
    );
    let status = commands::workspace_changes(WorkspaceChangesArgs {
        agent_name: agent_name.into(),
    })
    .await
    .unwrap();
    let original_branch = status.repositories[0].branch.clone().unwrap();
    apply(CreateBranch {
        name: "test-branch".into(),
    })
    .await
    .unwrap();
    apply(SwitchBranch {
        name: original_branch.clone(),
    })
    .await
    .unwrap();
    let status = commands::workspace_changes(WorkspaceChangesArgs {
        agent_name: agent_name.into(),
    })
    .await
    .unwrap();
    assert_eq!(
        status.repositories[0].branch.as_deref(),
        Some(original_branch.as_str())
    );
    assert!(
        status.repositories[0]
            .branches
            .iter()
            .any(|name| name == "test-branch")
    );
    std::fs::remove_dir_all(&home).unwrap();
}

#[tokio::test]
async fn git_writes_validate_gitfiles_but_allow_linked_worktrees() {
    use pipi_core::{commands::WorkspaceGitActionArgs, workspace::WorkspaceGitOperation::*};

    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-git-metadata");
    let _env = Environment::isolated(&home);
    let original = home.join("original");
    let foreign = home.join("foreign");
    let linked = home.join("linked");
    std::fs::create_dir(&original).unwrap();
    std::fs::create_dir(&foreign).unwrap();
    git(&original, &["init", "--initial-branch=main"]);
    git(&original, &["config", "user.name", "Fixture"]);
    git(
        &original,
        &["config", "user.email", "fixture@example.invalid"],
    );
    std::fs::write(original.join("file.txt"), "original\n").unwrap();
    git(&original, &["add", "file.txt"]);
    git(&original, &["commit", "-m", "Initial"]);
    git(
        &original,
        &["worktree", "add", "-b", "linked", linked.to_str().unwrap()],
    );

    let stage = |workspace: &Path| {
        commands::workspace_git_action(WorkspaceGitActionArgs {
            agent_name: workspace.to_str().unwrap().into(),
            repository: String::new(),
            operation: Stage {
                paths: vec!["file.txt".into()],
            },
        })
    };
    std::fs::write(foreign.join("file.txt"), "wrong worktree\n").unwrap();
    std::fs::write(
        foreign.join(".git"),
        format!("gitdir: {}\n", original.join(".git").display()),
    )
    .unwrap();
    assert!(stage(&foreign).await.unwrap_err().contains("Git metadata"));
    assert_eq!(git_output(&original, &["show", ":file.txt"]), b"original\n");

    // Point the foreign worktree at a real linked-worktree admin directory.
    // Only the registered worktree may write that index.
    std::fs::copy(linked.join(".git"), foreign.join(".git")).unwrap();
    assert!(stage(&foreign).await.unwrap_err().contains("Git metadata"));
    assert_eq!(git_output(&linked, &["show", ":file.txt"]), b"original\n");

    std::fs::remove_file(foreign.join(".git")).unwrap();
    git(&foreign, &["init", "--initial-branch=main"]);
    std::fs::write(
        foreign.join(".git/commondir"),
        format!("{}\n", original.join(".git").display()),
    )
    .unwrap();
    assert!(stage(&foreign).await.unwrap_err().contains("Git metadata"));

    std::fs::write(linked.join("file.txt"), "linked edit\n").unwrap();
    stage(&linked).await.unwrap();
    assert_eq!(
        git_output(&linked, &["show", ":file.txt"]),
        b"linked edit\n"
    );
    commands::workspace_git_action(WorkspaceGitActionArgs {
        agent_name: linked.to_str().unwrap().into(),
        repository: String::new(),
        operation: Commit {
            message: "Commit from linked worktree".into(),
        },
    })
    .await
    .unwrap();
    assert_eq!(
        git_output(&original, &["show", "linked:file.txt"]),
        b"linked edit\n"
    );
    assert_eq!(git_output(&original, &["show", ":file.txt"]), b"original\n");
    std::fs::remove_dir_all(home).unwrap();
}

#[tokio::test]
async fn git_writes_stop_before_bypassing_a_configured_filter() {
    use pipi_core::{
        commands::WorkspaceGitActionArgs,
        workspace::{WorkspaceDiffMode, WorkspaceGitOperation::*},
    };

    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-git-filters");
    let _env = Environment::isolated(&home);
    let root = home.join("project");
    std::fs::create_dir(&root).unwrap();
    git(&root, &["init", "--initial-branch=main"]);
    git(&root, &["config", "user.name", "Fixture"]);
    git(&root, &["config", "user.email", "fixture@example.invalid"]);
    let filtered = root.join("file.data");
    let plain = root.join("plain.txt");
    let attributes = root.join(".gitattributes");
    let rule = "*.data filter=fixture\n";
    std::fs::write(&filtered, "original\n").unwrap();
    std::fs::write(&plain, "original\n").unwrap();
    git(&root, &["add", "file.data", "plain.txt"]);
    git(&root, &["commit", "-m", "Initial"]);
    git(&root, &["switch", "-c", "filtered"]);
    std::fs::write(&attributes, rule).unwrap();
    std::fs::write(&filtered, "branch contents\n").unwrap();
    std::fs::write(&plain, "branch contents\n").unwrap();
    git(&root, &["add", ".gitattributes", "file.data", "plain.txt"]);
    git(&root, &["commit", "-m", "Introduce filter"]);
    git(&root, &["switch", "main"]);
    for setting in ["filter.fixture.clean", "filter.fixture.smudge"] {
        git(&root, &["config", setting, "touch FILTER_EXECUTED; cat"]);
    }
    git(&root, &["config", "filter.fixture.required", "true"]);

    let apply = |operation| {
        commands::workspace_git_action(WorkspaceGitActionArgs {
            agent_name: root.to_str().unwrap().into(),
            repository: String::new(),
            operation,
        })
    };
    let error = apply(SwitchBranch {
        name: "filtered".into(),
    })
    .await
    .unwrap_err();
    assert!(error.contains("Use an external Git tool"), "{error}");
    assert_eq!(git_output(&root, &["branch", "--show-current"]), b"main\n");
    assert_eq!(std::fs::read_to_string(&plain).unwrap(), "original\n");
    assert!(!attributes.exists());

    std::fs::write(&attributes, rule).unwrap();
    std::fs::write(&filtered, "working content\n").unwrap();
    std::fs::write(&plain, "unfiltered edit\n").unwrap();
    for required in ["true", "false"] {
        git(&root, &["config", "filter.fixture.required", required]);
        let error = apply(Stage {
            paths: vec!["plain.txt".into(), "file.data".into()],
        })
        .await
        .unwrap_err();
        assert!(error.contains("Git filter \"fixture\""), "{error}");
        assert_eq!(git_output(&root, &["show", ":file.data"]), b"original\n");
        assert_eq!(git_output(&root, &["show", ":plain.txt"]), b"original\n");
    }
    let diff = commands::workspace_diff(WorkspaceDiffArgs {
        agent_name: root.to_str().unwrap().into(),
        path: "file.data".into(),
        mode: Some(WorkspaceDiffMode::Working),
    })
    .await
    .unwrap();
    let error = apply(StageHunk {
        path: "file.data".into(),
        hunk: 0,
        version: diff.hunk_version.unwrap(),
    })
    .await
    .unwrap_err();
    assert!(error.contains("Git filter \"fixture\""), "{error}");
    let error = apply(Discard {
        path: "file.data".into(),
        untracked: false,
    })
    .await
    .unwrap_err();
    assert!(error.contains("Git filter \"fixture\""), "{error}");
    assert_eq!(
        std::fs::read_to_string(&filtered).unwrap(),
        "working content\n"
    );

    apply(Stage {
        paths: vec!["plain.txt".into()],
    })
    .await
    .unwrap();
    assert_eq!(
        git_output(&root, &["show", ":plain.txt"]),
        b"unfiltered edit\n"
    );
    std::fs::remove_file(filtered).unwrap();
    apply(Stage {
        paths: vec!["file.data".into()],
    })
    .await
    .unwrap();
    assert!(git_output(&root, &["ls-files", "--", "file.data"]).is_empty());
    assert!(!root.join("FILTER_EXECUTED").exists());
    std::fs::remove_dir_all(home).unwrap();
}

#[tokio::test]
async fn staging_and_unstaging_one_hunk_preserves_the_other_hunk_and_worktree() {
    use pipi_core::{
        commands::WorkspaceGitActionArgs,
        workspace::{WorkspaceDiffMode, WorkspaceGitOperation::*},
    };
    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-git-hunks");
    let _env = Environment::isolated(&home);
    let root = home.join("project");
    std::fs::create_dir(&root).unwrap();
    let agent = root.to_str().unwrap();
    let name = "file with spaces.txt";
    let file = root.join(name);
    let apply = |operation| {
        commands::workspace_git_action(WorkspaceGitActionArgs {
            agent_name: agent.into(),
            repository: String::new(),
            operation,
        })
    };
    let diff = |mode| {
        commands::workspace_diff(WorkspaceDiffArgs {
            agent_name: agent.into(),
            path: name.into(),
            mode: Some(mode),
        })
    };
    apply(Init).await.unwrap();
    git(&root, &["config", "user.name", "Fixture"]);
    git(&root, &["config", "user.email", "fixture@example.invalid"]);
    let original = (1..=40)
        .map(|line| format!("line {line:02}\n"))
        .collect::<String>();
    std::fs::write(&file, &original).unwrap();
    apply(Stage {
        paths: vec![name.into()],
    })
    .await
    .unwrap();
    apply(Commit {
        message: "Initial".into(),
    })
    .await
    .unwrap();
    let working = original
        .replace("line 02\n", "first\nextra\n")
        .replace("line 35\n", "last\n");
    std::fs::write(&file, &working).unwrap();

    let patch = diff(WorkspaceDiffMode::Working).await.unwrap();
    assert_eq!(patch.repository_path.as_deref(), Some(""));
    let version = patch.hunk_version.unwrap();
    assert!(
        apply(StageHunk {
            path: name.into(),
            hunk: 100,
            version: version.clone()
        })
        .await
        .is_err()
    );
    apply(StageHunk {
        path: name.into(),
        hunk: 1,
        version: version.clone(),
    })
    .await
    .unwrap();
    let staged = diff(WorkspaceDiffMode::Staged).await.unwrap();
    assert!(staged.patch.contains("+last") && !staged.patch.contains("+extra"));
    assert!(
        diff(WorkspaceDiffMode::Working)
            .await
            .unwrap()
            .patch
            .contains("+extra")
    );
    assert!(
        apply(StageHunk {
            path: name.into(),
            hunk: 0,
            version
        })
        .await
        .is_err()
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), working);
    apply(UnstageHunk {
        path: name.into(),
        hunk: 0,
        version: staged.hunk_version.unwrap(),
    })
    .await
    .unwrap();
    assert!(
        diff(WorkspaceDiffMode::Staged)
            .await
            .unwrap()
            .patch
            .is_empty()
    );
    let remaining = diff(WorkspaceDiffMode::Working).await.unwrap();
    assert!(remaining.patch.contains("+extra") && remaining.patch.contains("+last"));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), working);
    std::fs::remove_dir_all(home).unwrap();
}

#[tokio::test]
async fn git_history_shows_commit_files_and_first_parent_diffs_within_the_workspace() {
    use pipi_core::commands::{
        WorkspaceGitCommitDiffArgs, WorkspaceGitCommitFilesArgs, WorkspaceGitHistoryArgs,
    };

    let _guard = HOME_LOCK.lock().unwrap();
    let home = temp_dir("workspace-git-history");
    let _env = Environment::isolated(&home);
    let root = home.join("project");
    let nested = root.join("nested");
    std::fs::create_dir_all(&nested).unwrap();
    git(&root, &["init", "-b", "main"]);
    git(&root, &["config", "user.name", "Fixture"]);
    git(&root, &["config", "user.email", "fixture@example.invalid"]);
    let log = |root: &Path, path: Option<&str>| {
        commands::workspace_git_history(WorkspaceGitHistoryArgs {
            agent_name: root.to_str().unwrap().into(),
            repository: String::new(),
            path: path.map(str::to_owned),
        })
    };
    assert!(log(&root, None).await.unwrap().is_empty());

    std::fs::write(root.join("outside.txt"), "outside\n").unwrap();
    std::fs::write(nested.join("tracked.txt"), "first\n").unwrap();
    git(&root, &["add", "."]);
    git(&root, &["commit", "-m", "First"]);
    git(&root, &["switch", "-c", "topic"]);
    std::fs::write(nested.join("tracked.txt"), "topic\n").unwrap();
    git(&root, &["commit", "-am", "On topic"]);
    git(&root, &["switch", "main"]);
    std::fs::write(root.join("outside.txt"), "updated outside\n").unwrap();
    git(&root, &["commit", "-am", "Outside update"]);
    git(&root, &["merge", "--no-ff", "-m", "Merge topic", "topic"]);

    let commits = log(&root, None).await.unwrap();
    let first = commits.last().unwrap();
    assert_eq!(first.subject, "First");
    assert!(first.parents.is_empty());
    let merge = &commits[0];
    assert_eq!(merge.subject, "Merge topic");
    assert_eq!(merge.parents.len(), 2);
    assert_eq!(merge.author, "Fixture");
    assert!(merge.refs.iter().any(|item| item.contains("main")));

    let files = |workspace: &Path, commit: &str| {
        commands::workspace_git_commit_files(WorkspaceGitCommitFilesArgs {
            agent_name: workspace.to_str().unwrap().into(),
            repository: String::new(),
            commit: commit.into(),
        })
    };
    let root_files = files(&nested, &first.id).await.unwrap();
    assert_eq!(root_files.len(), 1);
    assert_eq!(root_files[0].path, "tracked.txt");
    assert_eq!(root_files[0].status, "A");
    let merge_files = files(&nested, &merge.id).await.unwrap();
    assert_eq!(merge_files.len(), 1);
    assert_eq!(merge_files[0].status, "M");
    assert!(files(&root, "--all").await.is_err());

    let diff = |workspace: &Path, path: &str, commit: &str| {
        commands::workspace_git_commit_diff(WorkspaceGitCommitDiffArgs {
            agent_name: workspace.to_str().unwrap().into(),
            repository: String::new(),
            commit: commit.into(),
            path: path.into(),
        })
    };
    let before = diff(&nested, "tracked.txt", &first.id).await.unwrap();
    assert_eq!(before.base, "Empty tree");
    assert!(before.patch.contains("+first"));
    let after = diff(&nested, "tracked.txt", &merge.id).await.unwrap();
    assert_eq!(after.base, &merge.parents[0][..8]);
    assert!(after.patch.contains("-first") && after.patch.contains("+topic"));
    assert!(diff(&nested, "../outside.txt", &merge.id).await.is_err());
    let timeline = log(&nested, Some("tracked.txt")).await.unwrap();
    assert!(timeline.iter().any(|entry| entry.subject == "On topic"));
    assert!(
        timeline
            .iter()
            .all(|entry| entry.subject != "Outside update")
    );
    std::fs::remove_dir_all(home).unwrap();
}
