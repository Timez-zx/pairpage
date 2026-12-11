"""pairpage: a local page where you and an AI agent work on the same file. It is a live LaTeX editor with its
PDF preview, a Markdown editor with its rendered preview, and a reader for other PDFs.

A watcher runs latexmk whenever a file the build reads changes on disk (saved from the page, from an
editor, or by the agent); latexmk's exit code says whether the build failed. It checks the files the last
build read (latexmk's .fls) and the sources every 0.4 s, and lists the whole folder every 2 s for new files.
The page waits on /status for the next change, then reloads the PDF and picks up outside edits.
With no request for 30 minutes (no page open, no agent asking) the editor exits; `open` starts it again.
Time the computer is asleep does not count.

Only changes the agent marked as its own (POST /mark, from the agent's edit hook, or a write in a followed
session log of the agent, POST /follow) become suggestions; any other change on disk, such as a git pull, loads directly. --review-all makes every change a suggestion,
for agents that cannot mark their edits.

With a Markdown file (.md) for main.tex nothing is built: the page renders the preview itself, as you type, and
the watcher only says when a Markdown file of the folder changed on disk.

With "-" for main.tex it is the reading library: no paper, only readers, for PDFs read on their own.

usage: python3 serve.py <paper_dir> <main.tex> [port] [--review-all]   # port: $PORT, else the first free one from 5190
"""
import atexit, collections, hashlib, http.server, json, os, re, shutil, signal, subprocess, sys, tempfile, threading, time, urllib.parse
from common import LIBRARY_MAIN, REG_DIR, SKIP_DIRS, code_id, free_port, kind, tex_env, write_json
import hostapi

REVIEW_ALL = "--review-all" in sys.argv
ARGS = [a for a in sys.argv[1:] if a != "--review-all"]
PAPER = os.path.realpath(ARGS[0])
MAIN = ARGS[1]
LIBRARY = MAIN == LIBRARY_MAIN   # no paper: readers only (pairpage.py read with no paper open)
MARKDOWN = not LIBRARY and kind(MAIN) == "md"   # a Markdown file: the page renders its preview, nothing is built
# $PORT wins: an app that starts the server from a launch configuration sets it when it moves the server to another port
PORT = int(os.environ.get("PORT") or (ARGS[2] if len(ARGS) > 2 else 0)) or free_port()
STEM = os.path.splitext(MAIN)[0]
PDF = os.path.join(PAPER, STEM + ".pdf")
LOG = os.path.join(PAPER, STEM + ".log")
FLS = os.path.join(PAPER, STEM + ".fls")   # latexmk's recorder file: what the build read
STATE = os.path.join(PAPER, ".editor-state.json")  # dot files: the build watcher ignores them
HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
CODE = code_id()  # the code this editor runs; `open` replaces an editor whose code has changed since
CTYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8"}
EDITABLE = {".md", ".markdown", os.path.splitext(MAIN)[1]} if MARKDOWN else {".tex", ".bib", ".sty", ".cls"}
IMAGES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml",
          ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon"}   # what a Markdown preview may show
MD_MAX, MD_DIRS, MD_DEPTH = 300, 1500, 4   # Markdown files listed at most; folders looked into at most; how deep
BUILD_JUNK = (".aux", ".log", ".fls", ".fdb_latexmk", ".out", ".toc", ".bbl", ".blg", ".synctex.gz",
              ".lof", ".lot", ".nav", ".snm", ".bcf", ".run.xml")

env = tex_env()
build = {"running": False, "ok": True, "errors": [], "finished": 0}
seen = {"page": 0.0, "state": 0.0}  # last /status poll (the page polls every 0.7 s, so this says whether it is open); last /state
lock = threading.Lock()
marks = {}  # source path -> hashes of the versions the agent wrote (from its edit hook)
MARK_WAIT = 3.0  # seconds a fresh, unmarked change waits for the agent's mark before it counts as someone else's
reviews = {"list": [], "next": 1, "sent": {}}  # each chat receives its own review updates


TICK, WALK_EVERY, WAIT = 0.4, 2.0, 5.0   # seconds: check watched files; list the whole folder; hold a /status request
disk = {"sources": {}, "pdf": 0}           # what the page shows of the disk: source mtimes, PDF mtime (the watcher keeps it)
changed = threading.Condition()            # notified when status() would answer differently; rev counts those changes
rev = {"n": int(time.time() * 1000)}       # starts anywhere: a page that saw another editor's rev gets an answer at once
IDLE_EXIT = float(os.environ.get("PAIRPAGE_IDLE_EXIT") or 1800)   # seconds without a request before the editor exits
PAUSED = 5.0                               # a longer gap between two checks: this process did not run (the computer slept)
used = {"at": time.time()}                 # the last request: an open page asks at least every WAIT seconds


def markdown_files():
    """The folder's Markdown files, the nearest first: at most MD_MAX of them, from at most MD_DIRS folders no deeper
    than MD_DEPTH. A Markdown file can sit in a large folder (a whole repository, a notes folder), which is not walked whole."""
    out, level, looked = [os.path.join(PAPER, MAIN)], [PAPER], 0
    for _ in range(MD_DEPTH + 1):
        below = []
        for d in level:
            if looked >= MD_DIRS or len(out) > MD_MAX:
                break
            looked += 1
            try:
                entries = sorted(os.scandir(d), key=lambda e: e.name)
            except OSError:
                continue
            for e in entries:
                try:
                    if e.name.startswith("."):
                        continue
                    if e.is_dir(follow_symlinks=False):
                        if e.name not in SKIP_DIRS:
                            below.append(e.path)
                    elif os.path.splitext(e.name)[1] in EDITABLE and e.path != out[0]:
                        out.append(e.path)
                except OSError:
                    pass
        level = below
    return set(out[:MD_MAX])


