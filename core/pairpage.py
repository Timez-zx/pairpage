#!/usr/bin/env python3
"""pairpage command line. Agent-neutral: any agent (or person) that can run a command can use it.

  pairpage.py open --agent AGENT [MAIN.tex]      start or reuse the editor in the background and attach it to this chat;
                                                prints JSON with its url. MAIN can be a Markdown file (FILE.md): it
                                                opens with a rendered preview, and needs no TeX
  pairpage.py stop [MAIN.tex] [--all]            stop this paper's editor, or every editor; `open` starts it again
                                                (an editor nobody has used for 30 minutes stops on its own)
  pairpage.py serve [MAIN.tex] [--project DIR] [--review-all]
                                                run the editor in this terminal instead; --review-all turns every
                                                change on disk into a suggestion, for agents that can't run `mark`
  pairpage.py mark FILE...                       tell open editors that the agent just wrote FILE, so its change
                                                shows as a suggestion (other changes on disk load directly)
  pairpage.py mark --hook --agent AGENT          the same, as an edit hook (the agent's event on stdin)
  pairpage.py selection [--cwd DIR] [--main MAIN.tex]  read the current editor or PDF reader selection
  pairpage.py hook --agent AGENT                 prompt hook: the same, as context for the agent (event on stdin)
  pairpage.py read PDF_OR_URL [--agent AGENT]    copy a PDF (a file or a link) in to read with the user; prints its reader's URL.
                                                It joins the paper open here; with none, the reading library, attached to this chat
  pairpage.py note --page N --quote "words" --note "why"
                                                mark a passage of that PDF with a note: the editor highlights the quoted words

AGENT is an adapter in hosts/ (see core/hostapi.py), or "text" for plain output; adapters may add commands.
Exit code 3: several main files, pass one; 2: other errors.
"""
import argparse, json, os, re, sys, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import chats
import hostapi
import launcher
from common import RENAMED_REG_DIR, free_port, running_editors, stop_editor
from context import context
from paper import (SERVE, editor_for, editor_with, editors_for, exclude_locally, fail, find_mains, install_hint, library_main,
                   missing_tools, post, resolve_main)


def open_paper(args):
    host = hostapi.load(args.agent)
    main = resolve_main(args.main, os.path.realpath(args.project or os.getcwd()))
    missing = missing_tools(main)
    if missing:
        fail("Missing TeX tools", missing=missing, install=install_hint())
    session = host.session(args)
    try:
        port, log, state = launcher.open_editor(main, args.review_all)
        chats.bind(host.name, session, main)
        host.opened(port, session)
    except PermissionError as exc:
        fail("The editor needs local loopback and cache access", sandboxed=True, detail=str(exc))
    except RuntimeError as exc:
        fail(str(exc))
    paper = os.path.dirname(main)
    exclude_locally(paper, [os.path.join(paper, ".editor-state.json")])
    print(json.dumps({"url": f"http://localhost:{port}", "port": port, "running": state == "running", "updated": state == "updated", "log": log,
                      "paper": paper, "main": os.path.basename(main), "attached_to_chat": bool(session)}))


def stop(args):
    """Stop the editor for this paper, or every editor (--all), those from before the rename included."""
    editors = running_editors() + running_editors(RENAMED_REG_DIR)
    if not args.all:
        project = os.path.realpath(args.project or os.getcwd())
        here = [] if args.main or find_mains(project) else editors_for(project)   # no paper to find: a Markdown file's editor, if one is open here
        main = resolve_main(args.main, project) if args.main or find_mains(project) else library_main()   # nothing open here: the library
        editors = here or [e for e in editors if os.path.join(e["paper"], e["main"]) == main]
    print(json.dumps({"stopped": [{"port": e["port"], "paper": e["paper"], "main": e["main"]}
                                  for e in editors if stop_editor(e)]}))


