#!/usr/bin/env python3
"""Minimal WebSocket reader for the Pipi host event stream.

Only used by the benchmark runner to observe session questions. Standard
library only: handshake, server->client text frames, ping/pong and close.
"""
import base64
import json
import os
import socket
import threading


class EventStream:
    def __init__(self, port: int, token: str, timeout: float = 5.0):
        self.events = []
        self.lock = threading.Lock()
        self.closed = False
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=timeout)
        self.file = self.sock.makefile("rb")
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            f"GET /api/events?token={token} HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n"
        )
        self.sock.sendall(request.encode())
        status = self.file.readline().decode("latin-1").strip()
        if "101" not in status:
            raise RuntimeError(f"event stream upgrade failed: {status}")
        while True:
            line = self.file.readline()
            if line in (b"\r\n", b"\n", b""):
                break
        self.thread = threading.Thread(target=self._read_loop, daemon=True)
        self.thread.start()

    def _send_pong(self, payload: bytes):
        if len(payload) > 125:
            return
        mask = os.urandom(4)
        masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
        frame = bytes([0x8A, 0x80 | len(payload)]) + mask + masked
        try:
            self.sock.sendall(frame)
        except OSError:
            pass

    def _read_loop(self):
        try:
            while True:
                header = self.file.read(2)
                if len(header) < 2:
                    break
                opcode = header[0] & 0x0F
                masked = bool(header[1] & 0x80)
                length = header[1] & 0x7F
                if length == 126:
                    length = int.from_bytes(self.file.read(2), "big")
                elif length == 127:
                    length = int.from_bytes(self.file.read(8), "big")
                mask = self.file.read(4) if masked else b""
                data = self.file.read(length)
                if masked:
                    data = bytes(byte ^ mask[index % 4] for index, byte in enumerate(data))
                if opcode == 0x1:
                    try:
                        message = json.loads(data.decode("utf-8"))
                    except ValueError:
                        continue
                    with self.lock:
                        self.events.append(message)
                elif opcode == 0x8:
                    break
                elif opcode == 0x9:
                    self._send_pong(data)
        except (OSError, ValueError):
            pass
        finally:
            self.closed = True

    def snapshot(self):
        with self.lock:
            return list(self.events)

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass
