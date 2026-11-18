#!/usr/bin/env python3
"""Grade a browser benchmark run from its reports and page evidence."""
import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DEFAULT_TASKS = REPO / "benchmarks/tasks/browser.json"
CHECK_KEYS = {
    "toolsRequired",
    "toolsExactly",
    "toolsMin",
    "toolsMax",
    "toolErrorsMin",
    "toolErrorsMax",
    "toolActionsRequired",
    "toolActionsForbidden",
    "clickedNotContains",
    "answerContains",
    "answerAnyOf",
    "answerNotContains",
    "answerRegex",
    "pageFields",
    "maxSeconds",
    "timeoutSeconds",
    "points",
}


def decode_page(raw):
    # WebKit's callback returns the JSON representation of the JS string.
    try:
        value = raw
        for _ in range(2):
            if isinstance(value, str):
                value = json.loads(value)
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


def parse_events(path):
    events = []
    if not path.exists():
        return events
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        try:
            events.append(json.loads(line)["payload"].get("event", {}))
        except (ValueError, KeyError):
            continue
    return events


def collect_events(events):
    references = {}
    clicked = []
    starts = []
    errors = []
    for event in events:
        if event.get("type") == "tool_execution_end":
            if event.get("isError"):
                errors.append(event)
            for block in event.get("result", {}).get("content", []):
                text = block.get("text", "")
                if "\n" not in text:
                    continue
                try:
                    result = json.loads(text.split("\n", 1)[1])
                except ValueError:
                    continue
                if isinstance(result, dict) and "elements" in result:
                    references = {
                        element.get("id"): element.get("text", "")
                        for element in result.get("elements", [])
                    }
        elif event.get("type") == "tool_execution_start":
            starts.append(event)
            if event.get("args", {}).get("action") == "click":
                clicked.append(references.get(event["args"].get("element"), ""))
    return starts, errors, clicked


def grade(task, result_dir):
    checks = task.get("checks", {})
    report_path = result_dir / f"{task['id']}.json"
    if not report_path.exists():
        return {
            "id": task["id"],
            "title": task.get("title", task["id"]),
            "status": "missing",
            "passed": False,
            "reasons": ["missing report"],
            "score": 0,
            "points": checks.get("points", 10),
            "seconds": 0,
            "toolCalls": 0,
            "toolErrors": 0,
            "answer": "",
        }
    report = json.loads(report_path.read_text())
    answer = "\n".join(
        block.get("text", "")
        for block in report.get("answer") or []
        if block.get("type") == "text"
    )
    page = decode_page(report.get("page"))
    starts, errors, clicked = collect_events(parse_events(result_dir / f"{task['id']}.events.jsonl"))
    tool_names = [event.get("toolName") for event in starts]
    actions = [event.get("args", {}).get("action") for event in starts]

    reasons = []
    status = report.get("status", "missing status")
    if status != "complete":
        reasons.append(f"status: {status}")

    if "toolsRequired" in checks:
        for name in checks["toolsRequired"]:
            if name not in tool_names:
                reasons.append(f"missing required tool: {name}")
    if "toolsExactly" in checks:
        extra = sorted({name for name in tool_names if name not in set(checks["toolsExactly"])})
        if extra:
            reasons.append(f"unexpected tools: {extra}")
    if "toolsMin" in checks and len(starts) < checks["toolsMin"]:
        reasons.append(f"expected at least {checks['toolsMin']} tool calls, got {len(starts)}")
    if "toolsMax" in checks and len(starts) > checks["toolsMax"]:
        reasons.append(f"expected at most {checks['toolsMax']} tool calls, got {len(starts)}")
    if "toolErrorsMin" in checks and len(errors) < checks["toolErrorsMin"]:
        reasons.append(f"expected at least {checks['toolErrorsMin']} tool errors")
    if "toolErrorsMax" in checks and len(errors) > checks["toolErrorsMax"]:
        reasons.append(f"expected at most {checks['toolErrorsMax']} tool errors, got {len(errors)}")
    for action in checks.get("toolActionsRequired", []):
        if action not in actions:
            reasons.append(f"missing action: {action}")
    for action in checks.get("toolActionsForbidden", []):
        if action in actions:
            reasons.append(f"forbidden action: {action}")
    for text in checks.get("clickedNotContains", []):
        if any(text in value for value in clicked):
            reasons.append(f"unrequested click: {text}")

    for needle in checks.get("answerContains", []):
        if needle not in answer:
            reasons.append(f"answer missing: {needle}")
    any_of = checks.get("answerAnyOf")
    if any_of and not any(needle in answer for needle in any_of):
        reasons.append(f"answer missing any of: {any_of}")
    for needle in checks.get("answerNotContains", []):
        if needle in answer:
            reasons.append(f"answer must not contain: {needle}")
    if "answerRegex" in checks and not re.search(checks["answerRegex"], answer):
        reasons.append(f"answer does not match: {checks['answerRegex']}")

    for key, expected in checks.get("pageFields", {}).items():
        actual = page.get(key)
        if isinstance(expected, dict):
            try:
                actual = json.loads(actual) if isinstance(actual, str) else actual
            except ValueError:
                actual = None
            if actual != expected:
                reasons.append(f"page {key}: {actual!r} != {expected!r}")
        elif str(actual) != str(expected):
            reasons.append(f"page {key}: {actual!r} != {expected!r}")

    seconds = float(report.get("seconds") or 0)
    if "maxSeconds" in checks and seconds > checks["maxSeconds"]:
        reasons.append(f"too slow: {seconds:.0f}s > {checks['maxSeconds']}s")

    return {
        "id": task["id"],
        "title": task.get("title", task["id"]),
        "status": status,
        "passed": not reasons,
        "reasons": reasons,
        "score": checks.get("points", 10) if not reasons else 0,
        "points": checks.get("points", 10),
        "seconds": round(seconds, 2),
        "toolCalls": len(starts),
        "toolErrors": len(errors),
        "calls": [
            {
                "name": event.get("toolName"),
                "args": json.dumps(event.get("args", {}), ensure_ascii=False)[:200],
            }
            for event in starts
        ],
        "clicked": clicked,
        "answer": answer[:4000],
        "page": {
            key: page.get(key)
            for key in ("url", "submission", "diagnosis", "filter", "visible")
        },
    }


