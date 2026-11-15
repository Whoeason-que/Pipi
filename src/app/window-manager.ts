import { isTauriRuntime } from "../platform.ts";

export interface WindowManager {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onResized: (callback: () => void) => Promise<() => void>;
}

export function getWindowManager(): WindowManager | null {
  if (!isTauriRuntime()) return null;

  return {
    async minimize() {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().minimize();
    },
    async toggleMaximize() {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().toggleMaximize();
    },
    async close() {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().close();
    },
    async isMaximized() {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      return await getCurrentWebviewWindow().isMaximized();
    },
    async onResized(callback) {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const unlisten = await getCurrentWebviewWindow().onResized(() => {
        callback();
      });
      return unlisten;
    },
  };
}
