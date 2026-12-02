import { graphLaneCount, type GraphLayoutRow } from "./graph-layout";

const laneWidth = 11;
const height = 22;
const middle = height / 2;
const laneX = (lane: number) => laneWidth * (lane + 1);

function line(from: number, to: number, start: number, end: number) {
  const x1 = laneX(from);
  const x2 = laneX(to);
  if (from === to) return `M ${x1} ${start} V ${end}`;
  const bend = (start + end) / 2;
  return `M ${x1} ${start} C ${x1} ${bend} ${x2} ${bend} ${x2} ${end}`;
}

export function GraphRow({ row, current = false, continuation = false, lanes = graphLaneCount(row) }: {
  row: GraphLayoutRow;
  current?: boolean;
  continuation?: boolean;
  lanes?: number;
}) {
  const width = laneWidth * (lanes + 1);
  const { input, output, circleIndex: dot } = row;
  const paths: { key: string; d: string; color: string }[] = [];
  if (continuation) {
    output.forEach((lane, index) => paths.push({
      key: `continue-${lane.key}`, d: line(index, index, 0, height), color: lane.color,
    }));
  } else {
    const destinations = new Map(output.map((lane, index) => [lane.key, index]));
    input.forEach((lane, index) => {
      if (lane.targetId === row.id) {
        paths.push({ key: `in-${lane.key}`, d: line(index, dot, 0, middle), color: lane.color });
      } else {
        const next = destinations.get(lane.key);
        if (next !== undefined) {
          paths.push({ key: `pass-${lane.key}`, d: line(index, next, 0, height), color: lane.color });
        }
      }
    });
    output.slice(dot, dot + row.parentCount).forEach((lane, index) => paths.push({
      key: `parent-${lane.key}`, d: line(dot, dot + index, middle, height), color: lane.color,
    }));
  }

  return <span className="graph-row" style={{ width }} aria-hidden="true">
    <svg className="graph-lines" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      {paths.map(path => <path key={path.key} d={path.d} fill="none" style={{ stroke: path.color }}
        strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
    </svg>
    {!continuation && dot < lanes && <span className={`graph-marker${current ? " current" : ""}${row.missingParent ? " boundary" : ""}`}
      style={{ left: laneX(dot), color: current ? "var(--accent)" : row.color }} />}
  </span>;
}
