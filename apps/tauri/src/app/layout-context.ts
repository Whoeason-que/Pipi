import { createContext } from "react";

/** 顶栏右栏开关：由当前页面登记（右栏内容归页面所有），切页即撤销。 */
export interface RightPanelControl {
  open: boolean;
  toggle: () => void;
  label: string;
  badge?: boolean;
}

export interface LayoutValue {
  navigationOpen: boolean;
  closeNavigation: () => void;
  toggleNavigation: () => void;
  /** 当前页面登记的右栏开关；页面用 key 登记，顶栏只取当前视图那一份。 */
  rightPanel: RightPanelControl | null;
  registerRightPanel: (key: string, control: RightPanelControl | null) => void;
}

/** 仅协调界面抽屉，不参与宿主事件和会话生命周期。 */
export const LayoutContext = createContext<LayoutValue>({
  navigationOpen: false,
  closeNavigation: () => {},
  toggleNavigation: () => {},
  rightPanel: null,
  registerRightPanel: () => {},
});
