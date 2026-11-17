use pipi_protocol::text::hex;
use sha2::{Digest, Sha256};

use super::{command::git_with_input, diff::file_patch, git, repository::Repository};

pub(super) fn hunk_version(patch: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(patch).ok()?;
    let (headers, _) = text.split_once("\n@@ ")?;
    if !headers.starts_with("diff --git ")
        || headers
            .lines()
            .filter(|line| line.starts_with("diff --git "))
            .count()
            != 1
        || headers.lines().any(|line| {
            line.starts_with("new file mode ")
                || line.starts_with("deleted file mode ")
                || line.starts_with("old mode ")
                || line.starts_with("new mode ")
                || line.starts_with("index ") && line.ends_with(" 160000")
        })
    {
        return None;
    }
    Some(hex(&Sha256::digest(patch)))
}

pub(super) async fn apply_hunk(
    repo: &Repository,
    path: &str,
    index: usize,
    expected_version: &str,
    reverse: bool,
) -> Result<(), String> {
    if !git(
        &repo.root,
        &repo.overrides,
        &["ls-files", "--unmerged", "--", path],
    )
    .await?
    .is_empty()
    {
        return Err("Resolve merge conflicts before applying a diff hunk".into());
    }
    let patch = file_patch(repo, path, reverse.then_some("--cached")).await?;
    if hunk_version(&patch).as_deref() != Some(expected_version) {
        return Err("The diff changed. Refresh it before applying this hunk.".into());
    }
    let patch = std::str::from_utf8(&patch).map_err(|_| "The diff is not valid UTF-8")?;
    let mut parts = patch.split_inclusive('\n');
    let mut headers = String::new();
    let mut selected = String::new();
    let mut current = None;
    for line in &mut parts {
        if line.starts_with("@@ ") {
            current = Some(current.map_or(0, |index| index + 1));
        }
        match current {
            None => headers.push_str(line),
            Some(value) if value == index => selected.push_str(line),
            Some(value) if value > index => break,
            _ => (),
        }
    }
    if selected.is_empty() {
        return Err("The selected diff hunk is no longer available".into());
    }
    headers.push_str(&selected);
    let mut args = vec!["apply", "--cached", "--whitespace=nowarn"];
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    git_with_input(&repo.root, &repo.overrides, &args, Some(headers.as_bytes())).await?;
    Ok(())
}
