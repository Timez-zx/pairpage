"""What the agent hears with each prompt: what is open (the paper editor, a reader), how edits are reviewed,
what the user decided, the last build, and the current selection."""
import json, os, shlex, urllib.parse, urllib.request

from common import LIBRARY_MAIN, kind
from paper import editors_for

CLI = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pairpage.py")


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


def context(cwd, consume=False, editors=None, edit_tool=None, consumer=None):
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
        if e["main"] == LIBRARY_MAIN or rp.startswith("..") and not os.path.realpath(cwd).startswith(e["paper"] + os.sep):
            rp = e["paper"]   # a paper outside the agent's folder (a chat can open one): absolute paths read better
        fp = lambda f: os.path.normpath(os.path.join(rp, f)) if f else f
        span = lambda f, a, b: f"{fp(f)}:{a}" + (f"-{b}" if b and b != a else "")
        reading = rd and (rd.get("front") or not editing)   # the reader is the tab the user used last
        markdown = kind(e["main"]) == "md"   # a Markdown file with its rendered preview: no PDF, no build
        lines = []
        if editing:
            if edit_tool:
                guidance = (f"Edit the {'.md' if markdown else '.tex'} files with your {edit_tool} tool, {'and keep each edit small' if markdown else 'one sentence per line'}. "
                            "The editor shows those edits as suggestions to accept or reject.")
            else:
                guidance = (f"After editing a source file, run python3 {shlex.quote(CLI)} "
                            "mark FILE with its absolute path so the user can review the change.")
            lines.append((f"The user has the Markdown editor open on {fp(e['main'])}, with its rendered preview beside the source. " if markdown
                          else f"The user has the paper editor open on {fp(e['main'])}. ") + guidance)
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
            main_arg = "" if e["main"] == LIBRARY_MAIN else " --main " + shlex.quote(os.path.join(e["paper"], e["main"]))   # the library: --doc finds it
            doc_id = shlex.quote(os.path.splitext(os.path.basename(rd["path"]))[0])
            doc = (f"\"{rd['name']}\" (the PDF: {fp(rd['path'])}" + (f"; its text, page by page, as the reader reads it: {fp(rd['text'])}" if rd.get("text") else "")
                   + f"). {rd.get('notes') or 'No'} note{'' if rd.get('notes') == 1 else 's'} so far. To mark a passage in it for the user, with a note on why it "
                   f"matters, run: python3 {shlex.quote(CLI)} note{main_arg} --doc {doc_id} --page N --quote \"5 to 15 words exactly as printed\" --note \"...\" "
                   f"(the reader highlights the quoted words; the command says whether it found them).")
            lines.append(f"The user is reading a PDF with you, in a reader tab of its own{'' if e['main'] == LIBRARY_MAIN else ' (not the paper)'}, on page {rd.get('page')}: {doc}" if reading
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
            if pdf.get("text") and markdown:
                parts.append(f"Selected in the rendered preview ({at[2:] or fp(s.get('file'))}):\n\"{pdf['text'][:2000]}\"")
            elif pdf.get("text"):
                parts.append(f"Selected on the PDF (page {pdf['page']}{at}):\n\"{pdf['text'][:2000]}\"")
            elif pdf.get("box"):
                parts.append(f"Boxed area on the PDF (page {pdf['page']}, box {pdf['box']} in PDF points from the top left{at}).")
            sel = s.get("source") or {}
            if sel.get("text"):
                parts.append(f"Selected in the source editor ({span(s.get('file'), sel['fromLine'], sel['toLine'])}):\n\"{sel['text'][:2000]}\"")
        if parts:
            lines.append("What the user has selected right now (it may or may not be what this message is about):")
            lines += parts
        lines[0] = "[pairpage] " + lines[0]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)
