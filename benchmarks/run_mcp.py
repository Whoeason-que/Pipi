#!/usr/bin/env python3
"""Run the Pipi MCP benchmark against an isolated web host.

The benchmark is hermetic by default: a local stdio fixture server provides
deterministic tools, so no npm packages or network access are needed. Results
are graded from the session transcript and the fixture workspace.

Examples:
  python3 benchmarks/run_mcp.py --dry-run
  python3 benchmarks/run_mcp.py
  python3 benchmarks/run_mcp.py --filter mcp.echo,mcp.image --repeat 2
"""
import argparse
import json
import os
import random
import re
import shutil
import socket
import string
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from host_ws import EventStream

REPO = Path(__file__).resolve().parents[1]
DEFAULT_TASKS = REPO / "benchmarks/tasks/mcp.json"
DEFAULT_FIXTURE = REPO / "benchmarks/fixtures/mcp_server.py"
DEFAULT_BIN = REPO / "target/debug/pipi-server"
DEFAULT_WEB_ROOT = REPO / "apps/tauri/dist"
BUILTINS = ["memory", "notebook"]

CHECK_KEYS = {
    "toolsRequired",
    "toolsForbidden",
    "toolsExactly",
    "toolsMin",
    "toolsMax",
    "toolErrorsMin",
    "toolErrorsMax",
    "assistantAborted",
    "toolActionsRequired",
    "toolArgumentsContain",
    "answerContains",
    "answerAnyOf",
    "answerNotContains",
    "answerRegex",
    "transcriptContains",
    "files",
    "imagePartsMin",
    "details",
    "timeoutSeconds",
    "maxSeconds",
}


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def random_token(length=24):
    alphabet = string.ascii_letters + string.digits
    return "".join(random.choice(alphabet) for _ in range(length))


class Host:
    def __init__(self, port, token):
        self.url = f"http://127.0.0.1:{port}/api/invoke"
        self.token = token

    def call(self, command, args=None, timeout=180):
        payload = json.dumps({"command": command, "args": args or {}}).encode()
        request = urllib.request.Request(
            self.url,
            data=payload,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"{command} failed with HTTP {error.code}: {body[:800]}") from error
        except urllib.error.URLError as error:
            raise RuntimeError(f"{command} failed: {error}") from error


def parse_tasks(path):
    data = json.loads(Path(path).read_text())
    defaults = data.get("defaults", {})
    tasks = data.get("tasks", [])
    if not tasks:
        raise SystemExit(f"no tasks in {path}")
    for task in tasks:
        checks = task.setdefault("checks", {})
        unknown = set(checks) - CHECK_KEYS
        if unknown:
            raise SystemExit(f"{task['id']}: unknown check keys: {sorted(unknown)}")
        turns = task.get("turns") or ([task["prompt"]] if task.get("prompt") else [])
        groups = task.get("sessionGroups")
        if groups:
            for group in groups:
                if not (group.get("turns") or group.get("prompt")):
                    raise SystemExit(f"{task['id']}: every session group needs turns or prompt")
        elif not turns:
            raise SystemExit(f"{task['id']}: needs prompt, turns or sessionGroups")
        for key in ("points", "timeoutSeconds", "toolErrorsMax"):
            if key in defaults and key not in checks:
                checks[key] = defaults[key]
    return tasks


def assistant_text(message):
    return "\n".join(
        block.get("text", "")
        for block in message.get("content", [])
        if block.get("type") == "text"
    )


def collect(messages):
    calls = []
    results = []
    answers = []
    aborted = False
    for message in messages:
        role = message.get("role")
        if role == "assistant":
            if "Aborted" in str(message.get("errorMessage") or ""):
                aborted = True
            text = assistant_text(message)
            if text.strip():
                answers.append(text)
            for block in message.get("content", []):
                if block.get("type") == "toolCall":
                    calls.append({"name": block.get("name"), "args": block.get("arguments") or {}})
        elif role == "toolResult":
            results.append(
                {
                    "tool": message.get("toolName"),
                    "isError": bool(message.get("isError")),
                    "content": message.get("content", []),
                    "details": message.get("details"),
                }
            )
    answer = answers[-1] if answers else ""
    return calls, results, answer, aborted


def result_text(result):
    parts = []
    for block in result["content"]:
        if block.get("type") == "text":
            parts.append(block.get("text", ""))
        elif block.get("type") == "image":
            parts.append(f"<image {block.get('mimeType')}>")
    return "\n".join(parts)


