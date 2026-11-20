import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSessionTree,
  findSessionTree,
  sessionTreeEntries,
  sessionTreeLogRows,
  sessionTreeSize,
  visibleSessions,
  type SessionTreeNode,
} from "../src/chat/session-tree.ts";
import type { SessionSummaryView } from "../src/types.ts";

function session(
  id: string,
  lastActive: number,
  forkParentId?: string,
): SessionSummaryView {
  return {
    id,
    title: id,
    messageCount: 0,
    startedAt: 0,
    lastActive,
    forkParentId,
  };
}

function ids(nodes: SessionTreeNode[]): string[] {
  return nodes.flatMap((node) => [node.session.id, ...ids(node.children)]);
}

test("archive visibility hides the entire descendant chain and restores the full tree", () => {
  const sessions = [session("grandchild", 5, "child"), session("child", 4, "root"), session("root", 3), session("other", 2)];
  const archived = new Set(["root"]);
  assert.deepEqual(visibleSessions(sessions, archived, false).map((item) => item.id), ["other"]);
  const tree = buildSessionTree(visibleSessions(sessions, archived, true));
  assert.deepEqual(ids(tree), ["root", "child", "grandchild", "other"]);
  assert.deepEqual(visibleSessions(sessions, new Set(), false).map((item) => item.id), sessions.map((item) => item.id));
});

test("archive visibility hides only the affected branch and handles cycles", () => {
  const sessions = [session("a", 5, "b"), session("b", 4, "a"), session("child", 3, "root"), session("sibling", 2, "root"), session("root", 1)];
  assert.deepEqual(visibleSessions(sessions, new Set(["a", "child"]), false).map((item) => item.id), ["sibling", "root"]);
});

test("nests forks under their source and keeps independent branches as roots", () => {
  const tree = buildSessionTree([
    session("fork", 30, "source"),
    session("source", 20),
    session("other", 10),
  ]);
  assert.deepEqual(tree.map((node) => node.session.id), ["source", "other"]);
  assert.equal(tree[0].children[0].session.id, "fork");
  assert.equal(tree[0].missingParentId, undefined);
});

test("a fork whose source is gone becomes a root with the missing source id", () => {
  const tree = buildSessionTree([session("child", 10, "archived")]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].session.id, "child");
  assert.equal(tree[0].missingParentId, "archived");
});

test("chains nest and sibling order follows the input (lastActive desc)", () => {
  const tree = buildSessionTree([
    session("grandchild", 4, "child"),
    session("child", 3, "root"),
    session("root", 2),
    session("sibling", 1, "root"),
  ]);
  assert.equal(tree[0].session.id, "root");
  assert.deepEqual(
    tree[0].children.map((node) => node.session.id),
    ["child", "sibling"],
  );
  assert.equal(tree[0].children[0].children[0].session.id, "grandchild");
});

test("cycles terminate and every branch is rendered exactly once", () => {
  const tree = buildSessionTree([
    session("a", 2, "b"),
    session("b", 1, "a"),
  ]);
  assert.deepEqual(ids(tree).sort(), ["a", "b"]);
});

test("duplicate ids and self-parenting do not duplicate nodes", () => {
  const tree = buildSessionTree([
    session("a", 2),
    session("a", 1),
    session("self", 1, "self"),
  ]);
  assert.deepEqual(ids(tree), ["a", "self"]);
});

test("session tree entries open the newest node and sort by that activity", () => {
  const tree = buildSessionTree([
    session("fork-new", 30, "root"),
    session("root", 20),
    session("fork-old", 10, "root"),
    session("other", 5),
  ]);
  const entries = sessionTreeEntries(tree);
  assert.deepEqual(entries.map((entry) => entry.root.session.id), ["root", "other"]);
  assert.deepEqual(entries.map((entry) => entry.tip.session.id), ["fork-new", "other"]);
  assert.equal(sessionTreeSize(tree[0]), 3);
  assert.equal(sessionTreeSize(tree[1]), 1);
});

test("session tree entries keep archived forks out of the entry point", () => {
  const tree = buildSessionTree([
    session("fork-new", 30, "root"),
    session("root", 20),
    session("fork-old", 10, "root"),
  ]);
  const [entry] = sessionTreeEntries(tree, new Set(["fork-new"]));
  assert.equal(entry.tip.session.id, "root");
});

test("session tree entries fall back to the newest archived node when everything is archived", () => {
  const tree = buildSessionTree([
    session("fork-new", 30, "root"),
    session("root", 20),
  ]);
  const [entry] = sessionTreeEntries(tree, new Set(["fork-new", "root"]));
  assert.equal(entry.tip.session.id, "fork-new");
});

test("session tree entries keep a fork chain together when its source is outside the list", () => {
  const entries = sessionTreeEntries(buildSessionTree([
    session("nested", 3, "fork"),
    session("fork", 2, "active-source"),
    session("independent", 1),
  ]));
  assert.deepEqual(entries.map((entry) => entry.root.session.id), ["fork", "independent"]);
  assert.equal(entries[0].tip.session.id, "nested");
  assert.equal(entries[0].root.missingParentId, "active-source");
});

test("findSessionTree locates the root tree for a nested fork and misses unknown ids", () => {
  const tree = buildSessionTree([
    session("grandchild", 3, "child"),
    session("child", 2, "root"),
    session("root", 1),
    session("other", 0),
  ]);
  assert.equal(findSessionTree(tree, "grandchild")?.session.id, "root");
  assert.equal(findSessionTree(tree, "missing"), null);
});

function logOrder(root: SessionTreeNode): string[] {
  return sessionTreeLogRows(root).map((row) => row.node.session.id);
}

test("log rows put every node before its parent, like git log", () => {
  const [root] = buildSessionTree([
    session("grandchild", 3, "child"),
    session("child", 2, "root"),
    session("root", 1),
  ]);
  assert.deepEqual(logOrder(root), ["grandchild", "child", "root"]);
  assert.deepEqual(
    sessionTreeLogRows(root).map((row) => row.parentIds),
    [["child"], ["root"], []],
  );
});

test("log rows keep each fork subtree before the shared root", () => {
  const [root] = buildSessionTree([
    session("nested", 4, "fork-a"),
    session("fork-b", 3, "root"),
    session("fork-a", 2, "root"),
    session("root", 1),
  ]);
  assert.deepEqual(logOrder(root), ["fork-b", "nested", "fork-a", "root"]);
  assert.deepEqual(
    sessionTreeLogRows(root).map((row) => row.parentIds),
    [["root"], ["fork-a"], ["root"], []],
  );
});

test("log rows keep a missing parent as a dangling edge for the boundary marker", () => {
  const [root] = buildSessionTree([session("child", 10, "archived")]);
  assert.deepEqual(sessionTreeLogRows(root).map((row) => row.parentIds), [
    ["archived"],
  ]);
});