def serve(args):
    project = os.path.realpath(args.project or os.getcwd())
    main_abs = resolve_main(args.main, project)
    port = args.port or free_port()
    env = {k: v for k, v in os.environ.items() if k != "PORT"}
    extra = ["--review-all"] if args.review_all else []
    os.execve(sys.executable, [sys.executable, SERVE, os.path.dirname(main_abs), os.path.basename(main_abs), str(port), *extra], env)


def mark(args):
    """Tell each open editor whose paper holds one of these files that the agent wrote its current version."""
    paths = list(args.files)
    if args.hook:
        if not args.agent:
            sys.exit("pairpage: mark --hook needs --agent, to read that agent's edit event")
        payload = chats.read_event(sys.stdin)
        paths += hostapi.load(args.agent).edited_files(payload)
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


def editor_here(cwd, main=None):
    if main:
        editor = editor_for(os.path.realpath(os.path.join(cwd or os.getcwd(), main)))
        if not editor:
            sys.exit(f"pairpage: no open editor for {main}")
        return editor
    es = editors_for(cwd or os.getcwd())
    if not es:
        sys.exit("pairpage: no open editor for this folder")
    if len(es) > 1:
        sys.exit("pairpage: several editors match this folder; pass --main PATH")
    return es[0]


def call(port, path, data=None, raw=None, ctype="application/json"):
    body = raw if raw is not None else json.dumps(data or {}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=body, method="POST", headers={"Content-Type": ctype})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def reading_editor(args, start=False):
    """Where a PDF is read: the paper given with --main, the paper (or library) this chat has open, the one paper open
    in this folder, or else the reading library, which `start` starts and attaches to this chat."""
    cwd = args.cwd or os.getcwd()
    if args.main:
        return editor_here(cwd, args.main)
    host = hostapi.load(args.agent) if getattr(args, "agent", None) else None
    session = host.session(args) if host else None
    bound = chats.bound_paper(host.name, session) if host else None
    if bound and (e := editor_for(bound)):
        return e
    es = editors_for(cwd)
    if len(es) > 1:
        sys.exit("pairpage: several editors match this folder; pass --main PATH")
    if es:
        return es[0]
    lib = library_main()
    if start:
        try:
            port, _, _ = launcher.open_editor(lib)
        except RuntimeError as exc:
            sys.exit(f"pairpage: {exc}")
        if host:
            chats.bind(host.name, session, lib)
            host.opened(port, session)
    return editor_for(lib) or sys.exit("pairpage: no open editor for this folder, and no PDF is being read")


def download(url):
    """A PDF from a link, with a file name for it. An arXiv abstract page means its PDF."""
    url = re.sub(r"^(https?://(?:www\.)?arxiv\.org)/abs/", r"\1/pdf/", url)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "pairpage"}), timeout=60) as r:
            data, name = r.read(READ_MAX + 1), r.headers.get_filename() or os.path.basename(urllib.parse.urlparse(r.geturl()).path)
    except (OSError, ValueError) as x:
        sys.exit(f"pairpage: cannot download {url}: {getattr(x, 'reason', None) or x}")
    if not data.startswith(b"%PDF"):
        sys.exit(f"pairpage: {url} is not a PDF (a web page? give the PDF's own link)")
    name = name or "paper"
    return data, name if name.lower().endswith(".pdf") else name + ".pdf"


READ_MAX = 200 << 20   # as the server takes