def get_path(value, dotted):
    current = value
    for part in dotted.split("."):
        if isinstance(current, dict) and part in current:
            current = current[part]
        else:
            return False, None
    return True, current


def grade(task, messages, workspace):
    checks = task.get("checks", {})
    calls, results, answer, aborted = collect(messages)
    reasons = []

    names = [call["name"] for call in calls]
    if "toolsRequired" in checks:
        for name in checks["toolsRequired"]:
            if name not in names:
                reasons.append(f"missing required tool call: {name}")
    if "toolsForbidden" in checks:
        for name in checks["toolsForbidden"]:
            if name in names:
                reasons.append(f"forbidden tool called: {name}")
    if "toolsExactly" in checks:
        allowed = set(checks["toolsExactly"])
        extra = sorted({name for name in names if name not in allowed})
        if extra:
            reasons.append(f"unexpected tools called: {extra}")
    if "toolsMin" in checks and len(names) < checks["toolsMin"]:
        reasons.append(f"expected at least {checks['toolsMin']} tool calls, got {len(names)}")
    if "toolsMax" in checks and len(names) > checks["toolsMax"]:
        reasons.append(f"expected at most {checks['toolsMax']} tool calls, got {len(names)}")

    errors = sum(1 for result in results if result["isError"])
    if "toolErrorsMin" in checks and errors < checks["toolErrorsMin"]:
        reasons.append(f"expected at least {checks['toolErrorsMin']} tool errors, got {errors}")
    if "toolErrorsMax" in checks and errors > checks["toolErrorsMax"]:
        reasons.append(f"expected at most {checks['toolErrorsMax']} tool errors, got {errors}")
    if "assistantAborted" in checks and aborted != checks["assistantAborted"]:
        reasons.append(f"assistant aborted: expected {checks['assistantAborted']}, got {aborted}")

    if "toolActionsRequired" in checks:
        actions = {call["args"].get("action") for call in calls}
        for action in checks["toolActionsRequired"]:
            if action not in actions:
                reasons.append(f"missing tool action: {action}")

    for expectation in checks.get("toolArgumentsContain", []):
        matched = any(
            call["name"] == expectation["tool"]
            and expectation["contains"] in json.dumps(call["args"], ensure_ascii=False)
            for call in calls
        )
        if not matched:
            reasons.append(
                f"tool {expectation['tool']} arguments missing: {expectation['contains']}"
            )

    for needle in checks.get("answerContains", []):
        if needle not in answer:
            reasons.append(f"answer missing: {needle}")
    transcript = "\n".join(
        assistant_text(message)
        for message in messages
        if message.get("role") == "assistant"
    )
    for needle in checks.get("transcriptContains", []):
        if needle not in transcript:
            reasons.append(f"transcript missing: {needle}")
    any_of = checks.get("answerAnyOf")
    if any_of and not any(needle in answer for needle in any_of):
        reasons.append(f"answer missing any of: {any_of}")
    for needle in checks.get("answerNotContains", []):
        if needle in answer:
            reasons.append(f"answer must not contain: {needle}")
    if "answerRegex" in checks:
        if not re.search(checks["answerRegex"], answer):
            reasons.append(f"answer does not match regex: {checks['answerRegex']}")

    for relative, expectation in checks.get("files", {}).items():
        path = (workspace / relative).resolve()
        if workspace not in path.parents and path != workspace:
            reasons.append(f"file check escapes workspace: {relative}")
            continue
        if not path.is_file():
            reasons.append(f"file missing: {relative}")
            continue
        content = path.read_text(encoding="utf-8", errors="replace")
        if "equals" in expectation and content != expectation["equals"]:
            reasons.append(f"file {relative} content mismatch: {content[:80]!r}")
        for needle in expectation.get("contains", []):
            if needle not in content:
                reasons.append(f"file {relative} missing: {needle!r}")

    if "imagePartsMin" in checks:
        images = sum(
            1
            for result in results
            for block in result["content"]
            if block.get("type") == "image"
        )
        if images < checks["imagePartsMin"]:
            reasons.append(f"expected at least {checks['imagePartsMin']} image parts, got {images}")

    for expectation in checks.get("details", []):
        matched = False
        for result in results:
            if result["tool"] != expectation["tool"] or result["details"] is None:
                continue
            found, value = get_path(result["details"], expectation["path"])
            if found and value == expectation["equals"]:
                matched = True
                break
        if not matched:
            reasons.append(
                f"details {expectation['tool']}.{expectation['path']} != {expectation['equals']!r}"
            )

    return {
        "passed": not reasons,
        "reasons": reasons,
        "answer": answer,
        "aborted": aborted,
        "calls": calls,
        "toolErrors": errors,
        "toolCalls": len(calls),
        "toolResults": [
            {"tool": result["tool"], "isError": result["isError"], "text": result_text(result)[:400]}
            for result in results
        ],
    }