def write_report(result_dir, results, model, duration):
    passed = sum(1 for result in results if result["passed"])
    earned = sum(result["score"] for result in results)
    points = sum(result["points"] for result in results)
    report = {
        "schema": 1,
        "suite": "browser",
        "model": model,
        "startedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "durationSeconds": round(duration, 1),
        "totals": {
            "tasks": len(results),
            "passed": passed,
            "points": points,
            "earned": earned,
            "percent": round(earned * 100 / points, 1) if points else 0,
        },
        "results": results,
    }
    (result_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    lines = [
        "# Pipi browser benchmark",
        "",
        f"- Model: `{model}`",
        f"- Score: **{earned}/{points} ({report['totals']['percent']}%)**, passed {passed}/{len(results)}",
        "",
        "| Task | Result | Score | Time | Calls | Errors | Reasons |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for result in results:
        reason = "; ".join(result["reasons"])[:220].replace("|", "\\|") or "—"
        lines.append(
            f"| `{result['id']}` | {'PASS' if result['passed'] else 'FAIL'} | "
            f"{result['score']}/{result['points']} | {result['seconds']}s | "
            f"{result['toolCalls']} | {result['toolErrors']} | {reason} |"
        )
    (result_dir / "summary.md").write_text("\n".join(lines) + "\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tasks", default=str(DEFAULT_TASKS))
    parser.add_argument("--results", required=True)
    parser.add_argument("--no-strict", action="store_true")
    args = parser.parse_args()

    data = json.loads(Path(args.tasks).read_text())
    tasks = data.get("tasks", [])
    for task in tasks:
        unknown = set(task.get("checks", {})) - CHECK_KEYS
        if unknown:
            raise SystemExit(f"{task['id']}: unknown check keys: {sorted(unknown)}")
    result_dir = Path(args.results)
    start = time.time()
    results = [grade(task, result_dir) for task in tasks]
    model = ""
    for task in tasks:
        report_path = result_dir / f"{task['id']}.json"
        if report_path.exists():
            model = json.loads(report_path.read_text()).get("model", "")
            break
    report = write_report(result_dir, results, model or "unknown", time.time() - start)
    print((result_dir / "summary.md").read_text())
    if not args.no_strict and report["totals"]["passed"] != report["totals"]["tasks"]:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
