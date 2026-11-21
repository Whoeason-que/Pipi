import assert from "node:assert/strict";
import test from "node:test";
import { NavigationMemory } from "../src/app/navigation-memory.ts";
import type { SessionController } from "../src/session-controller.ts";
import type { AgentDefinition } from "../src/types.ts";

const agents = [
  { name: "main", subagent: false },
  { name: "helper", subagent: true },
] as AgentDefinition[];
const controller = {} as SessionController;

test("记住 Agent 分区最后的页面，临时页面不覆盖记忆", () => {
  const memory = new NavigationMemory();
  const chat = { kind: "chat", agentName: "main", sessionId: "one" } as const;
  memory.remember(chat);
  memory.remember({ kind: "files", agentName: null });
  memory.remember({ kind: "settings" });
  assert.deepEqual(memory.restore(agents), chat);
  assert.deepEqual(memory.restore([agents[1]]), { kind: "home" });
  assert.deepEqual(memory.restore(agents), chat, "过滤工作区不会抹掉原记忆");
});

test("后台换会话 ID、归档和删除只更新对应 Agent 的记忆", () => {
  const memory = new NavigationMemory();
  memory.remember({ kind: "chat", agentName: "main", sessionId: "old" });
  assert.equal(memory.rekey("main", "old", "new", controller), true);
  assert.deepEqual(memory.restore(agents), { kind: "chat", agentName: "main", sessionId: "new" });
  memory.forgetSession("main", "new");
  assert.deepEqual(memory.restore(agents), { kind: "agent", agentName: "main" });
  memory.forgetAgent("main");
  assert.deepEqual(memory.restore(agents), { kind: "home" });
});

test("新会话的迟到身份不会覆盖同一 Agent 随后创建的另一个草稿", () => {
  const memory = new NavigationMemory();
  const earlier = {} as SessionController;
  const later = {} as SessionController;
  memory.remember({ kind: "chat", agentName: "main", sessionId: null });
  memory.bindController("main", null, earlier);
  memory.unbindDraft("main");
  memory.remember({ kind: "chat", agentName: "main", sessionId: null });
  memory.bindController("main", null, later);
  assert.equal(memory.rekey("main", null, "earlier", earlier), false);
  assert.equal(memory.controllerFor("main", null), later);
  assert.equal(memory.rekey("main", null, "later", later), true);
  assert.deepEqual(memory.restore(agents), { kind: "chat", agentName: "main", sessionId: "later" });
});
