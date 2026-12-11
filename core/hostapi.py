"""What core/ needs from an agent, and where it finds one.

Everything specific to one agent lives in hosts/<name>/adapter.py, which defines
HOST, an instance of a Host subclass. core/ never names an agent: the CLI loads the adapter named by --agent,
and the server loads one only to follow its session log. Adapters may import core modules (paper, chats,
context, common, hostapi); core modules import an adapter only through load().
"""
import importlib
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOSTS = os.path.join(ROOT, "hosts")


class Host:
    """An agent pairpage works with. The defaults suit an agent with no hooks, which runs the CLI itself."""

    name = "text"
    edit_tool = None   # the agent's tool for editing files, named in the context; None: tell it to run `mark FILE`

    def session(self, args):
        """The id of the chat running this command, to attach the paper it opens to that chat."""
        return getattr(args, "session_id", None)

    def edited_files(self, event):
        """The files an edit hook's event says the agent wrote (relative to the event's cwd, or absolute)."""
        return []

    def opened(self, port, session):
        """After `open` started or reused the editor on port for this chat."""

    def prompted(self, event, editors):
        """On each prompt hook, before the context is built, with the editors the context is about."""

    def follower(self, on_write):
        """For the server: an object whose follow(log) reads the agent's session log and calls on_write(path)
        for each file the agent wrote, or None when the agent has no such log."""
        return None

    def commands(self):
        """Extra CLI commands: {name: (add_arguments(parser), run(args))}."""
        return {}

    def print_context(self, text):
        """Give a prompt hook's context to the agent: plain stdout, which many agents add to the prompt."""
        print(text)


def hook_json(text):
    """Prompt hook output as hookSpecificOutput JSON, which several agents read."""
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": text}},
                     ensure_ascii=False))


def names():
    """The agents with an adapter."""
    return sorted(d for d in os.listdir(HOSTS) if os.path.isfile(os.path.join(HOSTS, d, "adapter.py")))


def load(name):
    """The Host for an agent name, or the plain one for "text"."""
    if name == Host.name:
        return Host()
    if name not in names():
        raise ValueError(f"no adapter for {name!r}")
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    return importlib.import_module(f"hosts.{name}.adapter").HOST
