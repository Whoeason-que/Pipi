use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{
    files::{TEXT_LIMIT, WorkspaceFile, preview_at},
    paths::{relative, resolve, root},
};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceFileOperation {
    CreateFile,
    CreateFolder,
    Rename { destination: String },
    Copy { destination: String },
    Delete,
    Save { content: String, version: String },
}

// Serializes version checks and name changes across workspace aliases in the host.
static FILE_ACTIONS: Mutex<()> = Mutex::new(());

pub fn file_action(
    agent: &str,
    input: &str,
    action: WorkspaceFileOperation,
) -> Result<Option<WorkspaceFile>, String> {
    let _guard = FILE_ACTIONS
        .lock()
        .map_err(|_| "Cannot lock workspace files")?;
    let root = root(agent)?;
    if matches!(
        action,
        WorkspaceFileOperation::CreateFile | WorkspaceFileOperation::CreateFolder
    ) {
        let target = new_path(&root, input)?;
        return if matches!(action, WorkspaceFileOperation::CreateFolder) {
            fs::create_dir(target)
        } else {
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
                .map(drop)
        }
        .map(|()| None)
        .map_err(|err| format!("Cannot create workspace entry: {err}"));
    }

    let path = resolve(&root, input, false)?;
    if path == root {
        return Err("Cannot modify the workspace directory itself".into());
    }
    let metadata = fs::symlink_metadata(&path).map_err(|err| err.to_string())?;
    if !metadata.is_dir() && !metadata.is_file() {
        return Err("Only regular files and directories can be modified".into());
    }
    match action {
        WorkspaceFileOperation::Rename { destination } => {
            let to = new_path(&root, &destination)?;
            if to.starts_with(&path) {
                return Err("Cannot move a directory into itself".into());
            }
            rename_new(&path, &to)
                .map(|()| None)
                .map_err(|err| format!("Cannot move workspace entry: {err}"))
        }
        WorkspaceFileOperation::Copy { destination } => {
            let to = new_path(&root, &destination)?;
            if to.starts_with(&path) {
                return Err("Cannot copy a directory into itself".into());
            }
            verify_tree(&path)?;
            copy_new(&path, &to, &metadata)
                .map(|()| None)
                .map_err(|err| format!("Cannot copy workspace entry: {err}"))
        }
        WorkspaceFileOperation::Delete => if metadata.is_dir() {
            verify_tree(&path)?;
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        }
        .map(|()| None)
        .map_err(|err| format!("Cannot delete workspace entry: {err}")),
        WorkspaceFileOperation::Save { content, version } => {
            if content.len() > TEXT_LIMIT || content.contains('\0') {
                return Err("Only UTF-8 text up to 256 KiB can be saved".into());
            }
            let mut current = preview_at(&root, input)?;
            if current.content.is_none() || current.version.is_empty() || current.version != version
            {
                return Err(
                    "The file changed on disk or is not editable. Reload it before saving.".into(),
                );
            }
            pipi_protocol::fs::write_atomic(&path, &content)
                .map_err(|err| format!("Cannot save workspace file: {err}"))?;
            current.size = content.len() as u64;
            current.version = pipi_protocol::text::hex(&Sha256::digest(content.as_bytes()));
            current.content = Some(content);
            Ok(Some(current))
        }
        WorkspaceFileOperation::CreateFile | WorkspaceFileOperation::CreateFolder => unreachable!(),
    }
}

fn new_path(root: &Path, input: &str) -> Result<PathBuf, String> {
    let target = resolve(root, input, true)?;
    if target == root || target.exists() {
        return Err("An entry with this name already exists".into());
    }
    let parent = target.parent().ok_or("Missing parent directory")?;
    let parent = resolve(root, &relative(root, parent)?, false)?;
    if !parent.is_dir() {
        return Err("The parent must be an existing directory".into());
    }
    Ok(target)
}

fn verify_tree(path: &Path) -> Result<(), String> {
    if !path.is_dir() {
        return Ok(());
    }
    let mut directories = vec![path.to_owned()];
    while let Some(dir) = directories.pop() {
        for entry in fs::read_dir(dir).map_err(|err| err.to_string())? {
            let entry = entry.map_err(|err| err.to_string())?;
            let kind = entry.file_type().map_err(|err| err.to_string())?;
            if entry.file_name() == ".git" || (!kind.is_dir() && !kind.is_file()) {
                return Err(
                    "The folder contains Git metadata, a symbolic link, or a special file".into(),
                );
            }
            if kind.is_dir() {
                directories.push(entry.path());
            }
        }
    }
    Ok(())
}

fn copy_new(from: &Path, to: &Path, metadata: &fs::Metadata) -> std::io::Result<()> {
    if metadata.is_dir() {
        fs::create_dir(to)?;
        let result = (|| {
            for entry in fs::read_dir(from)? {
                let entry = entry?;
                copy_new(
                    &entry.path(),
                    &to.join(entry.file_name()),
                    &fs::symlink_metadata(entry.path())?,
                )?;
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(to);
        }
        return result;
    }
    if !metadata.is_file() || from.file_name().is_some_and(|name| name == ".git") {
        return Err(std::io::Error::other("Cannot copy this entry"));
    }
    let mut source = fs::File::open(from)?;
    let mut target = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    let result = std::io::copy(&mut source, &mut target)
        .and_then(|_| target.set_permissions(metadata.permissions()));
    if result.is_err() {
        drop(target);
        let _ = fs::remove_file(to);
    }
    result
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both pointers are valid NUL-terminated paths for the duration of the call.
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    // SAFETY: both pointers are valid NUL-terminated paths for the duration of the call.
    #[cfg(target_os = "macos")]
    let result = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(from, to)
}
