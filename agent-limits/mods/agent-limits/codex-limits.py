#!/usr/bin/env python3
"""Read Codex account rate limits via `codex app-server --stdio` JSON-RPC."""

import json
import os
import select
import subprocess
import sys
import time


def send(proc, payload):
    proc.stdin.write((json.dumps(payload) + "\n").encode("utf-8"))
    proc.stdin.flush()


def read_response(proc, target_id, deadline):
    fd = proc.stdout.fileno()
    buf = b""
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Timed out waiting for codex app-server response.")
        ready, _, _ = select.select([fd], [], [], remaining)
        if not ready:
            raise TimeoutError("Timed out waiting for codex app-server response.")
        chunk = os.read(fd, 65536)
        if not chunk:
            err = proc.stderr.read().decode("utf-8", "replace").strip()
            raise RuntimeError(err or "codex app-server closed stdout before responding.")
        buf += chunk
        while b"\n" in buf:
            raw_line, buf = buf.split(b"\n", 1)
            line = raw_line.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if msg.get("id") == target_id:
                return msg


def main():
    codex_bin = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else "codex"
    if "\x00" in codex_bin:
        sys.stderr.write("Invalid codex executable path.\n")
        return 2

    deadline = time.monotonic() + 12.0
    try:
        proc = subprocess.Popen(
            [codex_bin, "app-server", "--stdio"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    except OSError as exc:
        sys.stderr.write(f"Could not start {codex_bin}: {exc}\n")
        return 1

    try:
        send(
            proc,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {"clientInfo": {"name": "herdr-agent-limits", "version": "0.1.0"}},
            },
        )
        init_msg = read_response(proc, 1, deadline)
        if "error" in init_msg:
            err = init_msg["error"]
            sys.stderr.write((err.get("message") if isinstance(err, dict) else str(err)) + "\n")
            return 1

        send(proc, {"jsonrpc": "2.0", "method": "initialized"})
        send(
            proc,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "account/rateLimits/read",
                "params": {"excludeResetCreditDetails": False},
            },
        )
        reply = read_response(proc, 2, deadline)
        if "error" in reply:
            err = reply["error"]
            sys.stderr.write((err.get("message") if isinstance(err, dict) else str(err)) + "\n")
            return 1

        sys.stdout.write(json.dumps(reply.get("result") or {}) + "\n")
        return 0
    except Exception as exc:
        sys.stderr.write(f"{exc}\n")
        return 1
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass
        try:
            proc.terminate()
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=1.0)
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
