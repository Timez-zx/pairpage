#!/usr/bin/env python3
"""Compatibility entry point for earlier installations of the Codex plugin."""
import sys

from texvibe import main

if __name__ == "__main__":
    commands = {"open": ["open"], "prompt": ["hook"], "mark": ["mark", "--hook"]}
    args = sys.argv[1:]
    if args and args[0] in commands:
        args = commands[args[0]] + ["--agent", "codex"] + args[1:]
    main(args)
