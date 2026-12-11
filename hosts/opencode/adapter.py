"""OpenCode: no hooks. Its skill runs `selection` for the context and `mark FILE` after an edit."""
from hostapi import Host


class OpenCode(Host):
    name = "opencode"


HOST = OpenCode()
