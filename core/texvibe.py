#!/usr/bin/env python3
"""texvibe command line. Agent-neutral: any agent (or person) that can run a command can use it.

  texvibe.py setup [MAIN.tex] [--project DIR]   find the paper, check TeX, pick a port, write .claude/launch.json
  texvibe.py open --agent codex|claude|opencode [MAIN.tex]  start or reuse the local editor
  texvibe.py serve [MAIN.tex] [--project DIR] [--review-all]
                                                run the editor in this terminal instead; --review-all turns every
                                                change on disk into a suggestion, for agents that can't run `mark`
  texvibe.py mark FILE...                       tell open editors that the agent just wrote FILE, so its change
                                                shows as a suggestion (other changes on disk load directly)
  texvibe.py mark --hook                        the same, as an edit hook (Claude's PostToolUse payload on stdin)
  texvibe.py selection [--cwd DIR] [--main MAIN.tex]  read the current editor or PDF reader selection
  texvibe.py hook --agent claude                prompt hook: the same, as context for the agent (payload on stdin)
  texvibe.py read PAPER.pdf                     copy another PDF (a downloaded paper) in to read with the user; prints its reader's URL
  texvibe.py note --page N --quote "words" --note "why"
                                                mark a passage of that PDF with a note: the editor highlights the quoted words

setup prints JSON. Exit code 3: several main files, pass one; 2: other errors.
"""
import argparse, json, os, re, shlex, shutil, subprocess, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import agents
import os as _os, sys as _sys
_sys.path.insert(0, _os.path.join(_os.path.dirname(_os.path.dirname(_os.path.abspath(__file__))), "hosts", "codex"))
import session_log as codex_log
import launcher
from common import free_port, port_free, running_editors, tex_env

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


def protected(path):
    """True on macOS for folders the system keeps apps out of until the user allows them (Documents, Desktop, ...)."""
    if sys.platform != "darwin":
        return False
    home = os.path.realpath(os.path.expanduser("~"))
    roots = [os.path.join(home, d) for d in ("Documents", "Desktop", "Downloads", "Library/Mobile Documents")] + ["/Volumes"]
    return any(path == r or path.startswith(r + os.sep) for r in roots)


def ours(cfg, paper, main):
    a = cfg.get("runtimeArgs") or []
    return len(a) >= 3 and os.path.basename(a[0]) == "serve.py" and os.path.realpath(a[1]) == paper and a[2] == main


def editor_for(main):
    return next((e for e in running_editors() if os.path.join(e["paper"], e["main"]) == main), None)


def missing_tools():
    path = tex_env()["PATH"]
    return [t for t in TOOLS if not shutil.which(t, path=path)]


def follow_codex_log(port, log):
    """Have the editor on port follow a Codex chat's session log, so every patch in it becomes a suggestion."""
    if log:
        post(port, "/follow?log=" + urllib.parse.quote(log))


def open_paper(args):
    main = resolve_main(args.main, os.path.realpath(args.project or os.getcwd()))
    missing = missing_tools()
    if missing:
        fail("Missing TeX tools", missing=missing, install=install_hint())
    session = args.session_id
    if not session and args.agent == "codex":
        session = os.environ.get("CODEX_THREAD_ID")
    try:
        port, log, running = launcher.open_editor(main, args.review_all)
        agents.bind(args.agent, session, main)
        if args.agent == "codex":
            follow_codex_log(port, codex_log.find(session))
    except PermissionError as exc:
        fail("The editor needs local loopback and cache access", sandboxed=True, detail=str(exc))
    except RuntimeError as exc:
        fail(str(exc))
    paper = os.path.dirname(main)
    exclude_locally(paper, [os.path.join(paper, ".editor-state.json")])
    print(json.dumps({"url": f"http://localhost:{port}", "port": port, "running": running, "log": log,
                      "paper": paper, "main": os.path.basename(main), "attached_to_chat": bool(session)}))


def setup(args):
    project = os.path.realpath(args.project or os.getcwd())
    main_abs = resolve_main(args.main, project)
    paper, main = os.path.dirname(main_abs), os.path.basename(main_abs)
    missing = missing_tools()

    # already running for this paper (from an earlier session)?
    live = editor_for(main_abs)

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
    if not missing:
        agents.bind("claude", args.session_id, main_abs)
    print(json.dumps({
        "name": name, "port": port, "url": f"http://localhost:{port}", "running": bool(live),
        "paper": os.path.relpath(paper, project) or ".", "main": main,
        "missing": missing, "install": install_hint() if missing else None,
        # an app-started server can't read these folders (macOS privacy protection): start it from the shell
        "start_from_shell": protected(paper),
        "launch_json": os.path.relpath(path, project), "excluded_from_git": excluded,
        "command": shlex.join([sys.executable or "python3", SERVE, paper, main, str(port)]),
    }, indent=1))


