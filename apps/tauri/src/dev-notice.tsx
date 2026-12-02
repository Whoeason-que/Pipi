// 只有普通浏览器打开 Tauri 开发端口（1420）时才会渲染：这里没有宿主 IPC，
// 也不该静默降级成演示数据，所以只留一张说明「去哪个端口」的卡片。
import type { CSSProperties } from "react";
import ReactDOM from "react-dom/client";

const styles = {
  page: {
    minHeight: "100vh",
    display: "grid",
    placeItems: "center",
    padding: "24px",
  },
  card: {
    width: "min(100%, 560px)",
    display: "grid",
    gap: "16px",
    padding: "24px",
    border: "1px solid var(--line)",
    borderRadius: "16px",
    background: "var(--card)",
  },
  title: { margin: 0, fontSize: "var(--text-lg)", fontWeight: "var(--weight-semibold)" },
  paragraph: { margin: 0, color: "var(--muted)", fontSize: "var(--text-sm)", lineHeight: "var(--leading-relaxed)" },
  list: { margin: 0, padding: 0, display: "grid", gap: "12px", listStyle: "none" },
  item: { display: "grid", gap: "4px", padding: "12px", border: "1px solid var(--line)", borderRadius: "12px" },
  label: { fontSize: "var(--text-sm)", fontWeight: "var(--weight-medium)" },
  command: {
    fontFamily: "var(--font-mono)",
    fontSize: "var(--text-sm)",
    color: "var(--accent-text)",
    wordBreak: "break-all",
  },
  note: { margin: 0, color: "var(--faint)", fontSize: "var(--text-xs)", lineHeight: "var(--leading-normal)" },
} satisfies Record<string, CSSProperties>;

function DevServerNotice() {
  return (
    <div style={styles.page}>
      <div style={styles.card}>
        <h1 style={styles.title}>这是桌面窗口的开发端口</h1>
        <p style={styles.paragraph}>
          普通浏览器里没有 Pipi 宿主后端，所以这里不渲染界面，也不给演示数据。
        </p>
        <ul style={styles.list}>
          <li style={styles.item}>
            <span style={styles.label}>调 UI（内存演示数据）</span>
            <code style={styles.command}>npm run dev:mock → http://localhost:1422</code>
          </li>
          <li style={styles.item}>
            <span style={styles.label}>用真实数据</span>
            <code style={styles.command}>npm run dev（桌面窗口）</code>
          </li>
          <li style={styles.item}>
            <span style={styles.label}>在浏览器里用真实数据</span>
            <code style={styles.command}>设置 → 远程访问，然后打开该端口并输入令牌</code>
          </li>
        </ul>
        <p style={styles.note}>
          1420 只服务 Tauri 窗口；演示模式由 <code>npm run dev:mock</code> 单独占用 1422。
        </p>
      </div>
    </div>
  );
}

export function renderDevServerNotice(root: HTMLElement): void {
  ReactDOM.createRoot(root).render(<DevServerNotice />);
}
