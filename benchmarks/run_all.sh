#!/usr/bin/env bash
# Run both benchmark suites and print one combined score.
# Extra arguments go to run_mcp.py (e.g. --filter, --repeat).
# Set PIPI_BENCH_SKIP_BROWSER=1 on machines without a graphical session.
set -uo pipefail
cd "$(dirname "$0")/.."

stamp=$(date +%Y%m%d-%H%M%S)
mcp_results=benchmarks/results/$stamp-mcp
browser_results=benchmarks/results/$stamp-browser

python3 benchmarks/run_mcp.py --no-strict --results "$mcp_results" "$@"

if [[ "${PIPI_BENCH_SKIP_BROWSER:-0}" == "1" ]]; then
  echo "browser suite skipped (PIPI_BENCH_SKIP_BROWSER=1)"
  browser_results=
else
  PIPI_BENCH_RESULTS="$browser_results" bash benchmarks/run_browser.sh
fi

python3 - "$mcp_results" "$browser_results" <<'PY'
import json
import sys
from pathlib import Path

rows = []
total_points = total_earned = total_passed = total_tasks = 0
missing = False
for suite, directory in (("mcp", sys.argv[1]), ("browser", sys.argv[2])):
    if not directory:
        continue
    report = Path(directory) / "report.json"
    if not report.is_file():
        rows.append((suite, 0, 0, 0, 0, "missing report"))
        missing = True
        continue
    totals = json.loads(report.read_text())["totals"]
    total_points += totals["points"]
    total_earned += totals["earned"]
    total_passed += totals["passed"]
    total_tasks += totals["tasks"]
    rows.append(
        (suite, totals["earned"], totals["points"], totals["passed"], totals["tasks"], f"{totals['percent']}%")
    )

print("\n# Combined benchmark\n")
print("| Suite | Score | Passed | Percent |")
print("| --- | --- | --- | --- |")
for suite, earned, points, passed, tasks, percent in rows:
    print(f"| {suite} | {earned}/{points} | {passed}/{tasks} | {percent} |")
overall = round(total_earned * 100 / total_points, 1) if total_points else 0
print(f"\n**Total: {total_earned}/{total_points} ({overall}%) · {total_passed}/{total_tasks} tasks passed**")
sys.exit(0 if total_tasks and not missing and total_passed == total_tasks else 1)
PY
