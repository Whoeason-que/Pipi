use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{
    WorkspaceDiff, git, relative,
    repository::{Repository, selected_repository},
    resolve, root,
};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitCommit {
    pub id: String,
    pub parents: Vec<String>,
    pub author: String,
    pub authored_at: String,
    pub refs: Vec<String>,
    pub subject: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitCommitFile {
    pub path: String,
    pub status: String,
}

pub async fn history(
    agent: &str,
    repository: &str,
    file: Option<&str>,
) -> Result<Vec<WorkspaceGitCommit>, String> {
    let workspace = root(agent)?;
    let repo = selected_repository(&workspace, repository).await?;
    let path = scoped_path(&workspace, &repo, file)?;
    let head = git(
        &repo.root,
        &repo.overrides,
        &["rev-parse", "--verify", "HEAD"],
    )
    .await
    .is_ok();
    if !head
        && git(
            &repo.root,
            &repo.overrides,
            &["for-each-ref", "--count=1", "refs/heads", "refs/remotes"],
        )
        .await?
        .is_empty()
    {
        return Ok(Vec::new());
    }
    let mut args = vec![
        "log",
        "--topo-order",
        "--max-count=80",
        "--branches",
        "--remotes",
        "--decorate=short",
        "--no-notes",
        "--no-show-signature",
        "--no-color",
        "-z",
        "--format=%H%x00%P%x00%an%x00%aI%x00%D%x00%s",
    ];
    if head {
        args.push("HEAD");
    }
    if path.is_some() {
        args.push("--full-history");
    }
    args.push("--");
    args.extend(path.as_deref());
    let result = git(&repo.root, &repo.overrides, &args).await?;
    let text = String::from_utf8_lossy(&result);
    let fields: Vec<_> = text
        .strip_suffix('\0')
        .unwrap_or(&text)
        .split('\0')
        .collect();
    if result.is_empty() {
        return Ok(Vec::new());
    }
    if !fields.len().is_multiple_of(6) {
        return Err("Git returned an incomplete commit record".into());
    }
    Ok(fields
        .chunks_exact(6)
        .map(|record| WorkspaceGitCommit {
            id: record[0].into(),
            parents: record[1].split_whitespace().map(str::to_owned).collect(),
            author: record[2].into(),
            authored_at: record[3].into(),
            refs: record[4]
                .split(", ")
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect(),
            subject: record[5].into(),
        })
        .collect())
}

pub async fn commit_files(
    agent: &str,
    repository: &str,
    commit: &str,
) -> Result<Vec<WorkspaceGitCommitFile>, String> {
    validate_commit(commit)?;
    let workspace = root(agent)?;
    let repo = selected_repository(&workspace, repository).await?;
    let scope = scoped_path(&workspace, &repo, None)?;
    let mut args = commit_args(commit);
    args.extend(["--name-status", "-z", "--"]);
    args.extend(scope.as_deref());
    let result = git(&repo.root, &repo.overrides, &args).await?;
    let mut fields = result
        .strip_suffix(&[0])
        .unwrap_or(&result)
        .split(|&byte| byte == 0);
    let mut files = Vec::new();
    if result.is_empty() {
        return Ok(files);
    }
    while let Some(status) = fields.next() {
        let path = fields
            .next()
            .ok_or("Git returned an incomplete changed file record")?;
        let path = std::str::from_utf8(path).map_err(|_| "Git file name is not valid UTF-8")?;
        let absolute = repo.root.join(path);
        let Ok(path) = relative(&workspace, &absolute) else {
            continue;
        };
        if resolve(&workspace, &path, true).is_err() {
            continue;
        }
        files.push(WorkspaceGitCommitFile {
            path,
            status: String::from_utf8_lossy(status).into_owned(),
        });
    }
    Ok(files)
}

pub async fn commit_diff(
    agent: &str,
    repository: &str,
    commit: &str,
    file: &str,
) -> Result<WorkspaceDiff, String> {
    validate_commit(commit)?;
    let workspace = root(agent)?;
    let repo = selected_repository(&workspace, repository).await?;
    let path = scoped_path(&workspace, &repo, Some(file))?.ok_or("Select an individual file")?;
    let absolute = repo.root.join(&path);
    let mut args = commit_args(commit);
    args.extend(["--patch", "--src-prefix=a/", "--dst-prefix=b/", "--", &path]);
    let patch = git(&repo.root, &repo.overrides, &args).await?;
    let parents = git(
        &repo.root,
        &repo.overrides,
        &[
            "show",
            "--no-show-signature",
            "-s",
            "--format=%P",
            commit,
            "--",
        ],
    )
    .await?;
    let first_parent = std::str::from_utf8(&parents)
        .ok()
        .and_then(|parents| parents.split_ascii_whitespace().next());
    Ok(WorkspaceDiff {
        path: relative(&workspace, &absolute)?,
        base: first_parent
            .map(|id| id.chars().take(8).collect())
            .unwrap_or_else(|| "Empty tree".into()),
        patch: String::from_utf8_lossy(&patch).into_owned(),
        truncated: false,
        hunk_version: None,
        repository_path: None,
    })
}

fn commit_args(commit: &str) -> Vec<&str> {
    vec![
        "show",
        "--format=",
        "--no-notes",
        "--no-show-signature",
        "--no-color",
        "--first-parent",
        "--diff-merges=first-parent",
        "--root",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        commit,
    ]
}

fn validate_commit(commit: &str) -> Result<(), String> {
    if matches!(commit.len(), 40 | 64) && commit.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("Select a valid Git commit ID".into())
    }
}

fn scoped_path(
    workspace: &Path,
    repo: &Repository,
    file: Option<&str>,
) -> Result<Option<String>, String> {
    if let Some(file) = file {
        let path = resolve(workspace, file, true)?;
        if path == workspace || path == repo.root || path.is_dir() {
            return Err("Select an individual file".into());
        }
        return relative(&repo.root, &path).map(Some);
    }
    if workspace.starts_with(&repo.root) && workspace != repo.root {
        return relative(&repo.root, workspace).map(Some);
    }
    Ok(None)
}
