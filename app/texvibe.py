#!/usr/bin/env python3
"""texvibe command line. Agent-neutral: any agent (or person) that can run a command can use it.

  texvibe.py setup [MAIN.tex] [--project DIR]   find the paper, check TeX, pick a port, write .claude/launch.json
  texvibe.py serve [MAIN.tex] [--project DIR]   run the editor in this terminal instead
  texvibe.py selection [--cwd DIR]              print what the user has selected in an open editor
  texvibe.py hook --agent claude                prompt hook: the same, as context for the agent (payload on stdin)

setup prints JSON. Exit code 3: several main files, pass one; 2: other errors.
"""
import argparse, json, os, re, shutil, subprocess, sys, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from common import free_port, port_free, running_editors, tex_env  # noqa: E402

SERVE = os.path.join(HERE, "serve.py")
SKIP_DIRS = {"node_modules", "build", "out", "dist", "__pycache__", "venv"}
TOOLS = ("latexmk", "pdflatex", "synctex")


def fail(msg, code=2, **extra):
    print(json.dumps({"error": msg, **extra}, indent=1))
    sys.exit(code)


def find_mains(project):
    """.tex files under project (4 levels deep) that contain \\documentclass outside a comment."""
    out = []
    for d, dirs, files in os.walk(project):
        dirs[:] = sorted(x for x in dirs if not x.startswith(".") and x not in SKIP_DIRS)
        if os.path.relpath(d, project).count(os.sep) >= 3:
            dirs[:] = []
        for f in sorted(files):
            if f.endswith(".tex"):
                try:
                    head = open(os.path.join(d, f), encoding="utf-8", errors="ignore").read(20000)
                except OSError:
                    continue
                if re.search(r"^[^%\n]*\\documentclass", head, re.M):
                    out.append(os.path.join(d, f))
    return out


def resolve_main(arg, project):
    if arg:
        p = os.path.realpath(os.path.join(project, arg))
        if not os.path.isfile(p):
            fail(f"no such file: {arg}")
        return p
    mains = find_mains(project)
    if not mains:
        fail(f"no .tex file with \\documentclass under {project}; pass the main file")
    if len(mains) > 1:
        fail("several main .tex files; pass one", 3, candidates=[os.path.relpath(m, project) for m in mains])
    return os.path.realpath(mains[0])


def install_hint():
    if sys.platform == "darwin":
        return "brew install --cask mactex-no-gui"
    if shutil.which("apt-get"):
        return "sudo apt-get install -y latexmk texlive-latex-extra"
    if shutil.which("dnf"):
        return "sudo dnf install -y latexmk texlive-scheme-medium"
    return "install TeX Live (https://tug.org/texlive/) with latexmk and synctex"


