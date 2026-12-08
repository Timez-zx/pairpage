"""texvibe: live LaTeX editor + PDF preview in one page, for writing a paper with an AI agent.

A watcher runs latexmk whenever any file in the paper folder changes on disk (saved from the page,
from an editor, or by Claude); latexmk's exit code says whether the build failed. The page reloads
the PDF and picks up outside edits.

Only changes the agent marked as its own (POST /mark, from Claude's edit hook) become suggestions;
any other change on disk, such as a git pull, loads directly. --review-all makes every change a suggestion,
for agents that cannot mark their edits.

usage: python3 serve.py <paper_dir> <main.tex> [port] [--review-all]   # port: $PORT, else the first free one from 5190
"""
import atexit, collections, hashlib, http.server, json, os, re, signal, subprocess, sys, tempfile, threading, time, urllib.parse
from common import REG_DIR, free_port, tex_env, write_json

REVIEW_ALL = "--review-all" in sys.argv
ARGS = [a for a in sys.argv[1:] if a != "--review-all"]
PAPER = os.path.realpath(ARGS[0])
MAIN = ARGS[1]
# $PORT wins: the Claude app sets it when it moves the server to another port
PORT = int(os.environ.get("PORT") or (ARGS[2] if len(ARGS) > 2 else 0)) or free_port()
STEM = os.path.splitext(MAIN)[0]
PDF = os.path.join(PAPER, STEM + ".pdf")
LOG = os.path.join(PAPER, STEM + ".log")
STATE = os.path.join(PAPER, ".editor-state.json")  # dot files: the build watcher ignores them
HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
CTYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8"}
EDITABLE = {".tex", ".bib", ".sty", ".cls"}
BUILD_JUNK = (".aux", ".log", ".fls", ".fdb_latexmk", ".out", ".toc", ".bbl", ".blg", ".synctex.gz",
              ".lof", ".lot", ".nav", ".snm", ".bcf", ".run.xml")

env = tex_env()
build = {"running": False, "ok": True, "errors": [], "finished": 0}
seen = {"page": 0.0}  # last /status poll: the page polls every 0.7 s, so this says whether it is open
lock = threading.Lock()
marks = {}  # source path -> hashes of the versions the agent wrote (from its edit hook)
MARK_WAIT = 3.0  # seconds a fresh, unmarked change waits for the agent's mark before it counts as someone else's
reviews = {"list": [], "next": 1, "sent": 0}  # the user's accept/reject decisions; "sent": the last id the prompt hook passed on


def inputs():
    """mtime of every file a build could read: everything in PAPER except build output."""
    out = {}
    for d, dirs, files in os.walk(PAPER):
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for f in files:
            p = os.path.join(d, f)
            if f.startswith(".") or f.endswith(BUILD_JUNK) or p == PDF:
                continue
            try:
                out[p] = os.path.getmtime(p)
            except FileNotFoundError:
                pass
    return out


def log_errors():
    if not os.path.exists(LOG):
        return []
    txt = open(LOG, encoding="latin-1").read()
    errs = [{"file": rel_from_log(m[1]), "line": int(m[2]), "msg": m[3]}
            for m in re.finditer(r"^((?:\./)?[^\s:]+\.(?:tex|sty|cls|bib)):(\d+): (.*)$", txt, re.M)][:5]
    return errs or [{"file": None, "line": None, "msg": m} for m in re.findall(r"^! .*$", txt, re.M)[:5]] \
        or [{"file": None, "line": None, "msg": "build failed: see " + STEM + ".log"}]


