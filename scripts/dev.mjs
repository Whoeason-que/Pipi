// 唯一的开发入口：`npm run dev`。
//
// 安装的桌面图标直接执行这个脚本，只多设一个环境变量（PIPI_DESKTOP_NO_WATCH=1），
// 所以两种启动方式共用一套逻辑，区别只剩「要不要监听/热更新、要不要独立构建目录」：
// - 常规开发：默认 target/，Rust 与 Vite 都监听，HMR 开启。
// - 桌面源码入口：flock 单实例 + target/pipi-desktop/ + 源码摘要清理 + `--no-watch`。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_DIR = join(root, "apps/tauri");
const KERNEL_MANIFEST = join(root, "kernel/Cargo.toml");
const TAURI_CONFIG = "pipi/tauri.conf.json";
const LOG_PATH = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "pipi", "desktop-dev.log");

export function isDesktopDev(env = process.env) {
  return env.PIPI_DESKTOP_NO_WATCH === "1";
}

export function desktopPaths(projectRoot = root) {
  const target = join(projectRoot, "target/pipi-desktop");
  return { target, lock: join(target, ".pipi-launch.lock") };
}

export function tauriDevArgs(desktop = false) {
  return ["dev", "--config", TAURI_CONFIG, ...(desktop ? ["--no-watch"] : [])];
}

function localBin(name) {
  const bin = join(APP_DIR, "node_modules/.bin", process.platform === "win32" ? `${name}.cmd` : name);
  return existsSync(bin) ? bin : name;
}

function run(command, args, env, cwd = root) {
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** 图标启动时输出只进日志文件，失败要冒泡到桌面，否则就是「点了没反应」。 */
function fail(message, status = 1) {
  console.error(message);
  if (isDesktopDev()) {
    spawnSync("notify-send", ["--app-name=Pipi", "Pipi", message], { stdio: "ignore" });
  }
  process.exit(status);
}

export function devEnv(desktop, projectRoot = root, base = process.env) {
  return {
    ...base,
    CARGO_TARGET_DIR: desktop ? desktopPaths(projectRoot).target : join(projectRoot, "target"),
  };
}

function main() {
  const desktop = isDesktopDev();
  const env = devEnv(desktop, root);
  const paths = desktopPaths(root);

  // flock 只包一次：拿不到锁说明桌面上已经有一个启动流程在跑。
  if (desktop && !process.env.PIPI_DESKTOP_LOCKED) {
    mkdirSync(paths.target, { recursive: true });
    const held = spawnSync(
      "flock",
      ["--nonblock", "--conflict-exit-code", "7", paths.lock, process.execPath, fileURLToPath(import.meta.url)],
      { cwd: root, env: { ...env, PIPI_DESKTOP_LOCKED: "1" }, stdio: "inherit" },
    );
    if (held.error) throw held.error;
    if (held.status === 7) fail("Pipi is already launching; wait for it or quit it first.", 7);
    process.exit(held.status ?? 1);
  }

  if (desktop) {
    // 内容摘要变了就清掉本仓库 crate 的缓存，并拒绝在已有 Pipi 运行时再起一个。
    const status = run(process.execPath, [join(root, "scripts/prepare-desktop-dev.mjs")], env);
    if (status !== 0) fail(`Pipi could not start. Log: ${LOG_PATH}`, status);
  }
  const build = run("cargo", ["build", "--manifest-path", KERNEL_MANIFEST, "-p", "pipi-sandbox"], env);
  if (build !== 0) fail(`Pipi could not build the sandbox helper. Log: ${LOG_PATH}`, build);
  const sidecar = run(process.execPath, [join(root, "scripts/prepare-sidecar.mjs"), "debug"], env);
  if (sidecar !== 0) fail(`Pipi could not prepare the sidecar. Log: ${LOG_PATH}`, sidecar);
  process.exit(run(localBin("tauri"), tauriDevArgs(desktop), env, APP_DIR));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    fail(`Pipi dev failed: ${error.message}. Log: ${LOG_PATH}`);
  }
}
