import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 一个命令、两个端口：
// - 1420 只服务 Tauri 窗口（普通浏览器打开显示入口提示）；
// - 1422 是 `npm run dev` 顺带启动的 mock 演示（内存桩，不读写 ~/.pipi）。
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
      // 忽略可能落在 Vite root 内的构建产物与上游快照
      watch: { ignored: ["**/target/**", "**/reference/**"] },
    },
    // 两种模式共用 node_modules/.vite 会在缓存元数据上互相覆盖，分开更稳。
    cacheDir: mock ? "node_modules/.vite-mock" : "node_modules/.vite",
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
