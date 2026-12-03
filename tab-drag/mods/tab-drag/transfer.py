#!/usr/bin/env python3
"""Move a live Herdr tab between spaces via herdr-core JSON-RPC (`hc connect`)."""

import copy
import json
import os
import secrets
import select
import shutil
import subprocess
import sys
import time

DOC_NAME = "herdr-app"
MAX_CONFLICT_RETRIES = 6
DEFAULT_TIMEOUT_SECS = 12.0


def strip_machine(identifier, machine):
    if not isinstance(identifier, str):
        return ""
    if machine:
        prefix = f"{machine}/"
        if identifier.startswith(prefix):
            return identifier[len(prefix) :]
    return identifier


def qualify_machine(local_id, machine):
    return f"{machine}/{local_id}" if machine else local_id


def collect_terminals(node):
    found = []
    seen = set()

    def walk(cur):
        if not isinstance(cur, dict):
            return
        content = cur.get("content")
        if isinstance(content, dict):
            term = content.get("terminal")
            if isinstance(term, str) and term and term not in seen:
                seen.add(term)
                found.append(term)
        children = cur.get("children")
        if isinstance(children, list):
            for child in children:
                walk(child)

    walk(node)
    return found


def generate_space_id(existing_ids):
    for _ in range(16):
        candidate = f"sp{secrets.token_hex(16)}"
        if candidate not in existing_ids:
            return candidate
    raise RuntimeError("Could not generate a unique space id.")


def apply_transfer(doc, *, action, tab_id, source_space_id, target_space_id=None, folder=""):
    """Pure transformation of the `herdr-app` core document.

    Returns (updated_doc, final_target_space_id, removed_source_space, local_terminals).
    """
    if not isinstance(doc, dict) or not isinstance(doc.get("spaces"), list):
        raise ValueError("Herdr layout document is missing spaces.")
    if not tab_id or not source_space_id:
        raise ValueError("Missing tab or source space id.")
    if action not in ("move", "new-space"):
        raise ValueError(f"Unsupported transfer action: {action}")

    updated = copy.deepcopy(doc)
    spaces = updated["spaces"]

    source_idx = next((i for i, s in enumerate(spaces) if isinstance(s, dict) and s.get("id") == source_space_id), None)
    if source_idx is None:
        raise ValueError("Source space no longer exists.")

    source_space = spaces[source_idx]
    source_tabs = source_space.get("tabs")
    if not isinstance(source_tabs, list):
        raise ValueError("Source space has no tabs list.")

    tab_idx = next((i for i, t in enumerate(source_tabs) if isinstance(t, dict) and t.get("id") == tab_id), None)
    if tab_idx is None:
        raise ValueError("Tab no longer exists in source space.")

    if action == "move":
        if not target_space_id:
            raise ValueError("Missing target space id.")
        if target_space_id == source_space_id:
            raise ValueError("Tab is already in the target space.")
        target_space = next((s for s in spaces if isinstance(s, dict) and s.get("id") == target_space_id), None)
        if target_space is None:
            raise ValueError("Target space no longer exists.")

        moved_tab = source_tabs.pop(tab_idx)
        target_tabs = target_space.get("tabs")
        if not isinstance(target_tabs, list):
            target_tabs = []
            target_space["tabs"] = target_tabs
        target_tabs.append(moved_tab)

        removed_source = False
        if len(source_tabs) == 0:
            spaces.pop(source_idx)
            removed_source = True

        terminals = collect_terminals(moved_tab.get("root"))
        return updated, target_space_id, removed_source, terminals

    # action == "new-space"
    if len(source_tabs) <= 1:
        raise ValueError("Cannot detach the only tab into a new space.")

    existing_ids = {s.get("id") for s in spaces if isinstance(s, dict) and isinstance(s.get("id"), str)}
    new_space_id = generate_space_id(existing_ids)
    moved_tab = source_tabs.pop(tab_idx)
    new_folder = folder if isinstance(folder, str) and folder else (source_space.get("folder") or "")
    spaces.append(
        {
            "id": new_space_id,
            "name": "",
            "folder": new_folder,
            "tabs": [moved_tab],
        }
    )

    terminals = collect_terminals(moved_tab.get("root"))
    return updated, new_space_id, False, terminals


def resolve_hc_binary(preferred=None):
    candidates = []
    if isinstance(preferred, str) and preferred.strip():
        candidates.append(os.path.expanduser(preferred.strip()))
    candidates.extend(
        [
            "hc",
            os.path.expanduser("~/.local/bin/hc"),
            "/opt/homebrew/bin/hc",
            "/usr/local/bin/hc",
        ]
    )
    for cand in candidates:
        if "\x00" in cand:
            continue
        found = shutil.which(cand) if os.sep not in cand else (cand if os.access(cand, os.X_OK) else None)
        if found:
            return found
    raise FileNotFoundError("Could not find herdr-core (`hc`) binary.")


