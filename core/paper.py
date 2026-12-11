"""The paper (or Markdown file) and its editors: find the main .tex, check TeX, keep machine-local files out of git,
reach a running editor."""
import json, os, re, shutil, subprocess, sys, urllib.request

from common import LIBRARY, LIBRARY_MAIN, SKIP_DIRS, kind, running_editors, tex_env

HERE = os.path.dirname(os.path.abspath(__file__))
SERVE = os.path.join(HERE, "serve.py")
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
        fail(f"no .tex file with \\documentclass under {project}; pass the main file (a .tex file, or a Markdown file)")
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


def missing_tools(main=None):
    """The TeX tools `main` needs that are not installed; a Markdown file needs none."""
    if main and kind(main) == "md":
        return []
    path = tex_env()["PATH"]
    return [t for t in TOOLS if not shutil.which(t, path=path)]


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
            f.write("\n# pairpage (machine-local)\n" + "\n".join(added) + "\n")
    return added


def protected(path):
    """True on macOS for folders the system keeps apps out of until the user allows them (Documents, Desktop, ...)."""
    if sys.platform != "darwin":
        return False
    home = os.path.realpath(os.path.expanduser("~"))
    roots = [os.path.join(home, d) for d in ("Documents", "Desktop", "Downloads", "Library/Mobile Documents")] + ["/Volumes"]
    return any(path == r or path.startswith(r + os.sep) for r in roots)


def editor_for(main):
    return next((e for e in running_editors() if os.path.join(e["paper"], e["main"]) == main), None)


def editors_for(cwd):
    """Running paper editors for the project at cwd: the paper folder is cwd, inside it, or contains it."""
    cwd = os.path.realpath(cwd)
    return [s for s in running_editors() if s.get("main") != LIBRARY_MAIN
            and ((p := s.get("paper", "")) == cwd or p.startswith(cwd + os.sep) or cwd.startswith(p + os.sep))]


def library_main():
    """The reading library's "main", as editors register it: where PDFs read with no paper open go."""
    os.makedirs(LIBRARY, exist_ok=True)
    return os.path.join(os.path.realpath(LIBRARY), LIBRARY_MAIN)


def editor_with(doc):
    """The running editor that holds PDF `doc` (an id from `read`) for reading, or None."""
    return next((e for e in running_editors() if os.path.isfile(os.path.join(e["paper"], ".pairpage", "reading", f"{doc}.pdf"))), None)


def post(port, path):
    try:
        urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=b"", method="POST"), timeout=1).close()
        return True
    except Exception:
        return False