def git(project, *args):
    r = subprocess.run(["git", "-C", project, *args], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def exclude_locally(project, paths):
    """Add machine-local files to .git/info/exclude (never to a tracked .gitignore). Returns what was added."""
    top = git(project, "rev-parse", "--show-toplevel")
    excl = git(project, "rev-parse", "--git-path", "info/exclude")
    if not top or not excl:
        return []
    excl = excl if os.path.isabs(excl) else os.path.join(project, excl)
    added = []
    for p in paths:
        rel = os.path.relpath(os.path.realpath(p), os.path.realpath(top))
        if rel.startswith(".."):
            continue  # outside this repository
        if git(top, "ls-files", "--error-unmatch", rel) is not None or git(top, "check-ignore", "-q", rel) is not None:
            continue  # tracked, or ignored already
        added.append("/" + rel)
    if added:
        os.makedirs(os.path.dirname(excl), exist_ok=True)
        with open(excl, "a", encoding="utf-8") as f:
            f.write("\n# texvibe (machine-local)\n" + "\n".join(added) + "\n")
    return added


def ours(cfg, paper, main):
    a = cfg.get("runtimeArgs") or []
    return len(a) >= 3 and os.path.basename(a[0]) == "serve.py" and os.path.realpath(a[1]) == paper and a[2] == main


def setup(args):
    project = os.path.realpath(args.project or os.getcwd())
    main_abs = resolve_main(args.main, project)
    paper, main = os.path.dirname(main_abs), os.path.basename(main_abs)
    env = tex_env()
    missing = [t for t in TOOLS if not shutil.which(t, path=env["PATH"])]

    # already running for this paper (from an earlier session)?
    live = next((s for s in running_editors() if s.get("paper") == paper and s.get("main") == main), None)

    path = os.path.join(project, ".claude", "launch.json")
    data = {"version": "0.0.1", "configurations": []}
    if os.path.exists(path):
        try:
            data = json.load(open(path, encoding="utf-8"))
        except ValueError:
            fail(f"{path} is not plain JSON (comments?); fix it or add the texvibe configuration by hand")
    cfgs = data.setdefault("configurations", [])
    mine = next((c for c in cfgs if ours(c, paper, main)), None)
    others = [c for c in cfgs if c is not mine]
    taken_ports = {c.get("port") for c in others}
    if live:
        port = live["port"]
    elif mine and mine.get("port") and mine["port"] not in taken_ports and port_free(mine["port"]):
        port = mine["port"]
    else:
        port = free_port(avoid=taken_ports)
    if mine:
        name = mine["name"]
    else:
        names = {c.get("name") for c in others}
        name = "texvibe" if "texvibe" not in names else f"texvibe-{os.path.basename(paper)}"
        k = 2
        while name in names:
            name, k = f"texvibe-{os.path.basename(paper)}-{k}", k + 1
        mine = {"name": name}
        cfgs.append(mine)
    mine.update(runtimeExecutable=sys.executable or "python3", runtimeArgs=[SERVE, paper, main, str(port)], port=port)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")

    excluded = exclude_locally(project, [path, os.path.join(paper, ".editor-state.json")])
    print(json.dumps({
        "name": name, "port": port, "url": f"http://localhost:{port}", "running": bool(live),
        "paper": os.path.relpath(paper, project) or ".", "main": main,
        "missing": missing, "install": install_hint() if missing else None,
        "launch_json": os.path.relpath(path, project), "excluded_from_git": excluded,
        "command": f"{sys.executable or 'python3'} {SERVE} {paper} {main} {port}",
    }, indent=1))


def serve(args):
    project = os.path.realpath(args.project or os.getcwd())
    main_abs = resolve_main(args.main, project)
    port = args.port or free_port()
    env = {k: v for k, v in os.environ.items() if k != "PORT"}
    os.execve(sys.executable, [sys.executable, SERVE, os.path.dirname(main_abs), os.path.basename(main_abs), str(port)], env)


def editors_for(cwd):
    """Running editors for the project at cwd: the paper folder is cwd, inside it, or contains it."""
    cwd = os.path.realpath(cwd)
    return [s for s in running_editors() if (p := s.get("paper", "")) == cwd or p.startswith(cwd + os.sep) or cwd.startswith(p + os.sep)]


def fetch(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/selection", timeout=1) as r:
            return json.load(r)
    except Exception:
        return None


def context(cwd):
    """Text for the agent: that the editor is open, how edits are reviewed, and what is selected."""
    blocks = []
    for e in editors_for(cwd):
        s = fetch(e["port"])
        if not s or not s.get("pageOpen") or s.get("paused"):
            continue
        rp = os.path.relpath(e["paper"], os.path.realpath(cwd))
        fp = lambda f: os.path.normpath(os.path.join(rp, f)) if f else f
        span = lambda f, a, b: f"{fp(f)}:{a}" + (f"-{b}" if b and b != a else "")
        lines = [f"[texvibe] The user has the paper editor open on {fp(e['main'])}. When asked for a change, edit the .tex "
                 f"files directly, one sentence per line; the editor shows each edit to the user as a suggestion to accept or reject."]
        parts = []
        pdf = s.get("pdf") or {}
        src = pdf.get("src")
        at = f", {span(src['file'], src['line'], src.get('toLine'))}" if src else ""
        if pdf.get("text"):
            parts.append(f"Selected on the PDF (page {pdf['page']}{at}):\n\"{pdf['text'][:2000]}\"")
        elif pdf.get("box"):
            parts.append(f"Boxed area on the PDF (page {pdf['page']}, box {pdf['box']} in PDF points from the top left{at}).")
        sel = s.get("source") or {}
        if sel.get("text"):
            parts.append(f"Selected in the source editor ({span(s.get('file'), sel['fromLine'], sel['toLine'])}):\n\"{sel['text'][:2000]}\"")
        if parts:
            lines.append("What the user has selected right now (it may or may not be what this message is about):")
            lines += parts
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def selection(args):
    ctx = context(args.cwd or os.getcwd())
    print(ctx or "texvibe: no open editor for this folder")


def hook(args):
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        payload = {}
    ctx = context(payload.get("cwd") or os.getcwd())
    if not ctx:
        return
    if args.agent == "claude":
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": ctx}}, ensure_ascii=False))
    else:   # plain stdout, which other agents' prompt hooks add as context
        print(ctx)


def main():
    ap = argparse.ArgumentParser(prog="texvibe", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("setup", "serve"):
        p = sub.add_parser(name)
        p.add_argument("main", nargs="?")
        p.add_argument("--project")
        if name == "serve":
            p.add_argument("--port", type=int)
    sub.add_parser("selection").add_argument("--cwd")
    sub.add_parser("hook").add_argument("--agent", choices=["claude", "text"], default="text")
    args = ap.parse_args()
    {"setup": setup, "serve": serve, "selection": selection, "hook": hook}[args.cmd](args)


if __name__ == "__main__":
    main()
