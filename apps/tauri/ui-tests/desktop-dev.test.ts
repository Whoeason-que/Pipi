import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { mockDevArgs, tauriDevArgs } from "../../../scripts/dev.mjs";

const root = resolve(import.meta.dirname, "..");

test("dev entrypoint has one command with a mock sidecar", () => {
  assert.deepEqual(tauriDevArgs(), ["dev", "--config", "pipi/tauri.conf.json"]);
  assert.deepEqual(mockDevArgs(), ["--mode", "mock", "--port", "1422", "--strictPort"]);
});

test("vite mock mode listens on 1422", () => {
  const code = 'import {resolveConfig} from "vite"; const c=await resolveConfig({mode:"mock"},"serve"); console.log(c.server.port);';
  const port = execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, encoding: "utf8" }).trim();
  assert.equal(port, "1422");
});

test("desktop shortcut runs npm run dev inside the app directory", { skip: process.platform !== "linux" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "pipi-dev-shortcut-"));
  try {
    const output = join(dir, "pipi.desktop");
    execFileSync(process.execPath, [join(root, "../../scripts/install-desktop.mjs"), output]);
    const shortcut = readFileSync(output, "utf8");
    assert.match(shortcut, /^Exec=\/bin\/sh -c .*npm run dev/m);
    assert.doesNotMatch(shortcut, /PIPI_DESKTOP_NO_WATCH|pipi-desktop/);
    assert.ok(shortcut.includes(`Path=${resolve(root, "../..")}`));
    const validation = spawnSync("desktop-file-validate", [output], { encoding: "utf8" });
    if (!validation.error) assert.equal(validation.status, 0, validation.stderr);

    // Exercise GIO's real two-stage Exec parsing with a fake npm, never Pipi.
    const bin = join(dir, ".local/bin");
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, "npm");
    writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$*" > "$HOME/shortcut-args"\n');
    chmodSync(fake, 0o755);
    const launched = spawnSync("gio", ["launch", output], {
      encoding: "utf8", env: { ...process.env, HOME: dir, XDG_CACHE_HOME: join(dir, "cache") },
    });
    if (!launched.error) {
      assert.equal(launched.status, 0, launched.stderr);
      const result = join(dir, "shortcut-args");
      for (let n = 0; n < 50 && !existsSync(result); n++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      assert.equal(readFileSync(result, "utf8").trim(), "run dev");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
