"""Shared by serve.py and pairpage.py: where running editors register, the TeX search path, free ports."""
import errno, glob, hashlib, json, os, signal, socket, tempfile, time

# Each running editor writes <port>.json here so prompt hooks can find the editor for their project.
REG_DIR = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "pairpage", "servers")
FIRST_PORT = 5190
# PDFs read with no paper open go to the reading library: an editor with no paper (main "-") on this folder.
LIBRARY = os.path.join(os.path.dirname(REG_DIR), "library")
LIBRARY_MAIN = "-"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the pairpage checkout or installed plugin
SKIP_DIRS = {"node_modules", "build", "out", "dist", "__pycache__", "venv"}   # folders no document is looked for in
MARKDOWN = (".md", ".markdown")


def kind(main):
    """What a main file is: "md" for Markdown (a rendered preview, nothing to build), else "tex"."""
    return "md" if os.path.splitext(main)[1].lower() in MARKDOWN else "tex"


def code_id():
    """Fingerprint of the pairpage code here, and of where it is: an editor started from other code is out of date."""
    h = hashlib.sha1(ROOT.encode())
    for top in ("core", "hosts"):
        for d, dirs, files in sorted(os.walk(os.path.join(ROOT, top))):
            dirs[:] = sorted(x for x in dirs if x != "__pycache__")
            for f in sorted(files):
                if f.endswith((".py", ".html", ".js", ".css", ".json", ".gitattributes")):
                    p = os.path.join(d, f)
                    h.update(os.path.relpath(p, ROOT).encode())
                    with open(p, "rb") as fh:
                        h.update(fh.read())
    return h.hexdigest()[:16]


def tex_env():
    """os.environ with the usual TeX install folders (MacTeX, TinyTeX) added to PATH."""
    extra = ["/Library/TeX/texbin", os.path.expanduser("~/bin"), *glob.glob(os.path.expanduser("~/.TinyTeX/bin/*"))]
    return dict(os.environ, PATH=os.pathsep.join([p for p in extra if os.path.isdir(p)] + [os.environ.get("PATH", "")]))


def port_free(port):
    with socket.socket() as s:
        # as the server binds: closed connections in TIME_WAIT (the page polls) don't block it, a live server does
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError as exc:
            if exc.errno == errno.EADDRINUSE:
                return False
            raise


def free_port(avoid=()):
    p = FIRST_PORT
    while p in avoid or not port_free(p):
        p += 1
    return p


def write_json(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except (ProcessLookupError, ValueError, TypeError):
        return False


def running_editors(reg_dir=REG_DIR):
    """Registered editors whose process is still alive; stale entries are removed."""
    out = []
    for f in glob.glob(os.path.join(reg_dir, "*.json")):
        try:
            with open(f, encoding="utf-8") as fh:
                s = json.load(fh)
        except (OSError, ValueError):
            continue
        if alive(s.get("pid")):
            out.append(s)
        else:
            try:
                os.remove(f)
            except OSError:
                pass
    return out


def stop_editor(editor, wait=5):
    """End a running editor (it hands its in-memory state to the next one) and wait until its port is free."""
    try:
        os.kill(int(editor["pid"]), signal.SIGTERM)
    except (ProcessLookupError, ValueError, TypeError):
        pass
    deadline = time.time() + wait
    while time.time() < deadline:
        if not alive(editor["pid"]) and port_free(editor["port"]):
            return True
        time.sleep(0.1)
    return False


# Where editors registered before pairpage was renamed from texvibe.
RENAMED_REG_DIR = os.path.join(os.path.dirname(os.path.dirname(REG_DIR)), "texvibe", "servers")


def stop_renamed(main_abs):
    """Stop an editor still running for this paper from before the rename; return its port, now free, or None."""
    for e in running_editors(RENAMED_REG_DIR):
        if os.path.join(e["paper"], e["main"]) == main_abs and stop_editor(e):
            return e["port"]
    return None
