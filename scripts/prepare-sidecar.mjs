// Tauri 的 externalBin 需要 `binaries/<name>-<target-triple>` 在配置目录里。
// 这个脚本把 cargo 刚构建好的 helper 复制成 Tauri 期望的名字。
//
// 用法：node scripts/prepare-sidecar.mjs [debug|release] [target-triple]
// 交叉编译或 `tauri build --target <triple>` 时传第三个参数（或 PIPI_TARGET），
// 否则 externalBin 会按 host triple 找不到文件。

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const profile = process.argv[2] === "release" ? "release" : "debug";
const isWindows = process.platform === "win32";
const exe = isWindows ? "pipi-sandbox.exe" : "pipi-sandbox";
const targetDir = process.env.CARGO_TARGET_DIR ?? join(root, "target");

const version = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
const host = /^host: (.+)$/m.exec(version)?.[1];
if (!host) {
  console.error("sidecar: 无法从 rustc -vV 读取 host target");
  process.exit(1);
}
const triple = process.argv[3] || process.env.PIPI_TARGET || host;
const source = triple === host
  ? join(targetDir, profile, exe)
  : join(targetDir, triple, profile, exe);

if (!existsSync(source)) {
  console.error(`sidecar: 找不到 ${source}，请先 cargo build --target ${triple} -p pipi-sandbox`);
  process.exit(1);
}

const destinationDir = join(root, "apps", "tauri", "pipi", "binaries");
mkdirSync(destinationDir, { recursive: true });
const destination = join(
  destinationDir,
  isWindows ? `pipi-sandbox-${triple}.exe` : `pipi-sandbox-${triple}`,
);
copyFileSync(source, destination);
console.log(`sidecar: ${source} -> ${destination}`);
