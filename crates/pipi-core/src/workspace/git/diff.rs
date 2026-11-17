use super::hunks::hunk_version;
use super::repository::Repository;
use super::{
    WorkspaceDiff, WorkspaceDiffMode, discover_repositories, git, relative, repository, resolve,
    root,
};
use crate::workspace::files::preview_at;

pub async fn diff(agent: &str, input: &str) -> Result<WorkspaceDiff, String> {
    diff_with_mode(agent, input, WorkspaceDiffMode::Combined).await
}

pub async fn diff_with_mode(
    agent: &str,
    input: &str,
    mode: WorkspaceDiffMode,
) -> Result<WorkspaceDiff, String> {
    let root = root(agent)?;
    let path = resolve(&root, input, true)?;
    let relative_path = relative(&root, &path)?;
    if relative_path.is_empty() || path.is_dir() {
        return Err("Please select a file to view diff".into());
    }

    let repos = discover_repositories(&root).await?;
    // 寻找包含此文件的最具体 Git 仓库（按 repo.root 最长前缀匹配）
    let matched_repo = repos
        .into_iter()
        .filter(|d| path.starts_with(&d.repo.root))
        .max_by_key(|d| d.repo.root.as_os_str().len())
        .map(|d| d.repo);

    let repo = match matched_repo {
        Some(repo) => repo,
        None => {
            let candidate_dir = path.parent().unwrap_or(&root);
            repository(candidate_dir)
                .await?
                .or(repository(&root).await?)
                .ok_or("Current workspace is not a Git repository")?
        }
    };

    let repo_path = relative(&repo.root, &path)?;
    let has_head = git(
        &repo.root,
        &repo.overrides,
        &["rev-parse", "--verify", "HEAD"],
    )
    .await
    .is_ok();
    let conflict = mode == WorkspaceDiffMode::Working
        && !git(
            &repo.root,
            &repo.overrides,
            &["ls-files", "--unmerged", "--", &repo_path],
        )
        .await?
        .is_empty();
    let comparison = match mode {
        WorkspaceDiffMode::Staged => Some("--cached"),
        WorkspaceDiffMode::Combined if has_head => Some("HEAD"),
        WorkspaceDiffMode::Combined => Some("--cached"),
        WorkspaceDiffMode::Working if conflict => Some("--ours"),
        WorkspaceDiffMode::Working | WorkspaceDiffMode::Untracked => None,
    };
    let output = file_patch(&repo, &repo_path, comparison).await?;
    let mut patch = String::from_utf8_lossy(&output).into_owned();
    if mode == WorkspaceDiffMode::Combined && !has_head {
        patch.push_str(&String::from_utf8_lossy(
            &file_patch(&repo, &repo_path, None).await?,
        ));
    }
    // 未跟踪文件没有 Git 基线：给出有界的新增文本视图，不能冒充某次会话的历史版本。
    let tracked = git(
        &repo.root,
        &repo.overrides,
        &["ls-files", "--error-unmatch", "--", &repo_path],
    )
    .await
    .is_ok();
    let mut truncated = false;
    let base = if !tracked
        && matches!(
            mode,
            WorkspaceDiffMode::Untracked | WorkspaceDiffMode::Combined
        )
        && path.is_file()
    {
        let read_root = root.clone();
        let read_path = relative_path.clone();
        let file = tokio::task::spawn_blocking(move || preview_at(&read_root, &read_path))
            .await
            .map_err(|e| format!("Failed to read new file: {e}"))??;
        truncated = file.truncated;
        patch = match file.content {
            Some(text) => new_file_patch(&relative_path, &text),
            None => "Binary file: no displayable text diff".into(),
        };
        "untracked"
    } else if mode == WorkspaceDiffMode::Untracked {
        patch.clear();
        "untracked"
    } else if conflict {
        "Ours"
    } else if mode == WorkspaceDiffMode::Working {
        "Index"
    } else if has_head {
        "HEAD"
    } else if mode == WorkspaceDiffMode::Staged {
        "Empty tree"
    } else {
        "empty (staged + unstaged)"
    };
    let hunk_version =
        if !conflict && matches!(mode, WorkspaceDiffMode::Staged | WorkspaceDiffMode::Working) {
            hunk_version(&output)
        } else {
            None
        };
    let repository_path = hunk_version
        .as_ref()
        .map(|_| {
            if repo.root.starts_with(&root) {
                relative(&root, &repo.root)
            } else {
                Ok(String::new())
            }
        })
        .transpose()?;
    Ok(WorkspaceDiff {
        path: relative_path,
        base: base.into(),
        patch,
        truncated,
        hunk_version,
        repository_path,
    })
}

pub(super) async fn file_patch(
    repo: &Repository,
    path: &str,
    comparison: Option<&str>,
) -> Result<Vec<u8>, String> {
    let mut args = vec![
        "diff",
        "--patch",
        "--unified=3",
        "--inter-hunk-context=0",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--submodule=short",
        "--ignore-submodules=dirty",
        "--no-color",
        "--no-indent-heuristic",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ];
    args.extend(comparison);
    args.extend(["--", path]);
    git(&repo.root, &repo.overrides, &args).await
}

fn new_file_patch(path: &str, text: &str) -> String {
    // Quote control characters so a file name cannot become a separate patch line.
    let path = path.escape_debug();
    let mut patch = format!(
        "diff --git \"a/{path}\" \"b/{path}\"\nnew file mode 100644\n--- /dev/null\n+++ \"b/{path}\"\n"
    );
    if text.is_empty() {
        return patch;
    }
    use std::fmt::Write;
    let _ = writeln!(
        patch,
        "@@ -0,0 +1,{} @@",
        text.split_terminator('\n').count()
    );
    for line in text.split_terminator('\n') {
        let _ = writeln!(patch, "+{line}");
    }
    if !text.ends_with('\n') {
        patch.push_str("\\ No newline at end of file\n");
    }
    patch
}