def listing():
    """Every file in PAPER a build could read: everything except dot files and build output.
    With a Markdown main: the folder's Markdown files (nothing is built, so nothing else matters)."""
    if MARKDOWN:
        return markdown_files()
    out = set()
    for d, dirs, files in os.walk(PAPER):
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for f in files:
            p = os.path.join(d, f)
            if not (f.startswith(".") or f.endswith(BUILD_JUNK) or p == PDF):
                out.add(p)
    return out


def build_reads():
    """The files in PAPER the last build read (INPUT lines of the .fls), or None before the first build."""
    try:
        with open(FLS, encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
    except OSError:
        return None
    pwd, out = PAPER, set()
    for line in lines:
        if line.startswith("PWD "):
            pwd = line[4:]
        elif line.startswith("INPUT "):
            p = os.path.realpath(os.path.join(pwd, line[6:]))
            if p.startswith(PAPER + os.sep):
                out.add(p)
    return out or None


def look(files, reads):
    """Check the files that matter (the last build's inputs and the sources; all of them before a first build),
    update what the page shows, and return the state a change of which means a rebuild: (files, their mtimes)."""
    times = {}
    for p in files:
        if reads is None or p in reads or os.path.splitext(p)[1] in EDITABLE:
            try:
                times[p] = os.path.getmtime(p)
            except OSError:
                pass
    disk["sources"] = {os.path.relpath(p, PAPER): t for p, t in times.items() if os.path.splitext(p)[1] in EDITABLE}
    disk["pdf"] = os.path.getmtime(PDF) if os.path.exists(PDF) and not MARKDOWN else 0   # Markdown: the page has no PDF to load
    return frozenset(files), times


def log_errors():
    if not os.path.exists(LOG):
        return []
    txt = open(LOG, encoding="latin-1").read()
    errs = [{"file": rel_from_log(m[1]), "line": int(m[2]), "msg": m[3]}
            for m in re.finditer(r"^((?:\./)?[^\s:]+\.(?:tex|sty|cls|bib)):(\d+): (.*)$", txt, re.M)][:5]
    return errs or [{"file": None, "line": None, "msg": m} for m in re.findall(r"^! .*$", txt, re.M)[:5]] \
        or [{"file": None, "line": None, "msg": "build failed: see " + STEM + ".log"}]


def run_build():
    r = subprocess.run(["latexmk", "-pdf", "-synctex=1", "-interaction=nonstopmode", "-file-line-error", MAIN],
                       cwd=PAPER, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    build.update(running=False, ok=r.returncode == 0, finished=time.time(),
                 errors=[] if r.returncode == 0 else log_errors())


def watch():
    """One loop for the disk: rebuild when a file the build reads changes (or files come or go), and tell
    waiting pages when what they show changes. The build runs on its own thread, so pages hear of edits meanwhile."""
    # walked is not 0.0: where the monotonic clock starts at 0 with the process (Python 3.9 on macOS), the folder
    # would stay unlisted for the first WALK_EVERY seconds, and the page would be told there are no sources
    files, walked, reads, base, started, shown, worker = set(), float("-inf"), build_reads(), None, None, None, None
    checked = time.time()
    while True:
        if not LIBRARY:   # the library has no paper to watch or build
            if time.monotonic() - walked >= WALK_EVERY:
                files, walked = listing(), time.monotonic()
            now = look(files, reads)
            if worker and not worker.is_alive():   # a build finished: what it touched is not a change,
                worker, reads = None, build_reads()  # but a source edited while it ran is
                files, walked = listing(), time.monotonic()
                now = look(files, reads)
                edited = any(now[1].get(p) != t for p, t in started[1].items() if os.path.splitext(p)[1] in EDITABLE)
                base = None if edited else now
            if not worker and now != base and not MARKDOWN:   # Markdown: nothing to build, the page renders it
                base = started = now
                build["running"] = True
                worker = threading.Thread(target=run_build, daemon=True)
                worker.start()
        t = time.time()
        if t - checked > PAUSED:   # the computer slept: nobody could use the editor then, so that time is not idle,
            used["at"] = t         # and an open page has had no chance to ask again yet
        checked = t
        if not worker and t - used["at"] > IDLE_EXIT:   # nobody has used it for a while: exit as on SIGTERM,
            os.kill(os.getpid(), signal.SIGTERM)        # so it hands over its state and unregisters
            return
        snap = json.dumps(status(), sort_keys=True)
        if snap != shown:
            shown = snap
            with changed:
                rev["n"] += 1
                changed.notify_all()
        time.sleep(TICK)


def safe(rel):
    """Absolute path of an editable source file inside PAPER, or None."""
    p = os.path.realpath(os.path.join(PAPER, rel or ""))
    if not p.startswith(PAPER + os.sep) or os.path.splitext(p)[1] not in EDITABLE:
        return None
    return p


def mark_file(p):
    """The current version of source file p is the agent's."""
    try:
        data = open(p, "rb").read()
    except OSError:
        return
    with lock:
        marks.setdefault(os.path.relpath(p, PAPER), collections.deque(maxlen=20)).append(sha(data))


def agent_wrote(path):
    """An agent's session log says it wrote path (absolute): mark it if it is one of this paper's sources."""
    p = safe(os.path.relpath(os.path.realpath(path), PAPER))
    if p and os.path.isfile(p):
        mark_file(p)


followers = {}  # agent -> the follower of its chats' session logs (only agents whose adapter has one)


def follower(agent):
    with lock:
        if agent not in followers and agent in hostapi.names():
            followers[agent] = hostapi.load(agent).follower(agent_wrote)
        return followers.get(agent)


def sources():
    """mtime of each editable source, by path relative to PAPER, as the watcher saw them last."""
    return dict(disk["sources"])


def rel_from_log(path):
    return os.path.relpath(os.path.realpath(os.path.join(PAPER, path)), PAPER)


def bib_entry(bbl, line):
    """Map a line of the generated .bbl to the .bib entry it came from, as (file, line), or None."""
    try:
        lines = open(os.path.join(PAPER, bbl), encoding="utf-8", errors="replace").read().splitlines()
    except OSError:
        return None
    item = re.compile(r"\\(?:bibitem(?:\[[^\]]*\])?|entry)\{([^}]+)\}")
    before = [m[1] for t in lines[:line][::-1] if (m := item.search(t))]
    key = before[0] if before else next((m[1] for t in lines[line:] if (m := item.search(t))), None)
    if not key:
        return None
    entry = re.compile(r"^\s*@\w+\s*[{(]\s*" + re.escape(key) + r"\s*,", re.I)
    for rel in sorted(f for f in sources() if f.endswith(".bib")):
        for n, t in enumerate(open(os.path.join(PAPER, rel), encoding="utf-8", errors="replace"), 1):
            if entry.match(t):
                return rel, n
    return None


def sha(data):
    return hashlib.sha1(data).hexdigest()


def author(rel, data, mtime):
    """Who wrote this version of a source file: "agent" (it marked it), "other", or "wait" (too new to tell)."""
    if REVIEW_ALL or sha(data) in marks.get(rel, ()):
        return "agent"
    return "wait" if time.time() - mtime < MARK_WAIT else "other"


def read_state():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def aux_refs():
    """Citation numbers and label numbers as the last build printed them, from <main>.aux (and the .aux files it pulls in)."""
    cites, labels, seen = {}, {}, set()

    def read(rel):
        path = os.path.join(PAPER, rel)
        if path in seen or not os.path.isfile(path):
            return
        seen.add(path)
        for t in open(path, encoding="utf-8", errors="replace"):
            if m := re.match(r"\\bibcite\{([^}]*)\}\{([^}]*)\}", t):
                cites[m[1]] = m[2]
            elif m := re.match(r"\\newlabel\{([^}]*)\}\{\{([^}]*)\}\{([^}]*)\}(?:\{.*?\}\{([A-Za-z*]+))?", t):
                labels[m[1]] = {"num": m[2], "page": m[3], "type": m[4] or ""}
            elif m := re.match(r"\\@input\{([^}]*)\}", t):
                read(m[1])
    read(STEM + ".aux")
    return {"cites": cites, "labels": labels}


def status():
    return {"mtime": disk["pdf"], "sources": sources(), **build,
            "reading": {"open": reading["open"], "rev": reading["rev"]}}


def wait_status(since):
    """status() once it differs from what a page saw at rev `since`, or after WAIT seconds; with its rev."""
    with changed:
        if since is not None and since == rev["n"]:
            changed.wait(WAIT)
        return {**status(), "rev": rev["n"]}


def synctex(args, all_records=False):
    """First output record of `synctex edit/view`, or every record (a source line can make several boxes)."""
    r = subprocess.run(["synctex"] + args, cwd=PAPER, env=env, capture_output=True, text=True, timeout=10)
    recs, rec = [], {}
    for line in r.stdout.splitlines():
        k, _, v = line.partition(":")
        if k not in ("Input", "Line", "Column", "Page", "x", "y", "h", "v", "W", "H"):
            continue
        if k in rec:
            recs.append(rec)
            rec = {}
            if not all_records:
                break
        rec[k] = v
    if rec and (all_records or not recs):
        recs.append(rec)
    return recs if all_records else (recs[0] if recs else {})


# ---- history: the paper's git log, read only ----
GIT_ATTR = os.path.join(HERE, "tex.gitattributes")   # turns on git's TeX hunk headers: the \section a change is in
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
PATHSPEC = ["*" + e for e in sorted(EDITABLE)]
REV = re.compile(r"^(HEAD|[0-9a-f]{7,40})\^?$")
HEADING = re.compile(r"\\(section|subsection|subsubsection|paragraph)\*?\{")
LEVEL = {"section": 1, "subsection": 2, "subsubsection": 3, "paragraph": 4}
hist_cache = {}


def git(*args):
    try:
        r = subprocess.run(["git", "-C", PAPER, "-c", "core.quotepath=off", *args], capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else None


def heading(text):
    """(level, title) of the first \\section-like command in text, or None."""
    m = HEADING.search(text)
    if not m:
        return None
    depth, i = 1, m.end()
    for j in range(i, len(text)):
        depth += {"{": 1, "}": -1}.get(text[j], 0)
        if depth == 0:
            return LEVEL[m[1]], text[i:j]
    return LEVEL[m[1]], text[i:]


def resolve(rev):
    if rev == EMPTY_TREE:
        return rev
    out = git("rev-parse", "--verify", "-q", rev + "^{commit}" if not rev.endswith("^") else rev)
    return out.strip() if out else (EMPTY_TREE if rev.endswith("^") else None)


def last_pull():
    """The most recent `git pull` that moved HEAD, from the reflog: {before, after, time}."""
    rows = [l.split("\x1f") for l in (git("reflog", "-n300", "--date=unix", "--format=%H%x1f%gd%x1f%gs") or "").splitlines()]
    rows = [r for r in rows if len(r) == 3]
    for i, (after, gd, gs) in enumerate(rows):
        if not gs.startswith("pull"):
            continue
        j = i
        if re.search(r"\((finish|pick|continue)\)", gs):   # pull --rebase writes several entries: go back to its start
            while j + 1 < len(rows) and rows[j + 1][2].startswith("pull") and "(start)" not in rows[j][2]:
                j += 1
        if j + 1 >= len(rows) or rows[j + 1][0] == after:
            continue
        t = re.search(r"\{(\d+)\}", gd)
        return {"before": rows[j + 1][0], "after": after, "time": int(t[1]) if t else 0}
    return None


def history(n=80):
    """Recent commits that touched the paper's sources, newest first, with the sections each one changed."""
    head = git("rev-parse", "HEAD")
    if head is None:
        return {"repo": False}
    head = head.strip()
    if hist_cache.get("head") != head:
        out = git("-c", "core.attributesFile=" + GIT_ATTR, "log", f"-n{n}", "--no-merges", "-p", "-U0", "--relative",
                  "--no-color", "--no-ext-diff", "--no-textconv", "--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s", "--", *PATHSPEC) or ""
        commits = []
        for rec in out.split("\x1e")[1:]:
            top, _, body = rec.partition("\n")
            h, an, ae, at, s = (top.split("\x1f") + [""] * 5)[:5]
            c = {"hash": h, "author": an, "email": ae, "time": int(at or 0), "subject": s, "files": [], "add": 0, "del": 0, "heads": []}
            minus, in_hunk = None, False

            def head_of(text):
                hd = heading(text)
                if hd and list(hd) not in c["heads"] and len(c["heads"]) < 8:
                    c["heads"].append(list(hd))
            for line in body.split("\n"):
                if line.startswith("diff --git "):
                    in_hunk = False
                elif not in_hunk and line.startswith("--- "):
                    minus = line[6:] if line.startswith("--- a/") else None
                elif not in_hunk and line.startswith("+++ "):
                    p = line[6:] if line.startswith("+++ b/") else minus
                    if p and os.path.splitext(p)[1] in EDITABLE:
                        c["files"].append(p)
                elif line.startswith("@@"):
                    in_hunk = True
                    head_of(line.split("@@", 2)[-1])
                elif in_hunk and line[:1] in "+-" and line:
                    c["add" if line[0] == "+" else "del"] += 1
                    head_of(line[1:])
            if c["files"]:
                commits.append(c)
        authors = list(dict.fromkeys((git("log", "--reverse", "--format=%an") or "").splitlines()))
        hist_cache.update(head=head, commits=commits, authors=authors)
    pull = last_pull()
    if pull:
        came = set((git("rev-list", f"{pull['before']}..{pull['after']}") or "").split())
        pull["hashes"] = [c["hash"] for c in hist_cache["commits"] if c["hash"] in came]
    return {"repo": True, "head": head, "commits": hist_cache["commits"], "authors": hist_cache["authors"], "pull": pull}


def show(rev, path):
    if rev == EMPTY_TREE:
        return ""
    out = git("show", f"{rev}:./{path}")
    return (out or "").replace("\r\n", "\n").replace("\r", "\n")


def hist_diff(q):
    """The paper's sources before and after one commit (?commit=)."""
    if not REV.match(q.get("commit", "")):
        return None
    to = resolve(q["commit"]); frm = to and resolve(to + "^")
    if not frm or not to:
        return None
    top = git("log", "-1", "--format=%H%x1f%an%x1f%at%x1f%s", to)
    h, an, at, s = ((top or "").strip().split("\x1f") + [""] * 4)[:4]
    names = (git("diff", "--no-renames", "--name-only", "--relative", frm, to, "--", *PATHSPEC) or "").split("\n")
    out = []
    for p in [x for x in names if x and os.path.splitext(x)[1] in EDITABLE]:
        old, new = show(frm, p), show(to, p)
        if len(old) + len(new) <= 4_000_000:
            out.append({"path": p, "old": old, "new": new})
    return {"from": frm, "to": to, "commits": [{"hash": h, "author": an, "time": int(at or 0), "subject": s}], "files": out}


# ---- the changes typeset into the PDF (latexdiff): removed words struck through in red, added ones underlined in
# green. Built outside the paper folder, cached per range (and per DIFF_STYLE: bump it when restyle() changes).
DIFF_STYLE = 2
DIFF_ROOT = os.path.join(tempfile.gettempdir(), "pairpage-diff", hashlib.sha1(PAPER.encode()).hexdigest()[:10] + f"-v{DIFF_STYLE}")
DIFF_KEY = re.compile(r"^[0-9a-f]{40}-[0-9a-f]{40}$")
DIFF_KEEP = 12
diff_locks = collections.defaultdict(threading.Lock)


def write_tree(rev, d):
    """The paper's sources at rev (and the current .bbl, so the bibliography still prints) into folder d."""
    for p in (git("ls-tree", "-r", "--name-only", rev) or "").split("\n"):
        if not p or os.path.splitext(p)[1] not in EDITABLE:
            continue
        dst = os.path.realpath(os.path.join(d, p))
        if not dst.startswith(os.path.realpath(d) + os.sep):
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, "w", encoding="utf-8") as f:
            f.write(show(rev, p))
    bbl = os.path.join(PAPER, STEM + ".bbl")
    if os.path.exists(bbl):
        shutil.copy(bbl, os.path.join(d, STEM + ".bbl"))


def restyle(tex):
    """latexdiff's default look (blue wavy additions) in the editor's colours: green underlined, red struck through."""
    tex = tex.replace(r"\definecolor{BLUE}{rgb}{0,0,1}",
                      r"\definecolor{BLUE}{rgb}{0,0,1}\definecolor{DIFadded}{rgb}{0.05,0.5,0.2}\definecolor{DIFremoved}{rgb}{0.8,0.1,0.15}", 1)
    tex = tex.replace(r"\providecommand{\DIFadd}[1]{{\protect\color{blue}\uwave{#1}}}",
                      r"\providecommand{\DIFadd}[1]{{\protect\color{DIFadded}\uline{#1}}}", 1)
    return tex.replace(r"\providecommand{\DIFdel}[1]{{\protect\color{red}\sout{#1}}}",
                       r"\providecommand{\DIFdel}[1]{{\protect\color{DIFremoved}\sout{#1}}}", 1)


def tail_error(log):
    if not os.path.exists(log):
        return "the PDF was not made"
    txt = open(log, encoding="latin-1").read()
    m = re.search(r"^(?:\./)?[^\s:]+\.tex:\d+: (.*)$", txt, re.M) or re.search(r"^! (.*)$", txt, re.M)
    return m[1] if m else "the PDF was not made"


def build_diff(frm, to, d):
    t0 = time.time()
    shutil.rmtree(d, ignore_errors=True)
    old, new = os.path.join(d, "old"), os.path.join(d, "new")
    for rev, dst in ((frm, old), (to, new)):
        os.makedirs(dst)
        if rev != EMPTY_TREE:
            write_tree(rev, dst)
    a, b = os.path.join(old, MAIN), os.path.join(new, MAIN)
    if not os.path.exists(a) or not os.path.exists(b):
        return {"ok": False, "error": f"{MAIN} is not in both versions"}
    wd = os.path.dirname(b)
    try:
        r = subprocess.run(["latexdiff", "--flatten", "-e", "utf8", "--math-markup=coarse", a, b],
                           cwd=wd, env=env, capture_output=True, timeout=120)
    except FileNotFoundError:
        return {"ok": False, "error": "latexdiff is not installed (it comes with TeX Live and MacTeX)"}
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "latexdiff took too long"}
    if r.returncode or not r.stdout.strip():
        err = [x for x in r.stderr.decode("utf-8", "replace").splitlines() if x.strip()]
        return {"ok": False, "error": "latexdiff failed" + (": " + err[-1][:200] if err else "")}
    with open(os.path.join(wd, "diff.tex"), "w", encoding="utf-8") as f:
        f.write(restyle(r.stdout.decode("utf-8", "replace")))
    # figures, packages and data come from the paper folder; the sources are already flattened into diff.tex
    tenv = dict(env, TEXINPUTS=os.pathsep.join([".", os.path.join(PAPER, os.path.dirname(MAIN)), PAPER, ""]))
    try:
        subprocess.run(["latexmk", "-pdf", "-bibtex-", "-interaction=nonstopmode", "-file-line-error", "diff.tex"],
                       cwd=wd, env=tenv, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, timeout=300)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "typesetting took too long"}
    if not os.path.exists(os.path.join(wd, "diff.pdf")):
        return {"ok": False, "error": tail_error(os.path.join(wd, "diff.log"))}
    return {"ok": True, "key": os.path.basename(d), "secs": round(time.time() - t0, 1)}


