//! 手工校验一个 `automation.json`：
//!
//! ```text
//! cargo run -p pipi-automation --example validate -- <path>
//! ```
//!
//! 成功打印 `ok <id> <revision>`，失败把全部字段错误打到 stderr 并以 1 退出。

use std::path::PathBuf;
use std::process::ExitCode;

use pipi_automation::{definition_revision, validate};

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    let Some(path) = args.next().map(PathBuf::from) else {
        eprintln!("usage: validate <automation.json>");
        return ExitCode::from(2);
    };
    if args.next().is_some() {
        eprintln!("usage: validate <automation.json>");
        return ExitCode::from(2);
    }

    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("cannot read {}: {error}", path.display());
            return ExitCode::FAILURE;
        }
    };
    let definition: pipi_protocol::automation::AutomationDefinition =
        match serde_json::from_slice(&bytes) {
            Ok(definition) => definition,
            Err(error) => {
                eprintln!("invalid JSON in {}: {error}", path.display());
                return ExitCode::FAILURE;
            }
        };
    if let Err(errors) = validate(&definition) {
        for error in errors {
            eprintln!("{error}");
        }
        return ExitCode::FAILURE;
    }
    println!("ok {} {}", definition.id, definition_revision(&definition));
    ExitCode::SUCCESS
}
