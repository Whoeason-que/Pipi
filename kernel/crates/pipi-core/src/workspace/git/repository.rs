use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

use super::{
    WorkspaceRepoInfo,
    command::{GitLocation, git_with_input},
    filters::Filters,
    git, relative,
};

#[derive(Clone)]
pub(super) struct Repository {
    pub(super) root: PathBuf,
    pub(super) overrides: Vec<String>,
    write_location: Option<GitLocation>,
}

impl Repository {
    pub(super) async fn run(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        self.run_with_input(args, None).await
    }

    pub(super) async fn run_with_input(
        &self,
        args: &[&str],
        input: Option<&[u8]>,
    ) -> Result<Vec<u8>, String> {
        git_with_input(
            &self.root,
            self.write_location.as_ref(),
            &self.overrides,
            args,
            input,
        )
        .await
    }

    pub(super) async fn config(&self) -> Result<Vec<u8>, String> {
        git_with_input(
            &self.root,
            self.write_location.as_ref(),
            &[],
            &["config", "--null", "--list"],
            None,
        )
        .await
    }

    pub(super) async fn pin_for_write(&mut self) -> Result<Filters, String> {
        let (git_dir, common_dir) = tokio::try_join!(
            metadata_path(&self.root, &["rev-parse", "--absolute-git-dir"]),
            metadata_path(
                &self.root,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"]
            ),
        )?;
        let dot_git = self.root.join(".git");
        let regular_repo = git_dir == dot_git && common_dir == dot_git;
        if !regular_repo && !linked_worktree(&dot_git, &git_dir, &common_dir) {
            return Err("Git metadata does not belong to the selected worktree. Use an external Git tool for this repository.".into());
        }
        // Pin the validated directories so later Git commands cannot rediscover a
        // different repository through a changed .git file or commondir.
        self.write_location = Some(GitLocation {
            git_dir,
            common_dir,
        });
        let filters = Filters::load(self).await?;
        self.overrides = filters.read_overrides();
        Ok(filters)
    }
}

async fn metadata_path(root: &Path, args: &[&str]) -> Result<PathBuf, String> {
    let output = git(root, &[], args).await?;
    let path = std::str::from_utf8(&output).map_err(|_| "Git metadata path is not valid UTF-8")?;
    let path = Path::new(path.strip_suffix('\n').ok_or("Invalid Git metadata path")?);
    if !path.is_absolute() {
        return Err("Git metadata path must be absolute".into());
    }
    path.canonicalize()
        .map_err(|e| format!("Cannot resolve Git metadata path: {e}"))
}