def hist_pdf(q):
    """Build (or reuse) the diff PDF between ?from= and ?to=."""
    if not REV.match(q.get("from", "")) or not REV.match(q.get("to", "")):
        return {"ok": False, "error": "unknown revision"}
    frm, to = resolve(q["from"]), resolve(q["to"])
    if not frm or not to or to == EMPTY_TREE:
        return {"ok": False, "error": "unknown revision"}
    if frm == EMPTY_TREE:
        return {"ok": False, "error": "this is the first commit: there is nothing to compare it with"}
    key = f"{frm}-{to}"
    d = os.path.join(DIFF_ROOT, key)
    with diff_locks[key]:
        res = os.path.join(d, "result.json")
        if os.path.exists(res):
            os.utime(d)
            return json.load(open(res, encoding="utf-8"))
        r = build_diff(frm, to, d)
        if r.get("ok"):  # a failure is tried again next time
            write_json(res, r)
    try:  # keep the newest few
        old = sorted((x for x in os.listdir(DIFF_ROOT) if DIFF_KEY.match(x)), key=lambda x: os.path.getmtime(os.path.join(DIFF_ROOT, x)))
        for x in old[:-DIFF_KEEP]:
            shutil.rmtree(os.path.join(DIFF_ROOT, x), ignore_errors=True)
    except OSError:
        pass
    return r


