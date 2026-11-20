import type { SessionSummaryView } from "../types";

/** Hide archived sessions and every descendant, including through multiple forks. */
export function visibleSessions(
  sessions: SessionSummaryView[],
  archivedIds: ReadonlySet<string>,
  showArchived: boolean,
): SessionSummaryView[] {
  if (showArchived) return sessions;
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return sessions.filter((session) => {
    const seen = new Set<string>();
    let id: string | undefined = session.id;
    while (id && !seen.has(id)) {
      if (archivedIds.has(id)) return false;
      seen.add(id);
      id = byId.get(id)?.forkParentId;
    }
    return true;
  });
}

/** 左栏会话仓库树的一个分支节点。 */
export interface SessionTreeNode {
  session: SessionSummaryView;
  children: SessionTreeNode[];
  /** 有 forkParentId 但父分支不在当前列表（已归档/删除）时的来源 id。 */
  missingParentId?: string;
}

/**
 * 把按 lastActive 降序的分支列表折成「分支 → 分叉子分支」树。
 *
 * - 父分支在本列表里才嵌套；父已归档/删除时保留 `missingParentId`，节点升为根。
 * - 同级保持输入顺序（Rust 已按 lastActive 降序）。
 * - 数据损坏形成环时，环上的节点会作为根各渲染一次，不会递归死循环。
 */
export function buildSessionTree(
  sessions: SessionSummaryView[],
): SessionTreeNode[] {
  const byId = new Map<string, SessionSummaryView>();
  for (const session of sessions) {
    if (!byId.has(session.id)) byId.set(session.id, session);
  }
  const children = new Map<string, SessionSummaryView[]>();
  const roots: Array<{ session: SessionSummaryView; missingParentId?: string }> = [];
  const seen = new Set<string>();
  for (const session of sessions) {
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    const parentId = session.forkParentId;
    if (parentId && parentId !== session.id && byId.has(parentId)) {
      const siblings = children.get(parentId) ?? [];
      siblings.push(session);
      children.set(parentId, siblings);
    } else {
      roots.push({
        session,
        missingParentId:
          parentId && parentId !== session.id && !byId.has(parentId)
            ? parentId
            : undefined,
      });
    }
  }

  const visited = new Set<string>();
  const build = (
    session: SessionSummaryView,
    missingParentId?: string,
  ): SessionTreeNode => {
    visited.add(session.id);
    const kids: SessionTreeNode[] = [];
    for (const child of children.get(session.id) ?? []) {
      if (!visited.has(child.id)) kids.push(build(child));
    }
    return { session, children: kids, missingParentId };
  };

  const tree = roots.map((root) => build(root.session, root.missingParentId));
  // 环（正常数据不会出现）：把没访问到的节点按输入顺序补成根，保证都能看见。
  for (const session of sessions) {
    if (!visited.has(session.id)) {
      tree.push(build(session, session.forkParentId));
    }
  }
  return tree;
}

/** 深度优先展开一棵会话树（父节点在前）。 */
export function sessionTreeNodes(node: SessionTreeNode): SessionTreeNode[] {
  return [node, ...node.children.flatMap(sessionTreeNodes)];
}

/** 一棵会话树的节点总数（含根）。 */
export function sessionTreeSize(node: SessionTreeNode): number {
  return 1 + node.children.reduce((total, child) => total + sessionTreeSize(child), 0);
}

/** git log 的一行：树节点 + 指向父会话的边（喂给 layoutGraph）。 */
export interface SessionLogRow {
  node: SessionTreeNode;
  /** 父会话 id；父不在列表里时保留 missingParentId，让 GraphRow 画断点标记。 */
  parentIds: string[];
}

/**
 * 把一棵会话树展平成 git log 的拓扑序：每个节点排在其父之前
 * （新分叉在上、首次会话在最后），与 layoutGraph 要求的输入序一致。
 */
export function sessionTreeLogRows(root: SessionTreeNode): SessionLogRow[] {
  const rows: SessionLogRow[] = [];
  const walk = (node: SessionTreeNode, parentIds: string[]) => {
    node.children.forEach((child) => walk(child, [node.session.id]));
    rows.push({ node, parentIds });
  };
  walk(root, root.missingParentId ? [root.missingParentId] : []);
  return rows;
}

export interface SessionTreeEntry {
  root: SessionTreeNode;
  /** 树内最近活跃的节点：左栏一行代表整棵树时显示它、点击进入它。 */
  tip: SessionTreeNode;
}

/**
 * 左栏的根会话行：每棵树一行，按树内最近活动倒序。
 * 归档分叉在还有可用节点时不作为入口；全部归档时才退回整棵树的最新节点。
 */
export function sessionTreeEntries(
  tree: SessionTreeNode[],
  archivedIds: ReadonlySet<string> = new Set(),
): SessionTreeEntry[] {
  return tree
    .map((root) => {
      const nodes = sessionTreeNodes(root);
      const live = archivedIds.size
        ? nodes.filter((node) => !archivedIds.has(node.session.id))
        : nodes;
      const pool = live.length ? live : nodes;
      const tip = pool.reduce((best, node) =>
        node.session.lastActive > best.session.lastActive ? node : best);
      return { root, tip };
    })
    .sort((left, right) => right.tip.session.lastActive - left.tip.session.lastActive);
}

/** 找到包含指定会话的那棵根树（右栏按当前会话定位）。 */
export function findSessionTree(
  tree: SessionTreeNode[],
  sessionId: string,
): SessionTreeNode | null {
  const contains = (node: SessionTreeNode): boolean =>
    node.session.id === sessionId || node.children.some(contains);
  return tree.find(contains) ?? null;
}
