use std::collections::{BTreeMap, HashSet};

use super::repository::Repository;

pub(super) struct Filters {
    overrides: Vec<String>,
    stage_drivers: HashSet<String>,
    checkout_drivers: HashSet<String>,
}

impl Filters {
    pub(super) async fn load(repo: &Repository) -> Result<Self, String> {
        let config = repo.config().await?;
        let mut effective = BTreeMap::new();
        for record in config.split(|&byte| byte == 0) {
            let split = record
                .iter()
                .position(|&byte| byte == b'\n')
                .unwrap_or(record.len());
            let key = &record[..split];
            if !key.starts_with(b"filter.") {
                continue;
            }
            let key = std::str::from_utf8(key).map_err(|_| "Git filter name is not valid UTF-8")?;
            effective.insert(key, record.get(split + 1..));
        }
        let mut overrides = Vec::new();
        let mut stage_drivers = HashSet::new();
        let mut checkout_drivers = HashSet::new();
        for (key, value) in effective {
            let Some((name, setting)) = key["filter.".len()..].rsplit_once('.') else {
                continue;
            };
            if key.contains('=') {
                return Err("Git filter name cannot be overridden safely. Use an external Git tool for this repository.".into());
            }
            let requires_conversion = match setting {
                "clean" | "smudge" | "process" => {
                    overrides.push(format!("{key}="));
                    value.is_none_or(|value| !value.is_empty())
                }
                "required" => {
                    overrides.push(format!("{key}=false"));
                    // Unknown or valueless booleans must not silently disable a filter.
                    value.is_none_or(|value| {
                        ![b"".as_slice(), b"false", b"no", b"off", b"0"]
                            .iter()
                            .any(|disabled| value.eq_ignore_ascii_case(disabled))
                    })
                }
                _ => false,
            };
            if requires_conversion {
                if setting != "smudge" {
                    stage_drivers.insert(name.to_owned());
                }
                checkout_drivers.insert(name.to_owned());
            }
        }
        Ok(Self {
            overrides,
            stage_drivers,
            checkout_drivers,
        })
    }

    pub(super) fn read_overrides(&self) -> Vec<String> {
        self.overrides.clone()
    }

    pub(super) fn fail_on_stage_conversion(&self, repo: &mut Repository) {
        // If attributes change after the preflight, git add must still fail before
        // updating the index. The configured commands stay disabled.
        repo.overrides.extend(
            self.stage_drivers
                .iter()
                .map(|name| format!("filter.{name}.required=true")),
        );
    }

    pub(super) async fn check_stage<'a>(
        &self,
        repo: &Repository,
        paths: impl IntoIterator<Item = &'a str>,
    ) -> Result<(), String> {
        if self.stage_drivers.is_empty() {
            return Ok(());
        }
        let mut input = Vec::new();
        for path in paths {
            if repo.root.join(path).is_file() {
                input.extend_from_slice(path.as_bytes());
                input.push(0);
            }
        }
        Self::check_attributes(repo, &self.stage_drivers, &input, None).await
    }

    pub(super) async fn check_restore(&self, repo: &Repository, path: &str) -> Result<(), String> {
        let mut input = path.as_bytes().to_vec();
        input.push(0);
        Self::check_attributes(repo, &self.checkout_drivers, &input, None).await?;
        Self::check_attributes(repo, &self.checkout_drivers, &input, Some("--cached")).await
    }

    pub(super) async fn check_switch(
        &self,
        repo: &Repository,
        branch_ref: &str,
    ) -> Result<(), String> {
        if self.checkout_drivers.is_empty() {
            return Ok(());
        }
        let has_head = repo.run(&["rev-parse", "--verify", "HEAD"]).await.is_ok();
        let paths = if has_head {
            repo.run(&[
                "diff-tree",
                "-r",
                "--no-commit-id",
                "--name-only",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                branch_ref,
                "--",
            ])
            .await?
        } else {
            repo.run(&["ls-tree", "-r", "--name-only", "-z", branch_ref, "--"])
                .await?
        };
        Self::check_attributes(repo, &self.checkout_drivers, &paths, None).await?;
        Self::check_attributes(repo, &self.checkout_drivers, &paths, Some("--cached")).await?;
        if paths
            .split(|&byte| byte == 0)
            .any(|path| path == b".gitattributes" || path.ends_with(b"/.gitattributes"))
        {
            // Checkout may start using an attribute introduced by the target branch.
            Self::check_attributes(
                repo,
                &self.checkout_drivers,
                &paths,
                Some(&format!("--source={branch_ref}")),
            )
            .await?;
        }
        Ok(())
    }

    async fn check_attributes(
        repo: &Repository,
        drivers: &HashSet<String>,
        paths: &[u8],
        source: Option<&str>,
    ) -> Result<(), String> {
        if drivers.is_empty() || paths.is_empty() {
            return Ok(());
        }
        let mut args = vec!["check-attr", "-z", "--stdin"];
        args.extend(source);
        args.push("filter");
        let result = repo.run_with_input(&args, Some(paths)).await.map_err(|error| {
            format!("Cannot verify Git filters. Use an external Git tool for this operation. {error}")
        })?;
        let fields: Vec<_> = result
            .strip_suffix(&[0])
            .unwrap_or(&result)
            .split(|&byte| byte == 0)
            .collect();
        let records = fields.chunks_exact(3);
        if !records.remainder().is_empty()
            || records.len() != paths.iter().filter(|&&byte| byte == 0).count()
        {
            return Err("Git returned an incomplete filter record".into());
        }
        for record in records {
            if let Ok(driver) = std::str::from_utf8(record[2])
                && drivers.contains(driver)
            {
                let path = String::from_utf8_lossy(record[0]);
                return Err(format!(
                    "{path:?} uses Git filter {driver:?}. Use an external Git tool for this operation."
                ));
            }
        }
        Ok(())
    }
}
