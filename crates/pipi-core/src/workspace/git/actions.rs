use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use super::hunks::apply_hunk;
use super::repository::{Repository, selected_repository};
use super::{git, relative, repository, resolve, root};
use std::path::Path;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceGitOperation {
    Init,
    Stage {
        paths: Vec<String>,
    },
    Unstage {
        paths: Vec<String>,
    },
    StageHunk {
        path: String,
        hunk: usize,
        version: String,
    },
    UnstageHunk {
        path: String,
        hunk: usize,
        version: String,
    },
    Discard {
        path: String,
        untracked: bool,
    },
    Commit {
        message: String,
    },
    SwitchBranch {
        name: String,
    },
    CreateBranch {
        name: String,
    },
}

static GIT_ACTIONS: Mutex<()> = Mutex::const_new(());

pub async fn git_action(
    agent: &str,
    repo_path: &str,
    action: WorkspaceGitOperation,
) -> Result<(), String> {
    let _guard = GIT_ACTIONS.lock().await;
    let workspace = root(agent)?;
    if matches!(action, WorkspaceGitOperation::Init) {
        if repository(&workspace).await?.is_some() {
            return Err("The workspace is already inside a Git repository".into());
        }
        git(&workspace, &[], &["init", "--template="]).await?;
        return Ok(());
    }
    let repo = selected_repository(&workspace, repo_path).await?;
    if let WorkspaceGitOperation::StageHunk {
        path,
        hunk,
        version,
    }
    | WorkspaceGitOperation::UnstageHunk {
        path,
        hunk,
        version,
    } = &action
    {
        let path = file_in_repo(&workspace, &repo, path)?;
        let reverse = matches!(action, WorkspaceGitOperation::UnstageHunk { .. });
        return apply_hunk(&repo, &path, *hunk, version, reverse).await;
    }
    if let WorkspaceGitOperation::SwitchBranch { name }
    | WorkspaceGitOperation::CreateBranch { name } = &action
    {
        if !repo.root.starts_with(&workspace) {
            return Err("Open the repository root to switch branches".into());
        }
        if name.starts_with('-') || name.is_empty() || name.len() > 1024 {
            return Err("Enter a valid branch name".into());
        }
        git(
            &repo.root,
            &repo.overrides,
            &["check-ref-format", &format!("refs/heads/{name}")],
        )
        .await?;
        if matches!(action, WorkspaceGitOperation::CreateBranch { .. }) {
            git(
                &repo.root,
                &repo.overrides,
                &["switch", "--no-recurse-submodules", "-c", name],
            )
            .await?;
        } else {
            git(
                &repo.root,
                &repo.overrides,
                &["show-ref", "--verify", &format!("refs/heads/{name}")],
            )
            .await?;
            git(
                &repo.root,
                &repo.overrides,
                &[
                    "switch",
                    "--no-recurse-submodules",
                    "--no-guess",
                    "--",
                    name,
                ],
            )
            .await?;
        }
        return Ok(());
    }

    if let WorkspaceGitOperation::Commit { message } = &action {
        if !repo.root.starts_with(&workspace) {
            return Err("Open the repository root to commit changes".into());
        }
        let message = message.trim();
        if message.is_empty() || message.len() > 64 * 1024 || message.contains('\0') {
            return Err("Enter a non-empty commit message of up to 64 KiB".into());
        }
        git(
            &repo.root,
            &repo.overrides,
            &[
                "commit",
                "--no-status",
                "--no-gpg-sign",
                "--no-verify",
                "-m",
                message,
            ],
        )
        .await?;
        return Ok(());
    }

    let paths = match &action {
        WorkspaceGitOperation::Stage { paths } | WorkspaceGitOperation::Unstage { paths } => {
            paths.as_slice()
        }
        WorkspaceGitOperation::Discard { path, .. } => std::slice::from_ref(path),
        _ => unreachable!(),
    };
    if paths.is_empty() {
        return Err("Select at least one changed file".into());
    }
    let paths: Vec<String> = paths
        .iter()
        .map(|input| file_in_repo(&workspace, &repo, input))
        .collect::<Result<_, _>>()?;

    let mut args = match action {
        WorkspaceGitOperation::Stage { .. } => vec!["add", "-A", "--"],
        WorkspaceGitOperation::Unstage { .. } => {
            if git(
                &repo.root,
                &repo.overrides,
                &["rev-parse", "--verify", "HEAD"],
            )
            .await
            .is_ok()
            {
                vec!["restore", "--staged", "--"]
            } else {
                vec!["rm", "-f", "--cached", "--"]
            }
        }
        WorkspaceGitOperation::Discard {
            untracked: false, ..
        } => vec!["restore", "--worktree", "--"],
        WorkspaceGitOperation::Discard {
            path,
            untracked: true,
        } => {
            let file = resolve(&workspace, &path, false)?;
            let untracked = git(
                &repo.root,
                &repo.overrides,
                &[
                    "ls-files",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    &paths[0],
                ],
            )
            .await?;
            if !file.is_file() || untracked.strip_suffix(&[0]) != Some(paths[0].as_bytes()) {
                return Err("The file is no longer untracked. Refresh the changes list.".into());
            }
            return tokio::fs::remove_file(&file)
                .await
                .map_err(|err| format!("Cannot delete untracked file: {err}"));
        }
        _ => unreachable!(),
    };
    args.extend(paths.iter().map(String::as_str));
    git(&repo.root, &repo.overrides, &args).await?;
    Ok(())
}

fn file_in_repo(workspace: &Path, repo: &Repository, input: &str) -> Result<String, String> {
    let path = resolve(workspace, input, true)?;
    if path.is_dir() || path == workspace || path == repo.root {
        return Err("Select individual changed files".into());
    }
    relative(&repo.root, &path)
}