def read(args):
    """Copy a PDF (a downloaded paper, a link) in, to read it with the user in a reader tab of its own."""
    e = reading_editor(args, start=True)
    if re.match(r"https?://", args.pdf):
        data, name = download(args.pdf)
    else:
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
                    sys.exit("pairpage: no complete compiled PDF yet; check the editor's build log")
                time.sleep(0.2)
        except OSError as x:
            sys.exit(f"pairpage: cannot read {args.pdf}: {x.strerror}")
        name = os.path.basename(args.pdf)
    r = call(e["port"], "/read/upload?name=" + urllib.parse.quote(name), raw=data, ctype="application/pdf")
    if r.get("error"):
        sys.exit("pairpage: " + r["error"])
    txt = os.path.join(e["paper"], os.path.splitext(r["path"])[0] + ".txt")
    print(json.dumps({"id": r["id"], "name": r["name"], "url": f"http://localhost:{e['port']}{r['url']}", "pdf": os.path.join(e["paper"], r["path"]),
                      "text": txt, "textReady": os.path.exists(txt),
                      "next": "open url (in the Browser pane, or give it to the user); the reader saves the PDF's text, page by page, "
                              "to `text` once it shows the PDF"}, indent=1))


def note(args):
    """Mark a passage of the PDF the user is reading, with a note; says where the editor found the quoted words."""
    e = (not args.main and args.doc and editor_with(args.doc)) or reading_editor(args)
    r = call(e["port"], "/read/note", {"id": args.doc, "page": args.page, "quote": args.quote, "note": args.note})
    if r.get("error"):
        sys.exit("pairpage: " + r["error"])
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
    editors = [editor_here(cwd, args.main)] if args.main else editors_for(cwd) or [e for e in [editor_for(library_main())] if e]
    ctx = context(cwd, editors=editors)
    print(ctx or "pairpage: no open editor sharing context")


def hook(args):
    host = hostapi.load(args.agent)
    payload = chats.read_event(sys.stdin)
    if not payload:
        return
    cwd = payload.get("cwd") or os.getcwd()
    session = payload.get("session_id")
    main = chats.bound_paper(host.name, session)
    editors = None
    if main:
        editor = editor_for(main)
        if not editor:
            return
        editors = [editor]
    host.prompted(payload, editors if editors is not None else editors_for(cwd))
    consumer = f"{host.name}/{session}" if session else None
    ctx = context(cwd, consume=True, editors=editors, edit_tool=host.edit_tool, consumer=consumer)
    if ctx:
        host.print_context(ctx)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="pairpage", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    agents = hostapi.names()
    for name in ("serve", "open"):
        p = sub.add_parser(name)
        p.add_argument("main", nargs="?")
        p.add_argument("--project")
        p.add_argument("--review-all", action="store_true")
        if name == "open":
            p.add_argument("--agent", choices=agents, required=True)
            p.add_argument("--session-id")
        else:
            p.add_argument("--port", type=int)
    p = sub.add_parser("stop")
    p.add_argument("main", nargs="?")
    p.add_argument("--project")
    p.add_argument("--all", action="store_true")
    p = sub.add_parser("mark")
    p.add_argument("files", nargs="*")
    p.add_argument("--hook", action="store_true")
    p.add_argument("--agent", choices=agents)
    p = sub.add_parser("selection")
    p.add_argument("--cwd")
    p.add_argument("--main")
    sub.add_parser("hook").add_argument("--agent", choices=agents + [hostapi.Host.name], default=hostapi.Host.name)
    p = sub.add_parser("read")
    p.add_argument("pdf")
    p.add_argument("--main")
    p.add_argument("--cwd")
    p.add_argument("--agent", choices=agents)
    p.add_argument("--session-id")
    p = sub.add_parser("note")
    p.add_argument("--main")
    p.add_argument("--quote", default="")
    p.add_argument("--note", default="")
    p.add_argument("--page", type=int)
    p.add_argument("--doc")
    p.add_argument("--cwd")
    run = {"open": open_paper, "stop": stop, "serve": serve, "mark": mark, "selection": selection, "hook": hook, "read": read, "note": note}
    for agent in agents:
        for name, (add_arguments, command) in hostapi.load(agent).commands().items():
            add_arguments(sub.add_parser(name))
            run[name] = command
    args = ap.parse_args(argv)
    run[args.cmd](args)


if __name__ == "__main__":
    main()