# ---- Reading: a PDF from elsewhere, such as a downloaded paper, read together with the agent in a page of its own,
# the reader (/read/<id>). The user's selection on it reaches the agent like a selection on the paper; the agent marks
# passages with a note (pairpage.py note), which the reader shows as highlights. Each PDF is copied to <paper>/.pairpage/reading/<id>.pdf, its
# notes to <id>.json (id: a hash of the content, so a re-downloaded copy keeps its notes); .pairpage/ is kept out of git.
READ_DIR = os.path.join(PAPER, ".pairpage", "reading")
READ_ID = re.compile(r"^[0-9a-f]{12}$")
READ_PAGE = re.compile(r"^/read/[0-9a-f]{12}$")
READ_MAX = 200 << 20
read_lock = threading.Lock()
# open: the PDF in the pane (None: the paper); rev: bumped on every change, for the page's poll;
# found: per PDF, each note's page as the page placed it (0: its words are not in the PDF's text)
reading = {"open": None, "rev": 1, "found": {}, "view": None, "seen": {}}   # open: the PDF read last; view: its reader's state; seen: readers' last polls


def read_meta(i):
    try:
        with open(os.path.join(READ_DIR, i + ".json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError, TypeError):
        return None


def read_docs():
    out = []
    for f in os.listdir(READ_DIR) if os.path.isdir(READ_DIR) else []:
        i = f[:-5]
        if f.endswith(".json") and READ_ID.match(i) and os.path.exists(os.path.join(READ_DIR, i + ".pdf")):
            m = read_meta(i) or {}
            out.append({"id": i, "name": m.get("name") or i + ".pdf", "added": m.get("added", 0), "notes": len(m.get("notes") or [])})
    return sorted(out, key=lambda d: -d["added"])


def exclude_reading():
    """List .pairpage/ in .git/info/exclude (never in a tracked file), once."""
    r = subprocess.run(["git", "-C", PAPER, "rev-parse", "--git-path", "info/exclude"], capture_output=True, text=True)
    if r.returncode:
        return
    excl = r.stdout.strip()
    excl = excl if os.path.isabs(excl) else os.path.join(PAPER, excl)
    try:
        if ".pairpage/" in open(excl, encoding="utf-8").read().split():
            return
    except OSError:
        pass
    os.makedirs(os.path.dirname(excl), exist_ok=True)
    with open(excl, "a", encoding="utf-8") as f:
        f.write("\n# pairpage: PDFs opened for reading, and their notes (machine-local)\n.pairpage/\n")


def adopt_old_folder():
    """Move a project's old .texvibe/ folder (reading PDFs and notes) to .pairpage/."""
    new, old = os.path.dirname(READ_DIR), os.path.join(PAPER, ".texvibe")
    if not os.path.isdir(old) or os.path.lexists(new):
        return
    try:
        os.rename(old, new)
    except OSError:
        return
    exclude_reading()   # before anything else, so the moved PDFs never show up as untracked files


def read_add(data, name):
    """Copy a PDF in for reading; it becomes the one read last (where `pairpage.py note` writes)."""
    if len(data) > READ_MAX or not data.startswith(b"%PDF"):
        return {"error": "that is not a PDF"}
    i = hashlib.sha1(data).hexdigest()[:12]
    with read_lock:
        os.makedirs(READ_DIR, exist_ok=True)
        exclude_reading()
        p = os.path.join(READ_DIR, i + ".pdf")
        if not os.path.exists(p):
            with open(p + ".part", "wb") as f:
                f.write(data)
            os.replace(p + ".part", p)
        m = read_meta(i) or {"notes": [], "next": 1}
        m.update(name=os.path.basename(name or "") or m.get("name") or i + ".pdf", added=time.time())
        write_json(os.path.join(READ_DIR, i + ".json"), m)
        reading.update(open=i, rev=reading["rev"] + 1)
    return {"id": i, "name": m["name"], "path": os.path.relpath(p, PAPER), "url": f"/read/{i}"}


def read_change(i, fn):
    """Apply fn to the notes file of PDF i, under the lock; returns fn's result or an error."""
    if not READ_ID.match(i or ""):
        return {"error": "no PDF is open for reading"}
    with read_lock:
        m = read_meta(i)
        if m is None:
            return {"error": "unknown PDF"}
        r = fn(m)
        write_json(os.path.join(READ_DIR, i + ".json"), m)
        reading["rev"] += 1
    return r


def read_note(b):
    quote, note = " ".join(str(b.get("quote") or "").split()), str(b.get("note") or "").strip()
    page = int(b["page"]) if str(b.get("page") or "").isdigit() else None
    if not quote and not page:
        return {"error": "give the words to mark (quote) or at least a page"}

    def add(m):
        n = m.get("next", 1)
        m.setdefault("notes", []).append({"n": n, "page": page, "quote": quote[:800], "note": note[:4000], "time": time.time()})
        m["next"] = n + 1
        return {"ok": True, "n": n}
    i = b.get("id") or reading["open"]
    r = read_change(i, add)
    return dict(r, id=i) if r.get("ok") else r


def read_info(i=None):
    """A PDF (the one read last, by default) with its notes; each note says where its reader found it, when it has said."""
    i = i if READ_ID.match(str(i or "")) else reading["open"]
    m = read_meta(i) if i else None
    found = reading["found"].get(i, {})
    notes = [dict(x, found=found.get(str(x["n"]))) for x in (m or {}).get("notes") or []]
    txt = os.path.join(READ_DIR, f"{i}.txt")
    return {"docs": read_docs(), "open": i if m else None, "name": (m or {}).get("name"), "rev": reading["rev"],
            "path": os.path.relpath(os.path.join(READ_DIR, i + ".pdf"), PAPER) if m else None,
            "text": os.path.relpath(txt, PAPER) if m and os.path.exists(txt) else None, "notes": notes}


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, body, ctype="application/json", code=200, headers=()):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        used["at"] = time.time()
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/" and LIBRARY:   # no paper here: the PDF read last
            docs = read_docs()
            if not docs:
                return self.send(b"<p>pairpage: no PDF to read yet. Ask your assistant to read one.</p>", "text/html; charset=utf-8")
            self.send_response(302)
            self.send_header("Location", "/read/" + (reading["open"] or docs[0]["id"]))
            self.end_headers()
        elif u.path == "/" or READ_PAGE.match(u.path):   # the paper editor, or the reader of one PDF (/read/<id>)
            self.send(open(os.path.join(HERE, "editor.html"), "rb").read(), "text/html; charset=utf-8")
        elif u.path.startswith("/static/"):
            p = os.path.realpath(os.path.join(STATIC, u.path[len("/static/"):]))
            if not p.startswith(STATIC + os.sep) or not os.path.isfile(p):
                return self.send({"error": "not found"}, code=404)
            self.send(open(p, "rb").read(), CTYPES.get(os.path.splitext(p)[1], "application/octet-stream"))
        elif u.path == "/pdf" and os.path.exists(PDF):
            self.send(open(PDF, "rb").read(), "application/pdf")
        elif u.path == "/file":   # a picture the Markdown preview shows: an image file inside the folder, nothing else
            p = os.path.realpath(os.path.join(PAPER, q.get("f") or ""))
            ctype = IMAGES.get(os.path.splitext(p)[1].lower())
            if not MARKDOWN or not ctype or not p.startswith(PAPER + os.sep) or not os.path.isfile(p):
                return self.send({"error": "not found"}, code=404)
            # opened as a page of its own, an SVG could run scripts with this editor's rights: the sandbox takes them away
            self.send(open(p, "rb").read(), ctype, headers=[("Content-Security-Policy", "sandbox"), ("X-Content-Type-Options", "nosniff")])
        elif u.path == "/status":
            reader = q["read"] if READ_ID.match(q.get("read", "")) else None

            def here():   # a reader is open, else the paper editor is (said again after the wait)
                if reader:
                    reading["seen"][reader] = time.time()
                else:
                    seen["page"] = time.time()
            here()
            since = q.get("since", "")
            answer = wait_status(int(since) if since.isdigit() else None)   # ?since=REV: wait for the next change
            here()
            self.send(answer)
        elif u.path == "/selection":  # for the agent's prompt hook: what the user has selected, if the page is open
            st = read_state()
            open_, paused = time.time() - seen["page"] < 10, bool(st.get("paused"))
            with lock:  # accept/reject decisions not passed on yet; ?consume=1 marks them passed on
                consumer = q.get("consumer", "")
                last = reviews["sent"].get(consumer, 0)
                new = [r for r in reviews["list"] if r["id"] > last] if open_ and not paused else []
                if new and q.get("consume") == "1":
                    reviews["sent"][consumer] = new[-1]["id"]
            v = reading["view"]   # the reader used last, while it is open: its PDF, page and selection
            ri = read_info(v["id"]) if v and time.time() - reading["seen"].get(v["id"], 0) < 10 and not v.get("paused") else None
            self.send({"pageOpen": open_, "paused": paused,
                       "file": st.get("file"), "pdf": st.get("pdfSelection"), "source": st.get("selection"),
                       "pending": st.get("pendingEdits") or [], "reviews": new,
                       "build": {k: build[k] for k in ("running", "ok", "errors")},
                       "reading": {"name": ri["name"], "path": ri["path"], "text": ri["text"], "page": v.get("page"), "notes": len(ri["notes"]),
                                   "selection": v.get("selection"), "front": v["at"] >= seen["state"]}   # front: used after the paper editor
                       if ri and ri["open"] else None})
        elif u.path == "/read":   # the PDFs opened for reading, and one of them (?id=, else the one read last) with its notes
            self.send(read_info(q.get("id")))
        elif u.path == "/read/file":
            i = q.get("id", "")
            f = os.path.join(READ_DIR, i + ".pdf") if READ_ID.match(i) else None
            if not f or not os.path.exists(f):
                return self.send({"error": "not found"}, code=404)
            self.send(open(f, "rb").read(), "application/pdf")
        elif u.path == "/refs":  # for the suggestion card: \\cite and \\ref as the PDF numbers them
            self.send(aux_refs())
        elif u.path == "/history":  # the paper's git log, for the History view
            self.send(history())
        elif u.path == "/history/diff":
            d = hist_diff(q)
            self.send(d or {"error": "unknown revision"}, code=200 if d else 400)
        elif u.path == "/history/diffpdf":  # the changes typeset into the PDF; slow the first time (a full build)
            self.send(hist_pdf(q))
        elif u.path == "/history/diffpdf/file":
            k = q.get("key", "")
            f = os.path.join(DIFF_ROOT, k, "new", os.path.dirname(MAIN), "diff.pdf") if DIFF_KEY.match(k) else None
            if not f or not os.path.exists(f):
                return self.send({"error": "not found"}, code=404)
            self.send(open(f, "rb").read(), "application/pdf")
        elif u.path == "/main":
            self.send({"main": MAIN, "name": os.path.basename(PAPER), "code": CODE,   # the page reloads when code changes
                       "kind": "md" if MARKDOWN else "tex"})
        elif u.path == "/src":
            p = safe(q.get("f"))
            if not p or not os.path.exists(p):
                return self.send({"error": "no such source file"}, code=404)
            data, mtime = open(p, "rb").read(), os.path.getmtime(p)
            text = data.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
            self.send({"text": text, "mtime": mtime, "by": author(os.path.relpath(p, PAPER), data, mtime)})
        elif u.path == "/synctex/edit":  # PDF position -> source line
            rec = synctex(["edit", "-o", f"{q['page']}:{q['x']}:{q['y']}:{PDF}"])
            if "Input" not in rec:
                return self.send({"error": "no source here"}, code=404)
            f, line = rel_from_log(rec["Input"]), int(rec["Line"])
            if f.endswith(".bbl"):  # the bibliography is generated: open the .bib entry instead
                hit = bib_entry(f, line)
                if not hit:
                    return self.send({"error": "no .bib entry for this reference"}, code=404)
                f, line = hit
            self.send({"file": f, "line": line})
        elif u.path == "/synctex/view":  # source line -> PDF position
            p = safe(q.get("f"))
            if not p:
                return self.send({"error": "bad file"}, code=400)
            args = ["view", "-i", f"{q['line']}:0:{os.path.relpath(p, PAPER)}", "-o", PDF]
            num = lambda rec: {k: float(rec[k]) for k in ("Page", "h", "v", "W", "H") if k in rec}
            if q.get("all"):
                return self.send([num(r) for r in synctex(args, True) if "Page" in r])
            rec = synctex(args)
            if "Page" not in rec:
                return self.send({"error": "not in PDF"}, code=404)
            self.send(num(rec))
        else:
            self.send({"error": "not found"}, code=404)

    def do_POST(self):
        used["at"] = time.time()
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/state":  # what the user is looking at, for the agent to read
            write_json(STATE, json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)))))
            seen["state"] = time.time()
            return self.send({"ok": True})
        if u.path == "/mark":  # the agent's edit hook: the file's current version is the agent's, so it becomes a suggestion
            p = safe(q.get("f"))
            if not p or not os.path.exists(p):
                return self.send({"error": "no such source file"}, code=404)
            mark_file(p)
            return self.send({"ok": True})
        if u.path == "/follow":  # an agent's session log for a chat: the files it says the agent wrote become suggestions
            f = follower(q.get("host"))
            if not f or not f.follow(q.get("log")):
                return self.send({"error": "not a session log of an agent with one"}, code=400)
            return self.send({"ok": True})
        if u.path == "/review":  # the user accepted or rejected the agent's edits, for the prompt hook to pass on
            items = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}").get("items") or []
            with lock:
                for it in items[:200]:
                    reviews["list"].append({"id": reviews["next"], "time": time.time(), **{k: it.get(k) for k in ("action", "file", "line", "old", "now")}})
                    reviews["next"] += 1
                del reviews["list"][:-200]
                if reviews["list"]:
                    first = reviews["list"][0]["id"]
                    reviews["sent"] = {c: n for c, n in reviews["sent"].items() if n >= first}
            return self.send({"ok": True})
        if u.path.startswith("/read/"):
            return self.send(self.reading_post(u.path[6:], q))
        if u.path != "/src":
            return self.send({"error": "not found"}, code=404)
        p = safe(q.get("f"))
        if not p:
            return self.send({"error": "not an editable source file"}, code=400)
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode("utf-8")
        base = float(q.get("base", 0))
        if os.path.exists(p) and base and os.path.getmtime(p) > base + 1e-6 and q.get("force") != "1":
            return self.send({"error": "changed on disk", "mtime": os.path.getmtime(p)}, code=409)
        mode = os.stat(p).st_mode & 0o777 if os.path.exists(p) else 0o644
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(p), prefix=".save-")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(body)
        os.chmod(tmp, mode)
        os.replace(tmp, p)
        self.send({"mtime": os.path.getmtime(p)})

    def reading_post(self, act, q):
        n = int(self.headers.get("Content-Length", 0))
        if act == "upload":   # the PDF itself (dropped on the page, or sent by `pairpage.py read`)
            if n > READ_MAX:
                return {"error": "that PDF is too large"}
            return read_add(self.rfile.read(n), q.get("name"))
        try:
            b = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return {"error": "bad request"}
        if act == "state":   # a reader's page, selection and sharing: what the prompt hook tells the agent
            i = str(b.get("id") or "")
            if not READ_ID.match(i) or read_meta(i) is None:
                return {"error": "unknown PDF"}
            reading.update(open=i, view={"id": i, "at": time.time(), **{k: b.get(k) for k in ("page", "pages", "selection", "paused")}})
            return {"ok": True}
        if act == "note":
            return read_note(b)
        if act == "unnote":   # drop one note (n), or all of them (all: true)
            keep = lambda m: [] if b.get("all") is True else [x for x in m.get("notes") or [] if x.get("n") != b.get("n")]
            return read_change(b.get("id"), lambda m: m.update(notes=keep(m)) or {"ok": True})
        if act == "text":   # the PDF's text as the page reads it, page by page: for the agent to read and quote from
            i = str(b.get("id") or "")
            if not READ_ID.match(i) or not os.path.exists(os.path.join(READ_DIR, i + ".pdf")):
                return {"error": "unknown PDF"}
            with open(os.path.join(READ_DIR, i + ".txt"), "w", encoding="utf-8") as f:
                f.write(str(b.get("text") or ""))
            return {"ok": True}
        if act == "placed":   # where the page found each note's words (0: not found), for `pairpage.py note` to report
            i = b.get("id")
            if READ_ID.match(str(i or "")):
                reading["found"][i] = {str(k): v for k, v in (b.get("found") or {}).items()}
            return {"ok": True}
        if act == "remove":   # drop a PDF and its notes
            i = str(b.get("id") or "")
            if not READ_ID.match(i):
                return {"error": "unknown PDF"}
            with read_lock:
                for ext in (".pdf", ".json", ".txt"):
                    try:
                        os.remove(os.path.join(READ_DIR, i + ext))
                    except OSError:
                        pass
                reading.update(open=None if reading["open"] == i else reading["open"], rev=reading["rev"] + 1)
            return {"ok": True}
        return {"error": "not found"}


