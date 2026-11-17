//! 用户工作区的文件与 Git 操作。桌面与 Web 共用路径边界、限额和版本身份。

mod file_actions;
mod files;
mod git;
mod paths;

pub use file_actions::{WorkspaceFileOperation, file_action};
pub use files::{
    WorkspaceEntry, WorkspaceFile, WorkspaceListing, find_files, list_files, preview_file,
};
pub use git::{
    WorkspaceChange, WorkspaceChanges, WorkspaceDiff, WorkspaceDiffMode, WorkspaceGitCommit,
    WorkspaceGitCommitFile, WorkspaceGitOperation, WorkspaceRepoInfo, changes, commit_diff,
    commit_files, diff, diff_with_mode, git_action, history,
};
