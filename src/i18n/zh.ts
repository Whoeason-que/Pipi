import type { DeepPartial, I18nSchema } from "./en.ts";
import { automation } from "./locales/zh/automation.ts";
import { files } from "./locales/zh/files.ts";
import { agents } from "./locales/zh/agents.ts";
import { common } from "./locales/zh/common.ts";
import { nav } from "./locales/zh/nav.ts";
import { mcp } from "./locales/zh/mcp.ts";
import { app } from "./locales/zh/app.ts";
import { workspace } from "./locales/zh/workspace.ts";
import { chat } from "./locales/zh/chat.ts";
import { stats } from "./locales/zh/stats.ts";
import { terminal } from "./locales/zh/terminal.ts";
import { inspector } from "./locales/zh/inspector.ts";
import { settings } from "./locales/zh/settings.ts";
import { notifications } from "./locales/zh/notifications.ts";
import { remoteAccess } from "./locales/zh/remote-access.ts";
import { errors } from "./locales/zh/errors.ts";

/**
 * 中文翻译（部分覆盖即可）：缺失的键回退到 en。
 * 新增文案优先只加 en；补齐 zh 是显式投入，不是必需。
 */
export const zh: DeepPartial<I18nSchema> = {
  automation,
  files,
  agents,
  common,
  nav,
  mcp,
  app,
  workspace,
  chat,
  stats,
  terminal,
  inspector,
  settings,
  notifications,
  remoteAccess,
  errors,
};
