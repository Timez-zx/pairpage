"""Translate host hook events and keep each chat attached to the paper it opened."""
import hashlib
import json
import re
from pathlib import Path

from common import REG_DIR, write_json


def binding_file(agent, session):
    key = hashlib.sha256(session.encode()).hexdigest()
    return Path(REG_DIR).parent / (agent + "-chats") / (key + ".json")


def bind(agent, session, main):
    if session:
        path = binding_file(agent, session)
        path.parent.mkdir(parents=True, exist_ok=True)
        write_json(path, main)


def bound_paper(agent, session):
    if session:
        try:
            return json.loads(binding_file(agent, session).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
    return None


def read_event(stream):
    try:
        event = json.load(stream)
    except ValueError:
        return {}
    return event if isinstance(event, dict) else {}


def edited_files(agent, event):
    tool = event.get("tool_name")
    args = event.get("tool_input") or {}
    if agent == "claude":
        if tool in (None, "Edit", "Write", "MultiEdit") and isinstance(args, dict):
            path = args.get("file_path")
            if isinstance(path, str) and path:
                return [path]
        return []
    if tool != "apply_patch":
        return []
    output = event.get("tool_response")
    if isinstance(output, dict):
        if output.get("exit_code", 0) != 0 or output.get("isError"):
            return []
        output = output.get("output") or output.get("stdout")
    if isinstance(output, str) and output:
        rc = re.match(r"Exit code: (\d+)", output)
        if rc and int(rc[1]) != 0:
            return []
        paths = re.findall(r"^[AM] (.+)$", output, re.MULTILINE)
        if paths:
            return paths
        if not rc:  # Unrecognized nonempty output may be an error.
            return []
    # Some hosts omit the file list on success. Mark the destination of a move.
    patch = args
    if isinstance(args, dict):
        patch = args.get("command") or args.get("input") or args.get("patch")
    paths = []
    for line in patch.splitlines() if isinstance(patch, str) else ():
        if line.startswith(("*** Update File: ", "*** Add File: ")):
            paths.append(line.split(": ", 1)[1])
        elif line.startswith("*** Move to: ") and paths:
            paths[-1] = line[len("*** Move to: "):]
    return paths
