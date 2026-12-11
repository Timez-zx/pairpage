"""Claude Code: Edit/Write edits, and `setup`, which writes the .claude/launch.json that the Claude app's
preview tool starts servers from."""
import json
import os
import shlex
import sys

import chats
from common import code_id, free_port, port_free, stop_editor, stop_renamed
from hostapi import Host, hook_json
from paper import SERVE, editor_for, exclude_locally, fail, install_hint, missing_tools, protected, resolve_main


class Claude(Host):
    name = "claude"
    edit_tool = "Edit or Write"

    def edited_files(self, event):
        args = event.get("tool_input") or {}
        if event.get("tool_name") in (None, "Edit", "Write", "MultiEdit") and isinstance(args, dict):
            path = args.get("file_path")
            if isinstance(path, str) and path:
                return [path]
        return []

    def commands(self):
        return {"setup": (setup_arguments, setup)}

    def print_context(self, text):
        hook_json(text)


def setup_arguments(p):
    p.add_argument("main", nargs="?")
    p.add_argument("--project")
    p.add_argument("--session-id")


def ours(cfg, paper, main):
    a = cfg.get("runtimeArgs") or []
    return len(a) >= 3 and os.path.basename(a[0]) == "serve.py" and os.path.realpath(a[1]) == paper and a[2] == main


def setup(args):
    project = os.path.realpath(args.project or os.getcwd())
    main_abs = resolve_main(args.main, project)
    paper, main = os.path.dirname(main_abs), os.path.basename(main_abs)
    missing = missing_tools(main_abs)

    # already running for this paper (from an earlier session)? An editor from older pairpage (or texvibe) code is stopped,
    # keeping its port, so the preview tool starts the new code there and the open page reloads into it.
    live = editor_for(main_abs)
    old_port = None
    if live and live.get("code") != code_id() and stop_editor(live):
        old_port, live = live["port"], None
    elif not live:
        old_port = stop_renamed(main_abs)

    path = os.path.join(project, ".claude", "launch.json")
    data = {"version": "0.0.1", "configurations": []}
    if os.path.exists(path):
        try:
            data = json.load(open(path, encoding="utf-8"))
        except ValueError:
            fail(f"{path} is not plain JSON (comments?); fix it or add the pairpage configuration by hand")
    cfgs = data.setdefault("configurations", [])
    mine = next((c for c in cfgs if ours(c, paper, main)), None)
    others = [c for c in cfgs if c is not mine]
    taken_ports = {c.get("port") for c in others}
    if live:
        port = live["port"]
    elif old_port and old_port not in taken_ports and port_free(old_port):
        port = old_port
    elif mine and mine.get("port") and mine["port"] not in taken_ports and port_free(mine["port"]):
        port = mine["port"]
    else:
        port = free_port(avoid=taken_ports)
    if mine:
        name = mine["name"]
    else:
        names = {c.get("name") for c in others}
        name = "pairpage" if "pairpage" not in names else f"pairpage-{os.path.basename(paper)}"
        k = 2
        while name in names:
            name, k = f"pairpage-{os.path.basename(paper)}-{k}", k + 1
        mine = {"name": name}
        cfgs.append(mine)
    mine.update(runtimeExecutable=sys.executable or "python3", runtimeArgs=[SERVE, paper, main, str(port)], port=port)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")

    excluded = exclude_locally(project, [path, os.path.join(paper, ".editor-state.json")])
    if not missing:
        chats.bind(HOST.name, args.session_id, main_abs)
    print(json.dumps({
        "name": name, "port": port, "url": f"http://localhost:{port}", "running": bool(live), "updated": bool(old_port),
        "paper": os.path.relpath(paper, project) or ".", "main": main,
        "missing": missing, "install": install_hint() if missing else None,
        # an app-started server can't read these folders (macOS privacy protection): start it from the shell
        "start_from_shell": protected(paper),
        "launch_json": os.path.relpath(path, project), "excluded_from_git": excluded,
        "command": shlex.join([sys.executable or "python3", SERVE, paper, main, str(port)]),
    }, indent=1))


HOST = Claude()
