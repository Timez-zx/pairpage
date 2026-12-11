"""Start a local editor and wait for it to register before returning its address."""
import os
import subprocess
import sys
import time
import urllib.request

from common import REG_DIR, free_port, running_editors

LOGS = os.path.join(os.path.dirname(REG_DIR), "logs")


def answers(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/main", timeout=1) as r:
            return r.status == 200
    except Exception:
        return False


def tail(path, n=20):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return "".join(f.readlines()[-n:]).strip()
    except OSError:
        return ""


def start(main_abs, review_all):
    """Run serve.py detached from this shell, so it outlives the command and the turn; wait until it answers."""
    paper, main = os.path.dirname(main_abs), os.path.basename(main_abs)
    port = free_port()
    os.makedirs(LOGS, exist_ok=True)
    log = os.path.join(LOGS, f"{port}.log")
    cmd = [sys.executable or "python3", os.path.join(os.path.dirname(__file__), "serve.py"), paper, main, str(port)] + (["--review-all"] if review_all else [])
    env = {k: v for k, v in os.environ.items() if k != "PORT"}
    with open(log, "w", encoding="utf-8") as out:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                env=env, cwd=paper, start_new_session=True)
    deadline = time.time() + 15
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"The editor exited while starting ({log}): {tail(log)}")
        if any(e["pid"] == proc.pid and e["port"] == port for e in running_editors()) and answers(port):
            return port, log
        time.sleep(0.2)
    proc.terminate()
    raise RuntimeError(f"The editor did not answer within 15 seconds ({log}): {tail(log)}")


def open_editor(main_abs, review_all=False):
    """Serialize discovery and launch so simultaneous chats reuse the same server."""
    cache = os.path.dirname(REG_DIR)
    os.makedirs(cache, exist_ok=True)
    with open(os.path.join(cache, "launch.lock"), "a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        for editor in running_editors():
            if os.path.join(editor["paper"], editor["main"]) == main_abs and answers(editor["port"]):
                return editor["port"], None, True
        port, log = start(main_abs, review_all)
        return port, log, False
