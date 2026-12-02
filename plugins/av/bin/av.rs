//! av CLI 入口（薄壳：参数分发在 `pipi_av::av::cli`）。

fn main() -> std::process::ExitCode {
    pipi_av::av::run_cli()
}