def serve(args):
    project = os.path.realpath(args.project or os.getcwd())
    main_abs = resolve_main(args.main, project)
    port = args.port or free_port()
    env = {k: v for k, v in os.environ.items() if k != "PORT"}
    extra = ["--review-all"] if args.review_all else []
    os.execve(sys.executable, [sys.executable, SERVE, os.path.dirname(main_abs), os.path.basename(main_abs), str(port), *extra], env)


def post(port, path):
    try:
        urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=b"", method="POST"), timeout=1).close()
        return True
    except Exception:
        return False


def mark(args):
    """Tell each open editor whose paper holds one of these files that the agent wrote its current version."""
    paths = list(args.files)
    if args.hook:
        payload = agents.read_event(sys.stdin)
        paths += agents.edited_files(args.agent, payload)
        base = payload.get("cwd") or os.getcwd()
    else:
        base = os.getcwd()
    editors = running_editors() if paths else []
    for f in dict.fromkeys(paths):
        p = os.path.realpath(os.path.join(base, f))
        if not os.path.isfile(p):
            continue
        for e in editors:
            if p.startswith(e["paper"] + os.sep):
                post(e["port"], "/mark?f=" + urllib.parse.quote(os.path.relpath(p, e["paper"])))


def editors_for(cwd):
    """Running editors for the project at cwd: the paper folder is cwd, inside it, or contains it."""
    cwd = os.path.realpath(cwd)
    return [s for s in running_editors() if (p := s.get("paper", "")) == cwd or p.startswith(cwd + os.sep) or cwd.startswith(p + os.sep)]


def fetch(port, consume=False, consumer=None):
    query = {"consume": "1"} if consume else {}
    if consumer:
        query["consumer"] = consumer
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/selection?" + urllib.parse.urlencode(query), timeout=1) as r:
            return json.load(r)
    except Exception:
        return None


def clip(t, n=300):
    t = " ".join((t or "").split())
    return t if len(t) <= n else t[:n] + " …"


def reviewed(items, fp):
    """Lines about the edits the user accepted or rejected since the agent's last prompt."""
    out = []
    rej = [r for r in items if r.get("action") == "reject"]
    acc = [r for r in items if r.get("action") == "accept"]
    at = lambda r: f"{fp(r.get('file'))}:{r.get('line')}"
    if rej:
        out.append(f"Since your last message the user rejected {len(rej)} of your edits; the original text is back:")
        budget = 6000  # whole paragraphs while they fit, so a rejected rewrite arrives in full; then short excerpts
        for r in rej[:8]:
            n = 1500 if budget > 0 else 300
            old, now = clip(r.get("old"), n), clip(r.get("now"), n)
            budget -= len(old) + len(now)
            what = f'you added "{now}"' if not old else f'you deleted "{old}"' if not now else f'you changed "{old}" to "{now}"'
            out.append(f"- {at(r)}: {what}")
        if len(rej) > 8:
            out.append(f"- and {len(rej) - 8} more")
    if acc:
        out.append(f"The user accepted {len(acc)} of your edits: " + ", ".join(at(r) for r in acc[:8]) + (" …" if len(acc) > 8 else "") + ".")
    return out


