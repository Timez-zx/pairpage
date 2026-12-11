"""Codex: the CODEX_THREAD_ID chat, apply_patch edits, and the chat's session log.

Codex runs PostToolUse hooks for its apply_patch tool, but not for `apply_patch <<'PATCH'` run as a shell
command; both are logged in the chat's session log, which the editor follows (session_log.py).
"""
import os
import re
import urllib.parse

from hostapi import Host, hook_json
from paper import post

from . import session_log


class Codex(Host):
    name = "codex"
    edit_tool = "apply_patch"

    def session(self, args):
        return args.session_id or os.environ.get("CODEX_THREAD_ID")

    def edited_files(self, event):
        if event.get("tool_name") != "apply_patch":
            return []
        args = event.get("tool_input") or {}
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

    def opened(self, port, session):
        follow(port, session_log.find(session))

    def prompted(self, event, editors):
        for e in editors:
            follow(e["port"], event.get("transcript_path"))

    def follower(self, on_write):
        return session_log.Follower(on_write)

    def print_context(self, text):
        hook_json(text)


def follow(port, log):
    """Have the editor on port follow a chat's session log, so every patch in it becomes a suggestion."""
    if log:
        post(port, "/follow?host=codex&log=" + urllib.parse.quote(log))


HOST = Codex()