DEFAULT_QUESTION_ANSWER = {"text": "Proceed with the task using your best judgment."}


def normalize_question_answer(value):
    if value is None:
        return dict(DEFAULT_QUESTION_ANSWER)
    if isinstance(value, str):
        return {"text": value}
    return value


def answer_pending_questions(stream, host, agent, session_id, answer, answered):
    if stream is None:
        return
    for event in stream.snapshot():
        if event.get("type") != "session-questions":
            continue
        payload = event.get("payload") or {}
        if payload.get("agentName") != agent or payload.get("sessionId") != session_id:
            continue
        for record in payload.get("questions", []):
            question_id = record.get("questionId")
            status = record.get("status") or {}
            if not question_id or question_id in answered or status.get("state") != "pending":
                continue
            print(f"  answering {question_id} with {json.dumps(answer, ensure_ascii=False)}", flush=True)
            try:
                host.call(
                    "answer_question",
                    {
                        "agentName": agent,
                        "sessionId": session_id,
                        "questionId": question_id,
                        "answer": answer,
                    },
                    timeout=30,
                )
                answered.add(question_id)
            except RuntimeError as error:
                print(f"  question {question_id} was not answered: {error}", flush=True)


def wait_session(host, agent, session_id, timeout, stream=None, question_answer=None, answered=None):
    started = time.time()
    while time.time() - started < timeout:
        if stream is not None and question_answer is not None and answered is not None:
            answer_pending_questions(stream, host, agent, session_id, question_answer, answered)
        info = host.call("session_info", {"agentName": agent, "sessionId": session_id})
        if info is None or not info.get("running", False):
            return True, time.time() - started
        time.sleep(0.5)
    return False, time.time() - started


def wait_for_tools(host, agent, spec, timeout=15):
    present = set(spec.get("present", []))
    absent = set(spec.get("absent", []))
    disconnected = set(spec.get("disconnected", []))
    started = time.time()
    while time.time() - started < timeout:
        rows = host.call("mcp_status", {"agentName": agent}) or []
        declared = {tool for row in rows for tool in row.get("declaredTools", [])}
        connected = {row.get("name"): row.get("connected") for row in rows}
        if (
            present <= declared
            and not (absent & declared)
            and all(connected.get(name) is False for name in disconnected)
        ):
            return True
        time.sleep(0.5)
    return False


def reset_workspace(workspace):
    """Start every task from the same fixture state (multi-turn tasks reset once)."""
    workspace = Path(workspace)
    workspace.mkdir(parents=True, exist_ok=True)
    for child in workspace.iterdir():
        if child.name == "notes.md":
            continue
        if child.is_dir():
            shutil.rmtree(child, ignore_errors=True)
        else:
            child.unlink(missing_ok=True)
    (workspace / "notes.md").write_text(
        "# Fixture workspace\n\n- prepared for the Pipi MCP benchmark\n"
    )


def reset_memory(agent_dir):
    memory = Path(agent_dir) / "harness" / "memory"
    if not memory.is_dir():
        return
    for child in memory.iterdir():
        if child.is_dir():
            shutil.rmtree(child, ignore_errors=True)
        else:
            child.unlink(missing_ok=True)


