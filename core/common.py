"""Shared by serve.py and pairpage.py: where running editors register, the TeX search path, free ports."""
import errno, glob, json, os, socket, tempfile

# Each running editor writes <port>.json here so prompt hooks can find the editor for their project.
REG_DIR = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "pairpage", "servers")
FIRST_PORT = 5190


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


def running_editors():
    """Registered editors whose process is still alive; stale entries are removed."""
    out = []
    for f in glob.glob(os.path.join(REG_DIR, "*.json")):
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
