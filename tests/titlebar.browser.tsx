import { useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "../src/i18n";
import AppTitleBar from "../src/app/AppTitleBar";
import type { WorkspaceInfo } from "../src/app/workspaces";
import "../src/styles.css";

// 模拟 Tauri 运行时与窗口操作
interface WindowActionLog {
  time: string;
  action: string;
}

const mockWorkspaces: WorkspaceInfo[] = [
  { path: "/home/whoeason/Desktop/code/Pipi", name: "Pipi", agentCount: 3 },
  { path: "/home/whoeason/Desktop/code/frontend-app", name: "frontend-app", agentCount: 1 },
  { path: "/home/whoeason/Desktop/code/ai-agent", name: "ai-agent", agentCount: 2 },
];

function Fixture() {
  const [logs, setLogs] = useState<WindowActionLog[]>([]);
  const [paletteCount, setPaletteCount] = useState(0);
  const [activeWorkspace, setActiveWorkspace] = useState("all");
  const [title, setTitle] = useState("coder · #42 前端重构");

  const addLog = (action: string) => {
    const time = new Date().toLocaleTimeString();
    setLogs((prev) => [{ time, action }, ...prev.slice(0, 15)]);
  };

  return (
    <I18nProvider>
      <div style={{ padding: "20px", display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>TitleBar 菜单栏与 Workspaces 切换测试</h2>

        {/* 模拟应用程序顶层容器 */}
        <div
          className="app"
          style={{
            border: "1px solid var(--nav-divider)",
            borderRadius: "8px",
            overflow: "hidden",
            boxShadow: "var(--shadow)",
            height: "280px",
          }}
        >
          <AppTitleBar
            title={title}
            workspaces={mockWorkspaces}
            activeWorkspace={activeWorkspace}
            onSelectWorkspace={(ws) => {
              setActiveWorkspace(ws);
              addLog(`切换工作区至: ${ws}`);
            }}
            onOpenHome={() => {
              addLog("点击了 Pipi 品牌菜单 (返回首页)");
            }}
            onOpenPalette={() => {
              setPaletteCount((c) => c + 1);
              addLog("触发了全局快速搜索面板 (⌘ K)");
            }}
          />

          <div className="app-body" style={{ padding: "16px", background: "var(--bg)", color: "var(--fg)" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <p>这是模拟应用主内容区域。顶栏为自定义无边框标题栏，包含 Pipi 与 Workspaces 菜单。</p>
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <span>当前全局工作区: <strong id="current-ws" style={{ color: "var(--accent)" }}>{activeWorkspace}</strong></span>
                <span>Command Center 打开次数: <strong id="palette-count">{paletteCount}</strong></span>
              </div>
            </div>
          </div>
        </div>

        {/* 操作日志与交互检查 */}
        <div style={{ background: "var(--panel)", padding: "12px", borderRadius: "6px", border: "1px solid var(--line)" }}>
          <h4 style={{ margin: "0 0 8px 0" }}>交互事件日志</h4>
          <div id="action-logs" style={{ maxHeight: "140px", overflowY: "auto", fontFamily: "monospace", fontSize: "12px" }}>
            {logs.length === 0 ? (
              <span style={{ color: "var(--faint)" }}>点击顶栏左侧的 "Workspaces" 展开下拉菜单测试工作区切换...</span>
            ) : (
              logs.map((log, idx) => (
                <div key={idx} style={{ padding: "2px 0" }}>
                  <span style={{ color: "var(--muted)" }}>[{log.time}]</span>{" "}
                  <strong style={{ color: "var(--accent)" }}>{log.action}</strong>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
