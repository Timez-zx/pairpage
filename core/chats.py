"""Keep each chat attached to the paper it opened, and read the hook event an agent passes on stdin."""
import hashlib
import json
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
