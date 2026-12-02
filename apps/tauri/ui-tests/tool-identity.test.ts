import assert from "node:assert/strict";
import test from "node:test";
import { parseToolName } from "../src/chat/tool-identity.ts";

test("MCP tool names split into server and tool", () => {
  const identity = parseToolName("mcp__filesystem__read_file");
  assert.equal(identity.kind, "mcp");
  assert.equal(identity.server, "filesystem");
  assert.equal(identity.tool, "read_file");
  assert.equal(identity.display, "filesystem / read_file");
  assert.equal(identity.short, "read_file");
});

test("built-in tool names stay untouched", () => {
  const identity = parseToolName("read");
  assert.equal(identity.kind, "builtin");
  assert.equal(identity.display, "read");
  assert.equal(identity.short, "read");
});

test("hashed or ambiguous MCP wire names fall back to the raw name", () => {
  // 宿主在名字含 `__` / 超长 / 首尾下划线时会追加 `_<8 位 hash>`，无法无损还原。
  assert.equal(
    parseToolName("mcp__my__server__echo_deadbeef").display,
    "mcp__my__server__echo_deadbeef",
  );
  assert.equal(
    parseToolName("mcp__server__tool_with__delimiter").kind,
    "builtin",
  );
  assert.equal(parseToolName("mcp__server").kind, "builtin");
});