def context(cwd, consume=False, editors=None, edit_tool="Edit or Write", consumer=None):
    """Text for the agent: what is open (the paper editor, a reader), how edits are reviewed, what the user decided, the build, the selection."""
    blocks = []
    if editors is None:
        editors = editors_for(cwd)
    for e in editors:
        s = fetch(e["port"], consume, consumer) or {}
        editing, rd = s.get("pageOpen") and not s.get("paused"), s.get("reading")   # rd: an open reader, sharing
        if not editing and not rd:
            continue
        rp = os.path.relpath(e["paper"], os.path.realpath(cwd))
        if rp.startswith("..") and not os.path.realpath(cwd).startswith(e["paper"] + os.sep):
            rp = e["paper"]   # a paper outside the agent's folder (Codex can open one): absolute paths read better
        fp = lambda f: os.path.normpath(os.path.join(rp, f)) if f else f
        span = lambda f, a, b: f"{fp(f)}:{a}" + (f"-{b}" if b and b != a else "")
        reading = rd and (rd.get("front") or not editing)   # the reader is the tab the user used last
        lines = []
        if editing:
            if edit_tool:
                guidance = (f"Edit the .tex files with your {edit_tool} tool, one sentence per line. "
                            "The editor shows those edits as suggestions to accept or reject.")
            else:
                guidance = (f"After editing a source file, run python3 {shlex.quote(os.path.abspath(__file__))} "
                            "mark FILE with its absolute path so the user can review the change.")
            lines.append(f"The user has the paper editor open on {fp(e['main'])}. " + guidance)
            lines += reviewed(s.get("reviews") or [], fp)
            pend = [p for p in s.get("pending") or [] if p.get("lines")]
            if pend:
                locs = [f"{fp(p['file'])}:{p['lines'][0]}" + (f"-{p['lines'][1]}" if p["lines"][1] > p["lines"][0] else "") for p in pend[:8]]
                lines.append(f"{len(pend)} of your edits still {'waits' if len(pend) == 1 else 'wait'} for the user's review: " + ", ".join(locs) + (" …" if len(pend) > 8 else "") + ".")
            b = s.get("build") or {}
            if b and not b.get("running") and not b.get("ok"):
                errs = b.get("errors") or []
                lines.append("The last build failed: " + "; ".join((f"{fp(x['file'])}:{x['line']}: " if x.get("file") else "") + clip(x.get("msg"), 200) for x in errs[:3])
                             + f" (full log: {fp(os.path.splitext(e['main'])[0] + '.log')}).")
        if rd:
            main_arg = shlex.quote(os.path.join(e["paper"], e["main"]))
            doc_id = shlex.quote(os.path.splitext(os.path.basename(rd["path"]))[0])
            doc = (f"\"{rd['name']}\" (the PDF: {fp(rd['path'])}" + (f"; its text, page by page, as the reader reads it: {fp(rd['text'])}" if rd.get("text") else "")
                   + f"). {rd.get('notes') or 'No'} note{'' if rd.get('notes') == 1 else 's'} so far. To mark a passage in it for the user, with a note on why it "
                   f"matters, run: python3 {shlex.quote(os.path.abspath(__file__))} note --main {main_arg} --doc {doc_id} --page N --quote \"5 to 15 words exactly as printed\" --note \"...\" "
                   f"(the reader highlights the quoted words; the command says whether it found them).")
            lines.append(f"The user is reading a PDF with you, in a reader tab of its own (not the paper), on page {rd.get('page')}: {doc}" if reading
                         else f"The user also has a PDF open for reading in another tab: {doc}")
        parts = []
        if reading:
            sel = rd.get("selection") or {}
            if sel.get("text"):
                parts.append(f"Selected in \"{rd['name']}\" (page {sel.get('page')}):\n\"{sel['text'][:2000]}\"")
            elif sel.get("box"):
                parts.append(f"Boxed area in \"{rd['name']}\" (page {sel.get('page')}, box {sel['box']} in PDF points from the top left).")
        elif editing:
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
        lines[0] = "[texvibe] " + lines[0]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def editor_here(cwd, main=None):
    if main:
        editor = editor_for(os.path.realpath(os.path.join(cwd or os.getcwd(), main)))
        if not editor:
            sys.exit(f"texvibe: no open editor for {main}")
        return editor
    es = editors_for(cwd or os.getcwd())
    if not es:
        sys.exit("texvibe: no open editor for this folder")
    if len(es) > 1:
        sys.exit("texvibe: several editors match this folder; pass --main PATH")
    return es[0]


def call(port, path, data=None, raw=None, ctype="application/json"):
    body = raw if raw is not None else json.dumps(data or {}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=body, method="POST", headers={"Content-Type": ctype})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def read(args):
    """Copy a PDF (a downloaded paper, say) in, to read it with the user in a reader tab of its own."""
    e = editor_here(args.cwd, args.main)
    compiled = os.path.splitext(os.path.join(e["paper"], e["main"]))[0] + ".pdf"
    building_this_pdf = os.path.realpath(args.pdf) == compiled
    deadline = time.monotonic() + 30
    try:
        while True:
            try:
                with open(args.pdf, "rb") as src:
                    data = src.read()
            except FileNotFoundError:
                if not building_this_pdf:
                    raise
                data = b""
            if not building_this_pdf or (data.startswith(b"%PDF-") and data.rstrip().endswith(b"%%EOF")):
                break
            if time.monotonic() >= deadline:
                sys.exit("texvibe: no complete compiled PDF yet; check the editor's build log")
            time.sleep(0.2)
    except OSError as x:
        sys.exit(f"texvibe: cannot read {args.pdf}: {x.strerror}")
    r = call(e["port"], "/read/upload?name=" + urllib.parse.quote(os.path.basename(args.pdf)), raw=data, ctype="application/pdf")
    if r.get("error"):
        sys.exit("texvibe: " + r["error"])
    txt = os.path.join(e["paper"], os.path.splitext(r["path"])[0] + ".txt")
    print(json.dumps({"id": r["id"], "name": r["name"], "url": f"http://localhost:{e['port']}{r['url']}", "pdf": os.path.join(e["paper"], r["path"]),
                      "text": txt, "textReady": os.path.exists(txt),
                      "next": "open url (in the Browser pane, or give it to the user); the reader saves the PDF's text, page by page, "
                              "to `text` once it shows the PDF"}, indent=1))


