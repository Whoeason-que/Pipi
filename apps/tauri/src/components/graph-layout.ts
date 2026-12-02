export interface GraphNode {
  id: string;
  parentIds: readonly string[];
}

interface GraphLane {
  key: number;
  targetId: string;
  color: string;
}

export interface GraphLayoutRow {
  id: string;
  input: readonly GraphLane[];
  output: readonly GraphLane[];
  circleIndex: number;
  color: string;
  parentCount: number;
  missingParent: boolean;
}

/** 泳道线一律中性灰：颜色只留给会话状态与当前分支，避免侧栏变成彩带。 */
const laneColors = ["var(--graph-lane-1)", "var(--graph-lane-2)", "var(--graph-lane-3)"];

/** Nodes arrive in display order, with each child before its visible parents. */
export function layoutGraph(nodes: readonly GraphNode[]): GraphLayoutRow[] {
  const remaining = new Set(nodes.map(node => node.id));
  let lanes: GraphLane[] = [];
  let nextKey = 0;
  const newLane = (targetId: string): GraphLane => {
    const key = nextKey++;
    return { key, targetId, color: laneColors[key % laneColors.length] };
  };

  return nodes.map(({ id, parentIds }) => {
    remaining.delete(id);
    const input = lanes;
    const incoming = input.findIndex(lane => lane.targetId === id);
    const circleIndex = incoming < 0 ? input.length : incoming;
    const active = input[circleIndex] ?? newLane(id);
    const parents = [...new Set(parentIds)];
    const visibleParents = parents.filter(parent => remaining.has(parent));
    const output = input.filter(lane => lane.targetId !== id);

    // Keep parallel edges until their shared parent is reached. This preserves
    // sibling session forks as well as the two paths through a Git merge.
    const outgoing = visibleParents.map((targetId, index) =>
      index === 0 ? { ...active, targetId } : newLane(targetId));
    output.splice(circleIndex, 0, ...outgoing);
    lanes = output;
    return {
      id, input, output, circleIndex, color: active.color,
      parentCount: outgoing.length,
      missingParent: visibleParents.length !== parents.length,
    };
  });
}

export function graphLaneCount(row: GraphLayoutRow): number {
  return Math.max(row.input.length, row.output.length, row.circleIndex + 1);
}
