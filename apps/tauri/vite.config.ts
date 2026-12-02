import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 端口即模式：1420 只服务 Tauri 窗口（真实 IPC），1422 是浏览器演示模式
// （`npm run dev:mock`，内存桩数据）。两者不共用端口，避免在普通浏览器里
// 静默拿到演示数据。
const TAURI_DEV_PORT = 1420;
const BROWSER_MOCK_PORT = 1422;

export default defineConfig(({ mode }) => {
  const mock = mode === "mock";
  return {
    plugins: [react()],
    clearScreen: false,
    server: {
      port: mock ? BROWSER_MOCK_PORT : TAURI_DEV_PORT,
      strictPort: true,
      // 监听所有网卡：手机等局域网设备可用 http://<本机IP>:<端口> 访问（仅开发模式生效）
      host: true,
      // 忽略可能落在 Vite root 内的构建产物与上游快照：数量庞大且无需 HMR
      //（真正耗 inotify 的仓库根 target/、reference/ 已在 root 之外，不会进入 watch）
      watch: process.env.PIPI_DESKTOP_NO_WATCH === "1"
        ? null
        : { ignored: ["**/target/**", "**/reference/**"] },
      hmr: process.env.PIPI_DESKTOP_NO_WATCH === "1" ? false : undefined,
    },
    envPrefix: ["VITE_", "TAURI_ENV_*"],
    // reference/ 内的上游 HTML 不是应用入口，避免扫描它们的独立依赖树。
    optimizeDeps: { entries: ["index.html"] },
    build: {
      target: "chrome105",
      minify: "esbuild",
      sourcemap: false,
    },
  };
});
