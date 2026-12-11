#!/usr/bin/env python3
"""Set up pairpage in a Google Doc: do every step a program can, and say what is left for the user.

  setup.py DOC_LINK            install the sidebar into the doc, or bring an installed one up to date
  setup.py DOC_LINK --login    the same, after signing in to Google (opens a sign-in page in the browser)

Prints one JSON object. "ok": true means the sidebar is in the doc. Otherwise "step" names what stopped
it, "user" says in plain words what the user has to do, and "run" (if present) is the command to run
next, once the user knows what will happen. "did" lists what this run did.

Steps, each skipped when already done: Node.js (needed by clasp, Google's Apps Script tool) -> clasp,
installed in pairpage's cache -> a Google sign-in for clasp (~/.clasprc.json) -> the Apps Script API
switched on for the account -> the sidebar's script bound to the doc, recorded in the cache, so a later
run updates it instead of adding a second copy.
"""
import argparse, hashlib, json, os, re, shlex, shutil, subprocess, sys, tempfile, webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = ("Code.js", "Sidebar.html", "appsscript.json")
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "pairpage")
CLASP_DIR = os.path.join(CACHE, "clasp")
CLASP = os.path.join(CLASP_DIR, "node_modules", ".bin", "clasp")
INSTALLED = os.path.join(CACHE, "google-docs.json")   # doc id -> {"script": script id, "code": CODE}
API_SETTINGS = "https://script.google.com/home/usersettings"
LOGIN = shlex.join([sys.executable, os.path.abspath(__file__)]) + " {doc} --login"   # doc ids need no quoting


def code():
    h = hashlib.sha1()
    for f in FILES:
        with open(os.path.join(HERE, f), "rb") as fh:
            h.update(f.encode() + fh.read())
    return h.hexdigest()[:12]


def doc_id(link):
    m = re.search(r"/document/d/([A-Za-z0-9_-]{20,})", link) or re.fullmatch(r"([A-Za-z0-9_-]{20,})", link.strip())
    return m[1] if m else None


def done(out, **kw):
    out.update(kw)
    print(json.dumps(out, indent=1, ensure_ascii=False))
    sys.exit(0 if out.get("ok") else 1)


def clasp(*args, cwd=None):
    r = subprocess.run([CLASP, *args], cwd=cwd, capture_output=True, text=True, timeout=180)
    return r.returncode, (r.stdout + r.stderr).strip()


def trouble(text):
    """What a clasp failure means for the user, as (step, what to tell them), or None."""
    t = text.lower()
    if "apps script api" in t or "usersettings" in t:
        return "api", (f"Turn on \"Google Apps Script API\" at {API_SETTINGS} (I opened it); it is one switch. "
                       "Then tell me, and I will finish.")
    if "no credentials" in t or "invalid_grant" in t or "unauthenticated" in t or "login" in t:
        return "login", None
    if "permission" in t or "not found" in t or "forbidden" in t or "invalid argument" in t:
        return "access", ("I could not add the sidebar to this doc. Check that the link is right and that you can edit "
                          "the doc: if you can't, ask its owner, or make your own copy (File > Make a copy) and send me that link.")
    return None