fn linked_worktree(dot_git: &Path, git_dir: &Path, common_dir: &Path) -> bool {
    // A linked worktree has a per-worktree admin directory in the common repo
    // and a backlink authored by that repo. A stand-alone gitfile has no backlink.
    if git_dir.parent() != Some(common_dir.join("worktrees").as_path())
        || !fs::symlink_metadata(dot_git).is_ok_and(|meta| meta.is_file())
    {
        return false;
    }
    let backlink = git_dir.join("gitdir");
    if !fs::symlink_metadata(&backlink).is_ok_and(|meta| meta.is_file() && meta.len() <= 64 * 1024)
    {
        return false;
    }
    fs::read_to_string(backlink).is_ok_and(|target| {
        let target = target.strip_suffix('\n').unwrap_or(&target);
        !target.is_empty()
            && git_dir
                .join(target)
                .canonicalize()
                .is_ok_and(|path| path == dot_git)
    })
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PipiConfig {
    #[serde(default)]
    git: Option<PipiGitConfig>,
    #[serde(default)]
    repositories: Option<RepositoriesConfig>,
    #[serde(default)]
    repos: Option<RepositoriesConfig>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PipiGitConfig {
    #[serde(default)]
    repositories: Option<RepositoriesConfig>,
    #[serde(default)]
    repos: Option<RepositoriesConfig>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RepositoriesConfig {
    List(Vec<RepoDeclaration>),
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RepoDeclaration {
    Simple(String),
    Detailed {
        path: String,
        #[serde(default)]
        name: Option<String>,
    },
}

struct DeclaredRepo {
    path: String,
    name: Option<String>,
}

fn load_declared_repos(workspace: &Path) -> Vec<DeclaredRepo> {
    let toml_path = workspace.join("pipi.toml");
    let Ok(content) = std::fs::read_to_string(&toml_path) else {
        return Vec::new();
    };
    let Ok(config) = toml::from_str::<PipiConfig>(&content) else {
        return Vec::new();
    };
    let entries = config
        .git
        .as_ref()
        .and_then(|g| g.repositories.as_ref().or(g.repos.as_ref()))
        .or(config.repositories.as_ref())
        .or(config.repos.as_ref());

    match entries {
        Some(RepositoriesConfig::List(list)) => list
            .iter()
            .map(|item| match item {
                RepoDeclaration::Simple(p) => DeclaredRepo {
                    path: p.clone(),
                    name: None,
                },
                RepoDeclaration::Detailed { path, name } => DeclaredRepo {
                    path: path.clone(),
                    name: name.clone(),
                },
            })
            .collect(),
        None => Vec::new(),
    }
}

async fn branch_name(dir: &Path, overrides: &[String]) -> Option<String> {
    if let Ok(output) = git(dir, overrides, &["branch", "--show-current"]).await {
        let branch = String::from_utf8_lossy(&output).trim().to_string();
        if !branch.is_empty() {
            return Some(branch);
        }
    }
    if let Ok(output) = git(dir, overrides, &["rev-parse", "--short", "HEAD"]).await {
        let hash = String::from_utf8_lossy(&output).trim().to_string();
        if !hash.is_empty() {
            return Some(hash);
        }
    }
    None
}

pub(super) struct DiscoveredRepo {
    pub(super) info: WorkspaceRepoInfo,
    pub(super) repo: Repository,
}

pub(super) async fn selected_repository(
    workspace: &Path,
    path: &str,
) -> Result<Repository, String> {
    discover_repositories(workspace)
        .await?
        .into_iter()
        .find(|entry| entry.info.path == path)
        .map(|entry| entry.repo)
        .ok_or_else(|| "The selected Git repository is no longer available".into())
}

pub(super) async fn discover_repositories(workspace: &Path) -> Result<Vec<DiscoveredRepo>, String> {
    let mut declared = load_declared_repos(workspace);
    if declared.is_empty() {
        declared.push(DeclaredRepo {
            path: ".".into(),
            name: None,
        });
    }

    let mut results = Vec::new();
    let mut seen_roots = std::collections::HashSet::new();

    for decl in declared {
        let decl_path = decl.path.trim();
        let target_dir = if decl_path.is_empty() || decl_path == "." {
            workspace.to_path_buf()
        } else {
            workspace.join(decl_path)
        };

        // 安全检查：目标目录必须存在且必须在工作区内，防止穿越 ../
        let Ok(canonical_target) = target_dir.canonicalize() else {
            continue;
        };
        if !canonical_target.starts_with(workspace) {
            continue;
        }

        let Some(repo) = repository(&canonical_target).await? else {
            continue;
        };

        // 避免重复包含同一个 Git 仓库
        if !seen_roots.insert(repo.root.clone()) {
            continue;
        }

        let rel_path = if repo.root == workspace || workspace.starts_with(&repo.root) {
            String::new()
        } else {
            match relative(workspace, &repo.root) {
                Ok(p) => p,
                Err(_) => continue,
            }
        };

        let default_name = if rel_path.is_empty() {
            repo.root
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("root")
                .to_string()
        } else {
            rel_path.clone()
        };

        let name = decl.name.unwrap_or(default_name);
        let branch = branch_name(&repo.root, &repo.overrides).await;
        let branches = git(
            &repo.root,
            &repo.overrides,
            &[
                "for-each-ref",
                "--count=200",
                "--format=%(refname:strip=2)",
                "refs/heads",
            ],
        )
        .await
        .ok()
        .and_then(|output| String::from_utf8(output).ok())
        .map(|output| output.lines().map(str::to_owned).collect())
        .unwrap_or_default();

        results.push(DiscoveredRepo {
            info: WorkspaceRepoInfo {
                name,
                path: rel_path,
                branch,
                branches,
            },
            repo,
        });
    }

    Ok(results)
}

pub(super) async fn repository(workspace: &Path) -> Result<Option<Repository>, String> {
    let Ok(output) = git(workspace, &[], &["rev-parse", "--show-toplevel"]).await else {
        return Ok(None);
    };
    let root = PathBuf::from(
        String::from_utf8(output)
            .map_err(|_| "Git root directory is not valid UTF-8")?
            .trim_end_matches('\n'),
    );
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    if !workspace.starts_with(&root) && !root.starts_with(workspace) {
        return Err("Git root directory does not match workspace directory".into());
    }
    let mut repo = Repository {
        root,
        overrides: Vec::new(),
        write_location: None,
    };
    repo.overrides = Filters::load(&repo).await?.read_overrides();
    Ok(Some(repo))
}
