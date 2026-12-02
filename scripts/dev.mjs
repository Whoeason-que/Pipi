// 唯一的开发入口：`npm run dev`。
//
// 桌面图标也执行同一个命令（在 apps/tauri 下），所以只有一套行为：
// 共享仓库根 `target/`、一个 Vite 端口 1420、一个 Pipi 实例。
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

export function tauriDevArgs() {
  return ["dev", "--config", TAURI_CONFIG];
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

function fail(message, status = 1) {
  console.error(message);
  process.exit(status);
}

/** 所有开发启动共用一把锁：第二个 `npm run dev` 直接退出，不再重复编译/起窗口。 */
function acquireDevLock(env) {
  if (process.env.PIPI_DEV_LOCKED === "1" || process.platform === "win32") return;
  mkdirSync(join(root, "target"), { recursive: true });
  const held = spawnSync(
    "flock",
    ["--nonblock", "--conflict-exit-code", "7", join(root, "target", ".pipi-dev.lock"), process.execPath, fileURLToPath(import.meta.url)],
    { cwd: root, env: { ...env, PIPI_DEV_LOCKED: "1" }, stdio: "inherit" },
  );
  if (held.error) throw held.error;
  if (held.status === 7) fail("Pipi dev is already running; quit it before starting another.", 7);
  process.exit(held.status ?? 1);
}

function main() {
  const env = { ...process.env, CARGO_TARGET_DIR: join(root, "target") };
  acquireDevLock(env);

  const build = run("cargo", ["build", "--manifest-path", KERNEL_MANIFEST, "-p", "pipi-sandbox"], env);
  if (build !== 0) fail(`Pipi could not build the sandbox helper. Log: ${LOG_PATH}`, build);
  const sidecar = run(process.execPath, [join(root, "scripts/prepare-sidecar.mjs"), "debug"], env);
  if (sidecar !== 0) fail(`Pipi could not prepare the sidecar. Log: ${LOG_PATH}`, sidecar);
  process.exit(run(localBin("tauri"), tauriDevArgs(), env, APP_DIR));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    fail(`Pipi dev failed: ${error.message}. Log: ${LOG_PATH}`);
  }
}