def run_task(host, agent, task, workspace, result_dir, stream=None, agent_dir=None):
    checks = task.get("checks", {})
    timeout = checks.get("timeoutSeconds", 120)
    groups = task.get("sessionGroups")
    if groups:
        turn_groups = [group.get("turns") or [group["prompt"]] for group in groups]
    else:
        turn_groups = [task.get("turns") or [task["prompt"]]]
    waits = task.get("waits") or []
    cancel = task.get("cancel") or {}
    question_answer = normalize_question_answer(task.get("questionAnswer"))
    answered = set()
    reset_workspace(workspace)
    if agent_dir is not None:
        reset_memory(agent_dir)
    started = time.time()
    status = "complete"
    cancelled = False
    turns_run = 0
    sessions = []
    messages_all = []
    final_answer = ""

    for group_index, turns in enumerate(turn_groups):
        session = host.call("create_session", {"agentName": agent})
        session_id = (session or {}).get("sessionId")
        if not session_id:
            status = f"create_session failed: {session}"
            break
        for turn_index, turn in enumerate(turns):
            try:
                host.call(
                    "send_prompt",
                    {"agentName": agent, "sessionId": session_id, "prompt": turn},
                    timeout=30,
                )
            except RuntimeError as error:
                status = f"send error: {error}"
                break
            if cancel and group_index == 0 and turn_index == 0:
                time.sleep(float(cancel.get("afterSeconds", 2)))
                try:
                    host.call("stop_run", {"agentName": agent, "sessionId": session_id})
                except RuntimeError:
                    pass
                cancelled = True
                done, _ = wait_session(
                    host,
                    agent,
                    session_id,
                    max(10, float(cancel.get("waitSeconds", 15))),
                    stream,
                    question_answer,
                    answered,
                )
                turns_run += 1
                if not done:
                    status = "cancel timeout"
                    break
            else:
                done, _ = wait_session(
                    host, agent, session_id, timeout, stream, question_answer, answered
                )
                turns_run += 1
                if not done:
                    status = "timeout"
                    try:
                        host.call("stop_run", {"agentName": agent, "sessionId": session_id})
                    except RuntimeError:
                        pass
                    break
            wait_spec = waits[turns_run - 1] if turns_run - 1 < len(waits) else None
            if wait_spec and not wait_for_tools(host, agent, wait_spec):
                status = f"wait failed after turn {turns_run}: {wait_spec}"
                break
        messages = host.call("session_messages", {"agentName": agent, "sessionId": session_id}) or []
        sessions.append({"sessionId": session_id, "messages": messages})
        messages_all.extend(messages)
        _, _, group_answer, _ = collect(messages)
        if group_answer.strip():
            final_answer = group_answer
        if status != "complete":
            break

    seconds = time.time() - started
    if status == "complete" and "maxSeconds" in checks and seconds > checks["maxSeconds"]:
        status = f"too slow: {seconds:.0f}s > {checks['maxSeconds']}s"

    Path(result_dir, "raw").mkdir(parents=True, exist_ok=True)
    raw = messages_all if len(sessions) == 1 else {"sessions": sessions}
    (Path(result_dir, "raw") / f"{task['id']}.json").write_text(
        json.dumps(raw, ensure_ascii=False, indent=2)
    )
    graded = grade(task, messages_all, Path(workspace))
    reasons = list(graded["reasons"])
    if status != "complete":
        reasons.insert(0, f"status: {status}")
    if turns_run == 0:
        reasons.insert(0, "no turn was executed")
    return {
        "id": task["id"],
        "title": task.get("title", task["id"]),
        "status": status,
        "passed": not reasons,
        "reasons": reasons,
        "score": checks.get("points", 10) if not reasons else 0,
        "points": checks.get("points", 10),
        "seconds": round(seconds, 2),
        "sessionId": sessions[-1]["sessionId"] if sessions else "",
        "sessions": [session["sessionId"] for session in sessions],
        "cancelled": cancelled,
        "aborted": graded["aborted"],
        "turns": turns_run,
        "toolCalls": graded["toolCalls"],
        "toolErrors": graded["toolErrors"],
        "calls": [
            {"name": call["name"], "args": json.dumps(call["args"], ensure_ascii=False)[:200]}
            for call in graded["calls"]
        ],
        "toolResults": graded["toolResults"],
        "answer": final_answer[:4000] or graded["answer"][:4000],
    }


def warmup(host, agent, timeout, stream=None):
    session = host.call("create_session", {"agentName": agent})
    session_id = (session or {}).get("sessionId")
    if not session_id:
        raise SystemExit(f"warm-up create_session failed: {session}")
    host.call(
        "send_prompt",
        {"agentName": agent, "sessionId": session_id, "prompt": "Reply with exactly OK."},
        timeout=30,
    )
    answered = set()
    wait_session(
        host,
        agent,
        session_id,
        timeout,
        stream,
        dict(DEFAULT_QUESTION_ANSWER),
        answered,
    )
    status = host.call("mcp_status", {"agentName": agent}) or []
    return status, session_id


