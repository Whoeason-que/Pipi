use serde::Deserialize;
use std::path::{Path, PathBuf};

use super::{WorkspaceRepoInfo, git, relative};

#[derive(Clone)]
pub(super) struct Repository {
    pub(super) root: PathBuf,
    pub(super) overrides: Vec<String>,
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
    // Git 在判断内容是否改变时可能执行 clean/process filter；读取配置本身不运行它们。
    let mut overrides = Vec::new();
    let config = git(
        workspace,
        &[],
        &["config", "--null", "--name-only", "--list"],
    )
    .await?;
    for name in std::str::from_utf8(&config)
        .map_err(|_| "Git config name is not valid UTF-8")?
        .split('\0')
    {
        if name.starts_with("filter.") {
            let suffix = name.rsplit('.').next().unwrap_or_default();
            match suffix {
                "clean" | "smudge" | "process" => overrides.push(format!("{name}=")),
                "required" => overrides.push(format!("{name}=false")),
                _ => (),
            }
        }
    }
    Ok(Some(Repository { root, overrides }))
}
