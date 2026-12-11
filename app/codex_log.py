"""Follow Codex session logs, so every file Codex patches becomes a suggestion.

Codex runs PostToolUse hooks for its apply_patch tool, but not when the model runs `apply_patch <<'PATCH'` as a shell
command, which Codex intercepts and applies the same way. Both forms are logged in the chat's rollout file
(~/.codex/sessions/YYYY/MM/DD/rollout-...-<thread id>.jsonl) as a completed FileChange item with absolute paths.
The editor follows the logs of the chats attached to it and marks those files as the agent's.
"""
import glob
import json
import os
import re
import threading
import time

LOG_NAME = re.compile(r"^rollout-.+\.jsonl$")
THREAD_ID = re.compile(r"^[0-9A-Za-z-]{8,80}$")
KEEP = 8      # logs followed at once; the oldest is dropped
POLL = 0.25   # seconds; a change waits a few seconds for its mark before it loads as someone else's


def roots():
    homes = {os.environ.get("CODEX_HOME") or "", os.path.expanduser("~/.codex")}
    return [os.path.realpath(os.path.join(h, d)) for h in homes if h for d in ("sessions", "archived_sessions")]


def valid(path):
    """A Codex rollout log under a Codex sessions folder, as a real path, or None."""
    if not isinstance(path, str) or not path:
        return None
    p = os.path.realpath(path)
    if not LOG_NAME.match(os.path.basename(p)) or not os.path.isfile(p):
        return None
    return p if any(p.startswith(r + os.sep) for r in roots()) else None


def find(thread_id):
    """The rollout log of a Codex thread (CODEX_THREAD_ID), or None."""
    if not thread_id or not THREAD_ID.match(thread_id):
        return None
    hits = [p for r in roots() for p in glob.glob(os.path.join(r, "**", f"rollout-*-{thread_id}.jsonl"), recursive=True)]
    return max(hits, key=os.path.getmtime) if hits else None


def written(event):
    """Absolute paths a logged event says Codex wrote: completed FileChange items, the target of a move."""
    p = event.get("payload") if isinstance(event, dict) else None
    item = p.get("item") if isinstance(p, dict) and p.get("type") == "item_completed" else None
    if not isinstance(item, dict) or item.get("type") != "FileChange" or item.get("status") != "completed":
        return []
    out = []
    for path, change in (item.get("changes") or {}).items():
        change = change if isinstance(change, dict) else {}
        if change.get("type") == "delete":
            continue
        target = change.get("move_path") or path
        if isinstance(target, str) and os.path.isabs(target):
            out.append(target)
    return out


class Follower:
    """Reads new lines of the followed logs and calls on_write(path) for each file Codex wrote."""

    def __init__(self, on_write):
        self.on_write = on_write
        self.logs = {}   # path -> offset of the first byte not read yet
        self.lock = threading.Lock()
        self.thread = None

    def follow(self, path):
        p = valid(path)
        if not p:
            return False
        with self.lock:
            if p not in self.logs:
                self.logs[p] = os.path.getsize(p)   # only what is written from now on
                while len(self.logs) > KEEP:
                    self.logs.pop(next(iter(self.logs)))
            if not self.thread:
                self.thread = threading.Thread(target=self.run, daemon=True)
                self.thread.start()
        return True

    def run(self):
        while True:
            with self.lock:
                logs = list(self.logs.items())
            for path, offset in logs:
                try:
                    self.read(path, offset)
                except Exception:
                    pass
            time.sleep(POLL)

    def read(self, path, offset):
        try:
            size = os.path.getsize(path)
        except OSError:
            with self.lock:
                self.logs.pop(path, None)
            return
        if size <= offset:
            if size < offset:
                with self.lock:
                    self.logs[path] = size
            return
        with open(path, "rb") as f:
            f.seek(offset)
            data = f.read(size - offset)
        end = data.rfind(b"\n") + 1          # leave a partly written line for the next round
        if not end:
            return
        with self.lock:
            if path in self.logs:
                self.logs[path] = offset + end
        for line in data[:end].splitlines():
            if b"FileChange" not in line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            for target in written(event):
                self.on_write(target)
