import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { I18nProvider, getDefaultLocale } from "./i18n";
// xterm 的结构样式必须先于自有样式加载，终端配色/尺寸由 terminal.css 接管。
import "@xterm/xterm/css/xterm.css";
import "./styles.css";

import { isTauriRuntime } from "./platform";
import { applyTheme, getInitialThemeId } from "./theme";

// 渲染前应用缓存的主题与语言，避免首帧闪烁（真实设置由 get_settings 校准）
applyTheme(getInitialThemeId());
document.documentElement.lang = getDefaultLocale();

// 开发端口即模式（见 vite.config.ts）：
// - 1420（`npm run dev` / `dev:web`）只服务 Tauri 窗口，IPC 由桌面壳注入；
// - 1422（`npm run dev:mock`，vite mode=mock）才装内存演示桩。
// 普通浏览器打开 1420 时不再静默变成演示数据，只渲染一张入口提示。
// 两个分支都动态 import：演示数据/提示卡不进生产 bundle。
async function mount() {
  const root = document.getElementById("root") as HTMLElement;
  if (import.meta.env.DEV && !isTauriRuntime()) {
    if (import.meta.env.MODE === "mock") {
      // 开发桩先于 App 的鉴权/事件订阅安装，避免误连真实 Web 端点并显示断开。
      const { installDevMock } = await import("./dev-mock");
      installDevMock();
    } else {
      const { renderDevServerNotice } = await import("./dev-notice");
      renderDevServerNotice(root);
      return;
    }
  }
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <I18nProvider>
        <AppErrorBoundary>
          <App />
        </AppErrorBoundary>
      </I18nProvider>
    </React.StrictMode>,
  );
}
void mount();

