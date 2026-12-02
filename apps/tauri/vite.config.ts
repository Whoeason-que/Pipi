import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 只有一个开发端口：1420 只服务 Tauri 窗口（普通浏览器打开显示入口提示）。
// 演示数据不再有独立模式，dev-mock 仅作为 ui-tests 的浏览器 fixture 使用。
const TAURI_DEV_PORT = 1420;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: TAURI_DEV_PORT,
    strictPort: true,
    // 监听所有网卡：手机等局域网设备可用 http://<本机IP>:<端口> 访问（仅开发模式生效）
    host: true,
    // 忽略可能落在 Vite root 内的构建产物与上游快照
    watch: { ignored: ["**/target/**", "**/reference/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  // reference/ 内的上游 HTML 不是应用入口，避免扫描它们的独立依赖树。
  optimizeDeps: { entries: ["index.html"] },
  build: {
    target: "chrome105",
    minify: "esbuild",
    sourcemap: false,
  },
});