def note(args):
    """Mark a passage of the PDF the user is reading, with a note; says where the editor found the quoted words."""
    e = editor_here(args.cwd, args.main)
    r = call(e["port"], "/read/note", {"id": args.doc, "page": args.page, "quote": args.quote, "note": args.note})
    if r.get("error"):
        sys.exit("texvibe: " + r["error"])
    n, found = r["n"], None
    for _ in range(20):   # its reader places it on its next poll, if one is open
        time.sleep(0.25)
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{e['port']}/read?id={r['id']}", timeout=2) as x:
                found = next((t.get("found") for t in json.load(x)["notes"] if t["n"] == n), None)
        except Exception:
            found = None
        if found is not None:
            break
    if found:
        print(f"note {n}: highlighted on page {found}")
    elif found == 0:
        print(f"note {n}: saved, but its words were not found in the PDF's text; quote words exactly as printed"
              + (f" (it is pinned to page {args.page} for now)" if args.page else ""))
    else:
        print(f"note {n}: saved (no reader has this PDF open, so it was not placed yet)")


def selection(args):
    cwd = args.cwd or os.getcwd()
    editors = [editor_here(cwd, args.main)] if args.main else None
    ctx = context(cwd, editors=editors, edit_tool=None)
    print(ctx or "texvibe: no open editor sharing context")


def hook(args):
    payload = agents.read_event(sys.stdin)
    if not payload:
        return
    session = payload.get("session_id")
    main = agents.bound_paper(args.agent, session)
    editors = None
    if main:
        editor = editor_for(main)
        if not editor:
            return
        editors = [editor]
    if args.agent == "codex":   # shell-run `apply_patch` fires no edit hook; the editor reads the chat's log instead
        for e in editors if editors is not None else editors_for(payload.get("cwd") or os.getcwd()):
            follow_codex_log(e["port"], payload.get("transcript_path"))
    tool = "apply_patch" if args.agent == "codex" else "Edit or Write"
    consumer = f"{args.agent}/{session}" if session else None
    ctx = context(payload.get("cwd") or os.getcwd(), consume=True, editors=editors, edit_tool=tool, consumer=consumer)
    if not ctx:
        return
    if args.agent in ("claude", "codex"):
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": ctx}}, ensure_ascii=False))
    else:   # plain stdout, which other agents' prompt hooks add as context
        print(ctx)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="texvibe", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("setup", "serve", "open"):
        p = sub.add_parser(name)
        p.add_argument("main", nargs="?")
        p.add_argument("--project")
        if name in ("setup", "open"):
            p.add_argument("--session-id")
        if name == "open":
            p.add_argument("--agent", choices=["claude", "codex", "opencode"], required=True)
        if name == "serve":
            p.add_argument("--port", type=int)
        if name in ("open", "serve"):
            p.add_argument("--review-all", action="store_true")
    p = sub.add_parser("mark")
    p.add_argument("files", nargs="*")
    p.add_argument("--hook", action="store_true")
    p.add_argument("--agent", choices=["claude", "codex"], default="claude")
    p = sub.add_parser("selection")
    p.add_argument("--cwd")
    p.add_argument("--main")
    sub.add_parser("hook").add_argument("--agent", choices=["claude", "codex", "text"], default="text")
    p = sub.add_parser("read")
    p.add_argument("pdf")
    p.add_argument("--main")
    p.add_argument("--cwd")
    p = sub.add_parser("note")
    p.add_argument("--main")
    p.add_argument("--quote", default="")
    p.add_argument("--note", default="")
    p.add_argument("--page", type=int)
    p.add_argument("--doc")
    p.add_argument("--cwd")
    args = ap.parse_args(argv)
    {"open": open_paper, "setup": setup, "serve": serve, "mark": mark, "selection": selection, "hook": hook, "read": read, "note": note}[args.cmd](args)


if __name__ == "__main__":
    main()
