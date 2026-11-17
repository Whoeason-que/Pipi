use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

const OUTPUT_LIMIT: u64 = 1024 * 1024;

#[derive(Clone)]
pub(super) struct GitLocation {
    pub(super) git_dir: PathBuf,
    pub(super) common_dir: PathBuf,
}

/// 固定 Git 命令；去掉环境注入，禁用可选锁、fsmonitor 与 hooks。
/// stdout 有硬上限，超时/超限会杀掉子进程，不能在远程请求中无限读输出。
pub(super) async fn git(
    dir: &Path,
    overrides: &[String],
    args: &[&str],
) -> Result<Vec<u8>, String> {
    git_with_input(dir, None, overrides, args, None).await
}

pub(super) async fn git_with_input(
    dir: &Path,
    location: Option<&GitLocation>,
    overrides: &[String],
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    command
        .current_dir(dir)
        .kill_on_drop(true)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    if let Some(location) = location {
        command
            .env("GIT_WORK_TREE", dir)
            .env("GIT_DIR", &location.git_dir)
            .env("GIT_COMMON_DIR", &location.common_dir);
    }
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1");
    command.args([
        "--no-pager",
        "--literal-pathspecs",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.untrackedCache=false",
        "-c",
        "maintenance.auto=false",
        "-c",
        "gc.auto=0",
    ]);
    for value in overrides {
        command.arg("-c").arg(value);
    }
    command.args(args);
    let mut child = command
        .spawn()
        .map_err(|e| format!("Cannot run Git: {e}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("Cannot read Git output")?
        .take(OUTPUT_LIMIT + 1);
    let mut stderr = child.stderr.take().ok_or("Cannot read Git diagnostics")?;
    let mut stdin = child.stdin.take();
    let operation = async {
        let mut output = Vec::new();
        let mut diagnostics = Vec::new();
        let read_stderr = async {
            (&mut stderr)
                .take(8192)
                .read_to_end(&mut diagnostics)
                .await?;
            tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await?;
            Ok::<_, std::io::Error>(())
        };
        let read_stdout = async {
            stdout
                .read_to_end(&mut output)
                .await
                .map_err(|e| e.to_string())?;
            if output.len() as u64 > OUTPUT_LIMIT {
                return Err("Git output exceeded 1 MiB, please use an external Git tool".into());
            }
            Ok(())
        };
        let write_stdin = async {
            if let (Some(mut writer), Some(input)) = (stdin.take(), input) {
                match writer.write_all(input).await {
                    Ok(()) => (),
                    Err(error) if error.kind() == std::io::ErrorKind::BrokenPipe => (),
                    Err(error) => return Err(error.to_string()),
                }
            }
            Ok(())
        };
        tokio::try_join!(
            read_stdout,
            async { read_stderr.await.map_err(|e| e.to_string()) },
            write_stdin,
        )?;
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            let message = String::from_utf8_lossy(&diagnostics);
            return Err(if message.trim().is_empty() {
                "Git command failed".into()
            } else {
                message.trim().into()
            });
        }
        Ok(output)
    };
    match tokio::time::timeout(Duration::from_secs(8), operation).await {
        Ok(Ok(output)) => Ok(output),
        result => {
            let _ = child.kill().await;
            match result {
                Ok(Err(error)) => Err(error),
                _ => Err("Git execution timed out, please use an external Git tool".into()),
            }
        }
    }
}