def load_installed():
    try:
        with open(INSTALLED, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def push(script, doc):
    """Put this folder's files into the doc's script project (`script`, or a new one bound to `doc`)."""
    with tempfile.TemporaryDirectory(prefix="pairpage-gdoc-") as work:
        if script:
            with open(os.path.join(work, ".clasp.json"), "w") as f:
                json.dump({"scriptId": script, "rootDir": "."}, f)
        else:
            rc, text = clasp("create-script", "--parentId", doc, "--title", "pairpage", "--rootDir", ".", cwd=work)
            if rc:
                return None, text
            with open(os.path.join(work, ".clasp.json")) as f:
                script = json.load(f)["scriptId"]
        for f in FILES:   # create-script also wrote a default manifest: ours replaces it
            shutil.copy(os.path.join(HERE, f), work)
        rc, text = clasp("push", "-f", cwd=work)
        return (script if rc == 0 else None), text


def main(argv=None):
    ap = argparse.ArgumentParser(prog="pairpage gdoc", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("doc", help="the doc's link, or its id")
    ap.add_argument("--login", action="store_true", help="sign in to Google first (opens a page in the browser)")
    args = ap.parse_args(argv)
    out = {"ok": False, "did": []}
    doc = doc_id(args.doc)
    if not doc:
        done(out, step="link", user="That doesn't look like a Google Doc link. Send the link from the doc's address bar.")
    url = f"https://docs.google.com/document/d/{doc}/edit"
    out["doc"] = url

    if not shutil.which("npm"):
        brew = shutil.which("brew")
        done(out, step="node", run="brew install node" if brew else None,
             user="pairpage needs Node.js once, for Google's Apps Script tool. "
                  + ("I can install it with Homebrew (`brew install node`)." if brew else "Install it from https://nodejs.org, then tell me."))
    if not os.path.exists(CLASP):
        os.makedirs(CLASP_DIR, exist_ok=True)
        r = subprocess.run(["npm", "install", "--prefix", CLASP_DIR, "--no-fund", "--no-audit", "--loglevel=error", "@google/clasp@3"],
                           capture_output=True, text=True, timeout=300)
        if r.returncode or not os.path.exists(CLASP):
            done(out, step="clasp", user="I could not install Google's Apps Script tool (clasp): " + (r.stderr or r.stdout).strip()[-400:])
        out["did"].append("installed clasp")

    signed_in = os.path.exists(os.path.expanduser("~/.clasprc.json"))
    if args.login or not signed_in:
        if not args.login:
            done(out, step="login", run=LOGIN.format(doc=doc),
                 user="Once per computer: a Google sign-in page will open in your browser. Pick your account and click "
                      "Allow, so pairpage can add its sidebar to your docs. This waits until you have.")
        r = subprocess.run([CLASP, "login"], timeout=600)   # clasp opens the sign-in page itself and waits for it
        if r.returncode or not os.path.exists(os.path.expanduser("~/.clasprc.json")):
            done(out, step="login", run=LOGIN.format(doc=doc),
                 user="The Google sign-in didn't finish. I'll open it again; pick your account and click Allow.")
        out["did"].append("signed in to Google")

    installed = load_installed()
    have = installed.get(doc)
    if have and have.get("code") == code():
        done(out, ok=True, step="ready", script=have["script"],
             user="pairpage is set up in this doc. If its sidebar isn't open: pairpage > Open sidebar in the doc's menu bar.")
    script, text = push(have and have.get("script"), doc)
    if not script and have and (trouble(text) or ("",))[0] == "access":   # the recorded script is gone: add a new one
        script, text = push(None, doc)
    if not script:
        step, user = trouble(text) or ("install", "Adding the sidebar failed: " + text[-400:])
        if step == "api":
            webbrowser.open(API_SETTINGS)
        if step == "login":
            done(out, step="login", run=LOGIN.format(doc=doc),
                 user="Google needs you to sign in again: a sign-in page will open; pick your account and click Allow.")
        done(out, step=step, user=user)
    installed[doc] = {"script": script, "code": code()}
    os.makedirs(CACHE, exist_ok=True)
    with open(INSTALLED, "w", encoding="utf-8") as f:
        json.dump(installed, f, indent=1)
    if have:
        out["did"].append("updated the sidebar in the doc")
        done(out, ok=True, step="updated", script=script,
             user="pairpage's sidebar in this doc is up to date. Reload the doc to use the new version.")
    out["did"].append("added the sidebar to the doc")
    webbrowser.open(url)
    done(out, ok=True, step="installed", script=script,
         user="Done. In the doc (I opened it): reload the page, then pairpage > Open sidebar in the menu bar. "
              "The first time, Google asks you to authorize it: Continue, pick your account, Allow. "
              "Then select any text, and I'll see it.")


if __name__ == "__main__":
    main()
