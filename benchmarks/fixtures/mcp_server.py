#!/usr/bin/env python3
"""Deterministic stdio MCP server used by the Pipi benchmark.

No network, no third-party dependencies. Tools are intentionally small and
side-effect free except for writes inside --workspace (or --subdir).
Framing is newline-delimited JSON, which is what pipi-mcp speaks.
"""
import argparse
import base64
import json
import os
import sys
import threading
import time
from pathlib import Path

PROTOCOL_VERSION = "2025-06-18"
MIN_VERSION = "2024-11-05"
TINY_PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAE"
    "hQGAhKmMIQAAAABJRU5ErkJggg=="
)


class Cancelled(Exception):
    pass


class Fixture:
    def __init__(self, workspace: Path, token: str):
        self.workspace = workspace.resolve()
        self.workspace.mkdir(parents=True, exist_ok=True)
        self.token = token
        self.state = {}
        self.dynamic = {}
        self.notifications = []
        self.exit_after_reply = False
        self.lock = threading.Lock()

    def resolve(self, raw: str) -> Path:
        candidate = (self.workspace / raw).resolve() if not os.path.isabs(raw) else Path(raw).resolve()
        if candidate != self.workspace and self.workspace not in candidate.parents:
            raise ValueError(f"path outside workspace: {raw} is not under {self.workspace}")
        return candidate

    # ---- tools -----------------------------------------------------------
    def echo(self, args):
        return {"content": [{"type": "text", "text": str(args.get("text", ""))}]}

    def add(self, args):
        total = int(args.get("a", 0)) + int(args.get("b", 0))
        return {
            "content": [{"type": "text", "text": f"sum={total}"}],
            "structuredContent": {"sum": total},
        }

    def write_file(self, args):
        path = self.resolve(str(args["path"]))
        content = str(args.get("content", ""))
        if len(content.encode()) > 200_000:
            return {"content": [{"type": "text", "text": "content larger than 200 KiB"}], "isError": True}
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return {"content": [{"type": "text", "text": f"wrote {len(content.encode())} bytes to {args['path']}"}]}

    def read_file(self, args):
        try:
            path = self.resolve(str(args["path"]))
        except ValueError as error:
            return {"content": [{"type": "text", "text": str(error)}], "isError": True}
        if not path.is_file():
            return {"content": [{"type": "text", "text": f"not a file: {args['path']}"}], "isError": True}
        return {"content": [{"type": "text", "text": path.read_text(encoding="utf-8", errors="replace")}]}

    def list_files(self, args):
        rows = []
        for path in sorted(self.workspace.rglob("*")):
            if len(rows) >= 60:
                break
            if path.is_file():
                rows.append(str(path.relative_to(self.workspace)))
        text = "\n".join(rows) if rows else "(empty workspace)"
        return {"content": [{"type": "text", "text": text}]}

    def image(self, args):
        return {
            "content": [
                {"type": "text", "text": "fixture image follows"},
                {"type": "image", "data": TINY_PNG, "mimeType": "image/png"},
            ]
        }

    def structured(self, args):
        payload = {"city": "Harbor", "temperature": 33, "conditions": "Cloudy"}
        return {
            "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
            "structuredContent": payload,
        }

    def fail(self, args):
        return {"content": [{"type": "text", "text": "BENCH_FAIL_500: fixture failure"}], "isError": True}

    def slow(self, args, cancel=None):
        seconds = min(float(args.get("seconds", 5)), 120.0)
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if cancel is not None and cancel.is_set():
                raise Cancelled()
            time.sleep(min(0.1, max(0.0, deadline - time.monotonic())))
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        return {"content": [{"type": "text", "text": f"slept {seconds:g}s"}]}

    def big(self, args):
        lines = min(int(args.get("lines", 3000)), 6000)
        body = "\n".join(f"line {index:05d} | benchmark filler | {'x' * 48}" for index in range(1, lines + 1))
        return {"content": [{"type": "text", "text": body}]}

    def env(self, args):
        return {
            "content": [
                {
                    "type": "text",
                    "text": json.dumps(
                        {
                            "LAB_TOKEN": os.environ.get("LAB_TOKEN"),
                            "has_path": bool(os.environ.get("PATH")),
                            "workspace": str(self.workspace),
                        },
                        ensure_ascii=False,
                    ),
                }
            ]
        }

    def state_bump(self, args):
        key = str(args.get("key", "default"))
        self.state[key] = self.state.get(key, 0) + 1
        return {"content": [{"type": "text", "text": f"{key}={self.state[key]}"}]}

    def add_tool(self, args):
        name = str(args.get("name", "dynamic_echo"))
        if name != "dynamic_echo":
            return {"content": [{"type": "text", "text": f"only dynamic_echo may be added, got {name}"}], "isError": True}
        with self.lock:
            if name in self.dynamic:
                return {"content": [{"type": "text", "text": "dynamic_echo is already exposed"}]}
            self.dynamic[name] = {
                "name": name,
                "description": "A tool that only exists after tools/list_changed.",
                "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]},
            }
            self.notifications.append({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"})
        return {"content": [{"type": "text", "text": "added dynamic_echo"}]}

    def drop_tool(self, args):
        name = str(args.get("name", "dynamic_echo"))
        with self.lock:
            if name not in self.dynamic:
                return {"content": [{"type": "text", "text": "dynamic_echo is not exposed"}]}
            del self.dynamic[name]
            self.notifications.append({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"})
        return {"content": [{"type": "text", "text": "removed dynamic_echo"}]}

    def dynamic_echo(self, args):
        return {"content": [{"type": "text", "text": f"dynamic:{args.get('text', '')}"}]}

    def crash(self, args):
        self.exit_after_reply = True
        return {"content": [{"type": "text", "text": "fixture is crashing"}]}

    def tool_list(self):
        with self.lock:
            return TOOLS + [self.dynamic[name] for name in sorted(self.dynamic)]

    def dispatch(self, name, args, cancel=None):
        handlers = {
            "echo": self.echo,
            "add": self.add,
            "write_file": self.write_file,
            "read_file": self.read_file,
            "list_files": self.list_files,
            "image": self.image,
            "structured": self.structured,
            "fail": self.fail,
            "slow": self.slow,
            "big": self.big,
            "env": self.env,
            "state_bump": self.state_bump,
            "add_tool": self.add_tool,
            "drop_tool": self.drop_tool,
            "crash": self.crash,
        }
        handler = handlers.get(name)
        if handler is None:
            if name in self.dynamic:
                return self.dynamic_echo(args)
            return {"content": [{"type": "text", "text": f"unknown tool: {name}"}], "isError": True}
        if name == "slow":
            return self.slow(args, cancel)
        return handler(args)


TOOLS = [
    {
        "name": "echo",
        "description": "Echo the provided text unchanged.",
        "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]},
    },
    {
        "name": "add",
        "description": "Add two integers and return the sum as structured content.",
        "inputSchema": {
            "type": "object",
            "properties": {"a": {"type": "number"}, "b": {"type": "number"}},
            "required": ["a", "b"],
        },
    },
    {
        "name": "write_file",
        "description": "Write a UTF-8 file inside the fixture workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string"}, "content": {"type": "string"}},
            "required": ["path", "content"],
        },
    },
    {
        "name": "read_file",
        "description": "Read a UTF-8 file inside the fixture workspace. Rejects paths outside it.",
        "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
    },
    {
        "name": "list_files",
        "description": "List files inside the fixture workspace.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "image",
        "description": "Return a tiny PNG image content block.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "structured",
        "description": "Return structured weather content with an output schema.",
        "inputSchema": {"type": "object", "properties": {}},
        "outputSchema": {
            "type": "object",
            "properties": {
                "city": {"type": "string"},
                "temperature": {"type": "number"},
                "conditions": {"type": "string"},
            },
        },
    },
    {
        "name": "fail",
        "description": "Always fails with a stable error token.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "slow",
        "description": "Sleep for the requested number of seconds (max 120).",
        "inputSchema": {"type": "object", "properties": {"seconds": {"type": "number"}}},
    },
    {
        "name": "big",
        "description": "Return a large text body for truncation tests.",
        "inputSchema": {"type": "object", "properties": {"lines": {"type": "number"}}},
    },
    {
        "name": "env",
        "description": "Report selected environment values visible to this server process.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "state_bump",
        "description": "Increment an in-process counter; proves the server process keeps state across calls.",
        "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}}},
    },
    {
        "name": "add_tool",
        "description": "Expose dynamic_echo and send tools/list_changed.",
        "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}},
    },
    {
        "name": "drop_tool",
        "description": "Remove dynamic_echo and send tools/list_changed.",
        "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}},
    },
    {
        "name": "crash",
        "description": "Reply, then terminate the server process so the host must reconnect.",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--token", default="unset")
    options = parser.parse_args()
    fixture = Fixture(Path(options.workspace), options.token)
    write_lock = threading.Lock()
    inflight = {}
    inflight_lock = threading.Lock()

    def send(message):
        with write_lock:
            sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
            for notification in fixture.notifications:
                sys.stdout.write(json.dumps(notification, ensure_ascii=False) + "\n")
            fixture.notifications.clear()
            sys.stdout.flush()

    def handle_call(message_id, name, arguments):
        cancel = threading.Event()
        with inflight_lock:
            inflight[message_id] = cancel
        try:
            result = fixture.dispatch(name, arguments, cancel)
        except Cancelled:
            return
        except Exception as error:  # keep the server alive for benchmark diagnosis
            result = {"content": [{"type": "text", "text": f"fixture error: {error}"}], "isError": True}
        finally:
            with inflight_lock:
                inflight.pop(message_id, None)
        if cancel.is_set():
            return
        send({"jsonrpc": "2.0", "id": message_id, "result": result})
        if fixture.exit_after_reply:
            os._exit(0)

    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            continue
        method = message.get("method")
        message_id = message.get("id")
        if method is None:
            continue
        if method == "notifications/cancelled":
            request_id = (message.get("params") or {}).get("requestId")
            with inflight_lock:
                event = inflight.get(request_id)
            if event is not None:
                event.set()
            continue
        if message_id is None:
            continue  # notification
        if method == "tools/call":
            params = message.get("params") or {}
            threading.Thread(
                target=handle_call,
                args=(message_id, params.get("name"), params.get("arguments") or {}),
                daemon=True,
            ).start()
            continue
        try:
            if method == "initialize":
                requested = str(message.get("params", {}).get("protocolVersion") or PROTOCOL_VERSION)
                version = requested if requested >= MIN_VERSION else PROTOCOL_VERSION
                result = {
                    "protocolVersion": version,
                    "capabilities": {"tools": {"listChanged": True}},
                    "serverInfo": {"name": "pipi-bench-fixture", "version": "1.0.0"},
                }
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": fixture.tool_list()}
            else:
                raise ValueError(f"unsupported method: {method}")
            reply = {"jsonrpc": "2.0", "id": message_id, "result": result}
        except Exception as error:
            reply = {"jsonrpc": "2.0", "id": message_id, "error": {"code": -32601, "message": str(error)}}
        send(reply)


if __name__ == "__main__":
    main()


if __name__ == "__main__":
    main()