def watch():
    seen = None
    while True:
        now = inputs()
        if now != seen:
            seen = now
            build["running"] = True
            r = subprocess.run(["latexmk", "-pdf", "-synctex=1", "-interaction=nonstopmode", "-file-line-error", MAIN],
                               cwd=PAPER, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
            build.update(running=False, ok=r.returncode == 0, finished=time.time(),
                         errors=[] if r.returncode == 0 else log_errors())
            seen = inputs()  # ignore what the build itself touched
        time.sleep(0.4)



def safe(rel):
    """Absolute path of an editable source file inside PAPER, or None."""
    p = os.path.realpath(os.path.join(PAPER, rel or ""))
    if not p.startswith(PAPER + os.sep) or os.path.splitext(p)[1] not in EDITABLE:
        return None
    return p


def sources():
    out = {}
    for d, dirs, files in os.walk(PAPER):
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for f in files:
            if os.path.splitext(f)[1] in EDITABLE:
                p = os.path.join(d, f)
                out[os.path.relpath(p, PAPER)] = os.path.getmtime(p)
    return out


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
    return {"mtime": os.path.getmtime(PDF) if os.path.exists(PDF) else 0, "sources": sources(), **build}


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


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, body, ctype="application/json", code=200):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/":
            self.send(open(os.path.join(HERE, "editor.html"), "rb").read(), "text/html; charset=utf-8")
        elif u.path.startswith("/static/"):
            p = os.path.realpath(os.path.join(STATIC, u.path[len("/static/"):]))
            if not p.startswith(STATIC + os.sep) or not os.path.isfile(p):
                return self.send({"error": "not found"}, code=404)
            self.send(open(p, "rb").read(), CTYPES.get(os.path.splitext(p)[1], "application/octet-stream"))
        elif u.path == "/pdf" and os.path.exists(PDF):
            self.send(open(PDF, "rb").read(), "application/pdf")
        elif u.path == "/status":
            seen["page"] = time.time()
            self.send(status())
        elif u.path == "/selection":  # for Claude's prompt hook: what the user has selected, if the page is open
            st = read_state()
            open_, paused = time.time() - seen["page"] < 10, bool(st.get("paused"))
            with lock:  # accept/reject decisions not passed on yet; ?consume=1 marks them passed on
                new = [r for r in reviews["list"] if r["id"] > reviews["sent"]] if open_ and not paused else []
                if new and q.get("consume") == "1":
                    reviews["sent"] = new[-1]["id"]
            self.send({"pageOpen": open_, "paused": paused,
                       "file": st.get("file"), "pdf": st.get("pdfSelection"), "source": st.get("selection"),
                       "pending": st.get("pendingEdits") or [], "reviews": new,
                       "build": {k: build[k] for k in ("running", "ok", "errors")}})
        elif u.path == "/refs":  # for the suggestion card: \\cite and \\ref as the PDF numbers them
            self.send(aux_refs())
        elif u.path == "/main":
            self.send({"main": MAIN, "name": os.path.basename(PAPER)})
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
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/state":  # what the user is looking at, for Claude to read
            write_json(STATE, json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)))))
            return self.send({"ok": True})
        if u.path == "/mark":  # the agent's edit hook: the file's current version is the agent's, so it becomes a suggestion
            p = safe(q.get("f"))
            if not p or not os.path.exists(p):
                return self.send({"error": "no such source file"}, code=404)
            with lock:
                marks.setdefault(os.path.relpath(p, PAPER), collections.deque(maxlen=20)).append(sha(open(p, "rb").read()))
            return self.send({"ok": True})
        if u.path == "/review":  # the user accepted or rejected the agent's edits, for the prompt hook to pass on
            items = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}").get("items") or []
            with lock:
                for it in items[:200]:
                    reviews["list"].append({"id": reviews["next"], "time": time.time(), **{k: it.get(k) for k in ("action", "file", "line", "old", "now")}})
                    reviews["next"] += 1
                del reviews["list"][:-200]
            return self.send({"ok": True})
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


def register():
    """Write REG_DIR/<port>.json so prompt hooks can find this editor; removed again on exit."""
    os.makedirs(REG_DIR, exist_ok=True)
    path = os.path.join(REG_DIR, f"{PORT}.json")
    write_json(path, {"port": PORT, "pid": os.getpid(), "paper": PAPER, "main": MAIN, "started": time.time()})

    def drop():
        try:
            os.remove(path)
        except OSError:
            pass
    atexit.register(drop)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda *_: sys.exit(0))


if not os.path.isfile(os.path.join(PAPER, MAIN)):
    sys.exit(f"texvibe: no {MAIN} in {PAPER}")
try:
    with open(os.path.join(PAPER, MAIN), "rb"):
        pass
except PermissionError:
    # macOS privacy protection can block an app-started process from folders such as ~/Documents.
    sys.exit(f"texvibe: cannot read {PAPER}: macOS blocked this process; start the editor from the session's shell instead")
try:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H)  # local only: reach it through the app or a tunnel
except OSError as e:
    sys.exit(f"texvibe: port {PORT} is busy ({e.strerror}); pass another port")
register()
threading.Thread(target=watch, daemon=True).start()
print(f"texvibe: editing {PAPER}/{MAIN} at http://localhost:{PORT}", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
