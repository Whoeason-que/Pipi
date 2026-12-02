import { useCallback, useState, type ReactNode } from "react";
import ConfirmModal from "./ConfirmModal";

export type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel?: string;
  busyLabel?: string;
  /** 异步确认：失败时留在框内展示错误（ConfirmModal 契约），成功才关闭。 */
  onConfirm: () => void | Promise<void>;
};

/**
 * 确认弹窗的托管接线。confirm({...}) 打开弹窗，把返回的 confirmElement
 * 渲染进组件树即可——不再需要每个调用点各写一份 target state、
 * onCancel 接线与 `{target && <ConfirmModal …/>}` 块。确认动作在调用处
 * 用闭包捕获上下文（如待删除项），消除「目标 state 过期」这一类 bug。
 */
export function useConfirm(): {
  confirm: (request: ConfirmRequest) => void;
  confirmElement: ReactNode;
} {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const confirm = useCallback((next: ConfirmRequest) => setRequest(() => next), []);
  const close = useCallback(() => setRequest(null), []);
  return {
    confirm,
    confirmElement: request ? <ConfirmModal {...request} onCancel={close} /> : null,
  };
}