# What only this process knows, kept on exit for the editor that replaces it (after a pairpage update):
# which file versions the agent wrote, and accept/reject decisions not passed on to the chats yet.
HANDOVER = os.path.join(os.path.dirname(REG_DIR), "handover",
                        hashlib.sha1(os.path.join(PAPER, MAIN).encode()).hexdigest()[:16] + ".json")


def hand_over():
    if not lock.acquire(timeout=2):
        return
    try:
        data = {"time": time.time(), "marks": {k: list(v) for k, v in marks.items()}, "reviews": reviews}
    finally:
        lock.release()
    try:
        os.makedirs(os.path.dirname(HANDOVER), exist_ok=True)
        write_json(HANDOVER, data)
    except OSError:
        pass


def take_over():
    try:
        with open(HANDOVER, encoding="utf-8") as f:
            data = json.load(f)
        os.remove(HANDOVER)
    except (OSError, ValueError):
        return
    if time.time() - data.get("time", 0) > 120:   # from an editor closed long ago: the files may have changed since
        return
    for rel, hashes in data.get("marks", {}).items():
        marks[rel] = collections.deque(hashes, maxlen=20)
    if isinstance(data.get("reviews"), dict):
        reviews.update(data["reviews"])


def register():
    """Write REG_DIR/<port>.json so prompt hooks can find this editor; removed again on exit."""
    os.makedirs(REG_DIR, exist_ok=True)
    path = os.path.join(REG_DIR, f"{PORT}.json")
    write_json(path, {"port": PORT, "pid": os.getpid(), "paper": PAPER, "main": MAIN, "started": time.time(), "code": CODE})

    def drop():
        try:
            os.remove(path)
        except OSError:
            pass
        hand_over()
    atexit.register(drop)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda *_: sys.exit(0))


if LIBRARY:
    os.makedirs(PAPER, exist_ok=True)
elif not os.path.isfile(os.path.join(PAPER, MAIN)):
    sys.exit(f"pairpage: no {MAIN} in {PAPER}")
else:
    try:
        with open(os.path.join(PAPER, MAIN), "rb"):
            pass
    except PermissionError:
        # macOS privacy protection can block an app-started process from folders such as ~/Documents.
        sys.exit(f"pairpage: cannot read {PAPER}: macOS blocked this process; start the editor from the session's shell instead")
try:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H)  # local only: reach it through the app or a tunnel
except OSError as e:
    sys.exit(f"pairpage: port {PORT} is busy ({e.strerror}); pass another port")
adopt_old_folder()
take_over()
if not LIBRARY:
    look(listing(), build_reads())   # so the first /status already lists the sources
register()
threading.Thread(target=watch, daemon=True).start()
print(f"pairpage: {'reading PDFs in ' + PAPER if LIBRARY else f'editing {PAPER}/{MAIN}'} at http://localhost:{PORT}", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