class CoreRpcClient:
    def __init__(self, hc_bin, timeout_secs=DEFAULT_TIMEOUT_SECS):
        self.hc_bin = hc_bin
        self.deadline = time.monotonic() + timeout_secs
        self.next_id = 1
        self.buf = b""
        self.proc = subprocess.Popen(
            [hc_bin, "connect"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

    def close(self):
        proc = self.proc
        if proc is None:
            return
        self.proc = None
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=1.5)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                proc.kill()

    def call(self, method, params):
        req_id = self.next_id
        self.next_id += 1
        payload = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}
        data = (json.dumps(payload) + "\n").encode("utf-8")
        self.proc.stdin.write(data)
        self.proc.stdin.flush()

        while True:
            msg = self._read_message()
            if msg.get("id") == req_id:
                return msg

    def _read_message(self):
        if os.name != "posix":
            raw = self.proc.stdout.readline()
            if not raw:
                err = self.proc.stderr.read().decode("utf-8", "replace").strip()
                raise RuntimeError(err or "herdr-core closed stdout before responding.")
            return json.loads(raw.decode("utf-8", "replace"))

        fd = self.proc.stdout.fileno()
        while True:
            while b"\n" in self.buf:
                raw_line, self.buf = self.buf.split(b"\n", 1)
                line = raw_line.decode("utf-8", "replace").strip()
                if not line:
                    continue
                try:
                    return json.loads(line)
                except json.JSONDecodeError:
                    continue
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Timed out waiting for herdr-core response.")
            ready, _, _ = select.select([fd], [], [], remaining)
            if not ready:
                raise TimeoutError("Timed out waiting for herdr-core response.")
            chunk = os.read(fd, 65536)
            if not chunk:
                err = self.proc.stderr.read().decode("utf-8", "replace").strip()
                raise RuntimeError(err or "herdr-core closed stdout before responding.")
            self.buf += chunk


def rpc_error_info(reply):
    err = reply.get("error")
    if not isinstance(err, dict):
        return None, None
    data = err.get("data")
    kind = data.get("kind") if isinstance(data, dict) else None
    msg = err.get("message") or kind or "herdr-core RPC error"
    return kind, str(msg)


def execute_transfer(payload):
    action = payload.get("action")
    machine = payload.get("machine") or None
    if machine is not None and not isinstance(machine, str):
        raise ValueError("Invalid machine name.")

    tab_local = strip_machine(payload.get("tabId"), machine)
    source_local = strip_machine(payload.get("sourceSpaceId"), machine)
    target_local = strip_machine(payload.get("targetSpaceId"), machine) if action == "move" else None
    folder = payload.get("folder") if isinstance(payload.get("folder"), str) else ""

    hc_bin = resolve_hc_binary(payload.get("hc"))
    client = CoreRpcClient(hc_bin)
    try:
        doc_params = {"name": DOC_NAME}
        if machine:
            doc_params["on"] = machine

        final_target_local = None
        removed_source = False
        local_terminals = []

        for attempt in range(MAX_CONFLICT_RETRIES):
            get_reply = client.call("doc.get", doc_params)
            kind, msg = rpc_error_info(get_reply)
            if kind or msg:
                raise RuntimeError(f"doc.get failed: {msg}")

            result = get_reply.get("result") or {}
            doc_value = result.get("value")
            version = result.get("version", 0)

            updated_doc, final_target_local, removed_source, local_terminals = apply_transfer(
                doc_value,
                action=action,
                tab_id=tab_local,
                source_space_id=source_local,
                target_space_id=target_local,
                folder=folder,
            )

            set_params = {
                "name": DOC_NAME,
                "value": updated_doc,
                "version": version,
            }
            if machine:
                set_params["on"] = machine

            set_reply = client.call("doc.set", set_params)
            kind, msg = rpc_error_info(set_reply)
            if not kind and not msg:
                break
            if kind == "conflict" and attempt + 1 < MAX_CONFLICT_RETRIES:
                continue
            raise RuntimeError(f"doc.set failed: {msg}")
        else:
            raise RuntimeError("Could not save layout after repeated version conflicts.")

        relabeled = []
        for local_term in local_terminals:
            qualified_term = qualify_machine(local_term, machine)
            lbl_reply = client.call(
                "terminal.label",
                {
                    "terminal": qualified_term,
                    "labels": {
                        "herdr.space": final_target_local,
                        "herdr.tab": tab_local,
                    },
                },
            )
            kind, msg = rpc_error_info(lbl_reply)
            if kind == "not_found":
                # Terminal exited concurrently while moving.
                continue
            if kind or msg:
                raise RuntimeError(f"terminal.label failed for {qualified_term}: {msg}")
            relabeled.append(qualified_term)

        return {
            "ok": True,
            "targetSpaceId": qualify_machine(final_target_local, machine),
            "tabId": qualify_machine(tab_local, machine),
            "removedSourceSpace": removed_source,
            "terminalsRelabeled": relabeled,
        }
    finally:
        client.close()


def main():
    if len(sys.argv) < 2:
        sys.stdout.write(json.dumps({"ok": False, "error": "Missing JSON payload argument."}) + "\n")
        return 2
    try:
        payload = json.loads(sys.argv[1])
        if not isinstance(payload, dict):
            raise ValueError("Payload must be a JSON object.")
        result = execute_transfer(payload)
        sys.stdout.write(json.dumps(result) + "\n")
        return 0
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