def write_report(result_dir, suite, model, results, started_at, duration):
    passed = sum(1 for result in results if result["passed"])
    earned = sum(result["score"] for result in results)
    points = sum(result["points"] for result in results)
    report = {
        "schema": 1,
        "suite": suite,
        "model": model,
        "startedAt": started_at,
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
    (Path(result_dir) / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    lines = [
        f"# Pipi {suite} benchmark",
        "",
        f"- Model: `{model}`",
        f"- Started: {started_at}",
        f"- Duration: {duration:.0f}s",
        f"- Score: **{earned}/{points} ({report['totals']['percent']}%)**, "
        f"passed {passed}/{len(results)}",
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
    (Path(result_dir) / "summary.md").write_text("\n".join(lines) + "\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tasks", default=str(DEFAULT_TASKS))
    parser.add_argument("--filter", default="", help="comma-separated task ids")
    parser.add_argument("--repeat", type=int, default=1, help="run the suite N times")
    parser.add_argument("--source-home", default=os.environ.get("PIPI_HOME") or str(Path.home() / ".pipi"))
    parser.add_argument("--source-agent", default="Pipi", help="agent whose model/provider is reused")
    parser.add_argument("--server-bin", default=str(DEFAULT_BIN))
    parser.add_argument("--web-root", default=str(DEFAULT_WEB_ROOT))
    parser.add_argument("--fixture", default=str(DEFAULT_FIXTURE))
    parser.add_argument("--results", default="", help="results directory (default: benchmarks/results/<time>-mcp)")
    parser.add_argument("--keep-home", action="store_true", help="keep the isolated PIPI_HOME for debugging")
    parser.add_argument("--no-warmup", action="store_true", help="skip the warm-up session (first turn may lack MCP tools)")
    parser.add_argument("--no-build", action="store_true", help="do not build pipi-server when missing")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--no-strict", action="store_true", help="exit 0 even when tasks fail")
    args = parser.parse_args()

    tasks = parse_tasks(args.tasks)
    if args.filter:
        wanted = {item.strip() for item in args.filter.split(",") if item.strip()}
        tasks = [task for task in tasks if task["id"] in wanted]
        if not tasks:
            raise SystemExit("no tasks matched --filter")

    if args.dry_run:
        for task in tasks:
            print(f"{task['id']}: {task.get('title', '')}")
        print(f"{len(tasks)} task(s)")
        return 0

    source_agent = Path(args.source_home) / "agents" / args.source_agent / "agent.json"
    if not source_agent.is_file():
        raise SystemExit(f"source agent not found: {source_agent}")
    reference = json.loads(source_agent.read_text())
    if not reference.get("provider") or not reference.get("model"):
        raise SystemExit(f"{source_agent} has no configured model/provider")
    settings = Path(args.source_home) / "settings.json"
    if not settings.is_file():
        raise SystemExit(f"settings not found: {settings}")

    server_bin = Path(args.server_bin)
    if not server_bin.is_file():
        if args.no_build:
            raise SystemExit(f"missing {server_bin}; build it or pass --server-bin")
        print("building pipi-server…", flush=True)
        subprocess.run(
            ["cargo", "build", "--manifest-path", "kernel/Cargo.toml", "-p", "pipi-core", "--features", "server", "--bin", "pipi-server"],
            cwd=REPO,
            check=True,
        )
    if not Path(args.fixture).is_file():
        raise SystemExit(f"fixture server not found: {args.fixture}")

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    result_dir = Path(args.results or REPO / "benchmarks/results" / f"{stamp}-mcp")
    result_dir.mkdir(parents=True, exist_ok=True)
    home = Path(tempfile.mkdtemp(prefix="pipi-bench-mcp-"))
    workspace = home / "workspace"
    workspace.mkdir()
    (workspace / "notes.md").write_text("# Fixture workspace\n\n- prepared for the Pipi MCP benchmark\n")

    host = None
    server = None
    stream = None
    started_at = now_iso()
    start = time.time()
    results = []
    try:
        (home / "settings.json").write_bytes(settings.read_bytes())
        os.chmod(home / "settings.json", 0o600)
        cache = Path(args.source_home) / "cache" / "models.json"
        if cache.is_file():
            (home / "cache").mkdir()
            shutil.copy2(cache, home / "cache" / "models.json")

        # The MCP suite only drives the host API. If the frontend has not been
        # built, serve a minimal index so the host's asset gate stays hermetic.
        web_root = Path(args.web_root)
        if not (web_root / "index.html").is_file():
            web_root = home / "web"
            web_root.mkdir()
            (web_root / "index.html").write_text(
                "<!doctype html><meta charset=\"utf-8\"><title>Pipi benchmark</title>\n"
            )

        port = free_port()
        token = random_token()
        environment = {
            **os.environ,
            "PIPI_HOME": str(home),
            "PIPI_SERVER_ADDR": f"127.0.0.1:{port}",
            "PIPI_AUTH_TOKEN": token,
            "PIPI_WEB_ROOT": str(web_root),
        }
        log = open(home / "server.log", "wb")
        server = subprocess.Popen(
            [str(server_bin)],
            cwd=REPO,
            env=environment,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        host = Host(port, token)
        for _ in range(60):
            if server.poll() is not None:
                raise SystemExit(f"pipi-server exited early:\n{(home / 'server.log').read_text()[-2000:]}")
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=0.5)
                break
            except Exception:
                time.sleep(0.25)
        else:
            raise SystemExit("pipi-server did not become ready")
        try:
            stream = EventStream(port, token)
        except Exception as error:
            raise SystemExit(f"cannot subscribe to host events: {error}")

        agent = f"bench-mcp-{stamp.replace('-', '')}"
        host.call(
            "create_agent",
            {
                "name": agent,
                "description": "Pipi MCP benchmark agent",
                "workspace": str(workspace),
                "permissions": {"tools": BUILTINS, "sandbox": "workspace-write"},
            },
        )
        agents = host.call("list_agents")
        definition = next(item for item in agents if item["name"] == agent)
        definition["model"] = reference["model"]
        definition["provider"] = reference["provider"]
        definition["permissions"] = {"tools": BUILTINS, "sandbox": "workspace-write"}
        python = shutil.which("python3") or "/usr/bin/python3"
        fixture = str(Path(args.fixture).resolve())
        definition["mcpServers"] = [
            {
                "name": "lab",
                "command": python,
                "args": [fixture, "--workspace", str(workspace), "--token", "alpha"],
                "env": {"LAB_TOKEN": "alpha"},
                "enabled": True,
                "timeoutSeconds": 30,
                "startupTimeoutSeconds": 10,
            },
            {
                "name": "lab2",
                "command": python,
                "args": [fixture, "--workspace", str(workspace / "lab2"), "--token", "beta"],
                "env": {"LAB_TOKEN": "beta"},
                "enabled": True,
                "timeoutSeconds": 30,
                "startupTimeoutSeconds": 10,
            },
            {
                "name": "timelab",
                "command": python,
                "args": [fixture, "--workspace", str(workspace), "--token", "gamma"],
                "env": {"LAB_TOKEN": "gamma"},
                "enabled": True,
                "timeoutSeconds": 5,
                "startupTimeoutSeconds": 10,
            },
            {
                "name": "off",
                "command": python,
                "args": [fixture, "--workspace", str(workspace), "--token", "off"],
                "env": {},
                "enabled": False,
                "timeoutSeconds": 30,
                "startupTimeoutSeconds": 10,
            },
        ]
        host.call("save_agent", {"def": definition})

        print(f"agent {agent} · model {reference['model']} · {len(tasks)} task(s)", flush=True)
        if not args.no_warmup:
            status, _ = warmup(host, agent, 90, stream)
            connected = {
                row["name"]: row["connected"]
                for row in status
                if row["name"] in ("lab", "lab2", "timelab")
            }
            if not all(connected.values()):
                raise SystemExit(
                    f"MCP servers did not connect during warm-up: {status}\n"
                    f"server log tail:\n{(home / 'server.log').read_text()[-2000:]}"
                )
            print(f"warm-up ok: {connected}", flush=True)

        attempt = 0
        while attempt < args.repeat:
            attempt += 1
            for task in tasks:
                label = task["id"] if args.repeat == 1 else f"{task['id']}#{attempt}"
                print(f"… {label}", flush=True)
                result = run_task(
                    host, agent, task, workspace, result_dir, stream, home / "agents" / agent
                )
                result["id"] = label
                results.append(result)
                print(
                    f"  {'PASS' if result['passed'] else 'FAIL'} {label} "
                    f"({result['seconds']}s, {result['toolCalls']} calls)"
                    + (f" — {'; '.join(result['reasons'])[:200]}" if result["reasons"] else ""),
                    flush=True,
                )
    finally:
        if stream is not None:
            stream.close()
        if server is not None and server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
        settings_copy = home / "settings.json"
        if settings_copy.exists():
            settings_copy.unlink()
        if args.keep_home:
            print(f"kept isolated home: {home}")
        else:
            shutil.rmtree(home, ignore_errors=True)

    report = write_report(
        result_dir,
        "mcp",
        reference["model"],
        results,
        started_at,
        time.time() - start,
    )
    print()
    print((result_dir / "summary.md").read_text())
    print(f"results: {result_dir}")
    if not args.no_strict and report["totals"]["passed"] != report["totals"]["tasks"]:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
