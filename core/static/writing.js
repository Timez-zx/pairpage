// Writing help: spell check (LaTeX-aware), \cite / \ref / \begin / command completion, outline,
// hover cards for \cite and \ref, ⌘-click to jump to a label, citation or \input file.

/* ---------------- project index: bib entries, labels, environments, macros ---------------- */
const texFiles = () => [...files.keys()].filter(p => /\.tex$/.test(p));
function bibEntries() {
  const out = [];
  for (const [p, f] of files) {
    if (!/\.bib$/.test(p)) continue;
    const text = f.doc.getValue(), re = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g; let m;
    while ((m = re.exec(text))) {
      if (/^(comment|string|preamble)$/i.test(m[1])) continue;
      const body = text.slice(m.index, (text.indexOf("\n@", m.index + 1) + 1 || text.length + 1) - 1);
      const field = k => { const r = body.match(new RegExp("\\b" + k + "\\s*=\\s*(?:\\{((?:[^{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*)\\}|\"([^\"]*)\"|(\\d+))", "i")); return r ? (r[1] || r[2] || r[3] || "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim() : ""; };
      const authors = field("author").split(/\s+and\s+/i).filter(Boolean).map(a => a.includes(",") ? a.split(",")[0].trim() : a.trim().split(" ").pop());
      out.push({ key: m[2], type: m[1].toLowerCase(), title: field("title"), author: authors.length > 2 ? authors[0] + " et al." : authors.join(" and "),
        year: field("year"), file: p, line: text.slice(0, m.index).split("\n").length });
    }
  }
  return out;
}
function labels() {
  const out = [];
  for (const p of texFiles()) {
    const L = files.get(p).doc.getValue().split("\n");
    L.forEach((t, i) => {
      const re = /\\label\{([^}]+)\}/g; let m;
      while ((m = re.exec(t))) {
        let desc = "", kind = (m[1].match(/^(\w+):/) || [])[1] || "";
        for (let k = i; k >= Math.max(0, i - 12) && !desc; k--) {
          const s = L[k].match(/\\((?:sub)*section|chapter|paragraph)\*?\{([^}]*)\}/); if (s) { desc = s[2]; kind = kind || "sec"; break; }
          if (/\\begin\{(figure|table)/.test(L[k])) break;
        }
        for (let k = Math.max(0, i - 12); k <= Math.min(L.length - 1, i + 12) && !desc; k++) { const c = L[k].match(/\\caption\{(.*)/); if (c) desc = c[1].replace(/\}\s*$/, ""); }
        if (!desc) desc = t.replace(/\\label\{[^}]+\}/, "").trim() || "(no caption or title nearby)";
        out.push({ key: m[1], file: p, line: i + 1, desc: desc.replace(/\\[a-zA-Z]+\*?/g, "").replace(/[{}~]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120), kind });
      }
    });
  }
  return out;
}
const ENVS = ["abstract", "align", "align*", "algorithm", "algorithmic", "center", "description", "enumerate", "equation", "equation*", "figure", "figure*",
  "flushleft", "flushright", "gather", "itemize", "lemma", "minipage", "multline", "proof", "quote", "subfigure", "table", "table*", "tabular", "tabularx",
  "theorem", "definition", "verbatim", "wrapfigure", "split", "cases"];
const CMDS = ["cite", "citep", "citet", "ref", "eqref", "autoref", "cref", "label", "section", "subsection", "subsubsection", "paragraph", "textbf", "textit",
  "emph", "texttt", "textsc", "underline", "footnote", "caption", "includegraphics", "begin", "end", "item", "url", "href", "frac", "mathbf", "mathrm",
  "mathcal", "mathbb", "left", "right", "cdot", "times", "approx", "leq", "geq", "sum", "prod", "int", "infty", "alpha", "beta", "gamma", "delta", "lambda",
  "sigma", "theta", "mu", "epsilon", "hline", "toprule", "midrule", "bottomrule", "centering", "vspace", "hspace", "noindent", "linewidth", "textwidth",
  "columnwidth", "input", "todo", "small", "footnotesize", "resizebox", "multicolumn", "multirow", "newcommand"];
const ARG_CMDS = new Set(["cite", "citep", "citet", "ref", "eqref", "autoref", "cref", "label", "section", "subsection", "subsubsection", "paragraph", "textbf",
  "textit", "emph", "texttt", "textsc", "underline", "footnote", "caption", "includegraphics", "url", "mathbf", "mathrm", "mathcal", "mathbb", "input", "todo", "begin", "end"]);
function userMacros() {
  const s = new Set();
  for (const p of texFiles()) { const re = /\\(?:re)?newcommand\*?\{?\\([a-zA-Z@]+)|\\def\\([a-zA-Z@]+)/g, t = files.get(p).doc.getValue(); let m; while ((m = re.exec(t))) s.add(m[1] || m[2]); }
  return [...s];
}
function usedEnvs() {
  const s = new Set();
  for (const p of texFiles()) { const re = /\\begin\{([^}]+)\}/g, t = files.get(p).doc.getValue(); let m; while ((m = re.exec(t))) s.add(m[1]); }
  return s;
}

/* ---------------- completion ---------------- */
const fuzzyHas = (q, s) => { q = q.toLowerCase(); s = s.toLowerCase(); if (s.includes(q)) return true; let i = 0; for (const c of s) if (c === q[i]) i++; return i === q.length; };
const CITE_RE = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)$/;
const REF_RE = /\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref|vref)\{([^}]*)$/;
const ENV_RE = /\\(begin|end)\{([^}]*)$/;
function texHint(cm) {
  if (MD.on) return null;   // these complete LaTeX
  const cur = cm.getCursor(), line = cm.getLine(cur.line), before = line.slice(0, cur.ch);
  const restLen = (line.slice(cur.ch).match(/^[\w:.\-/*]*/) || [""])[0].length, to = { line: cur.line, ch: cur.ch + restLen };
  const row = (k, d) => (el) => { el.innerHTML = `<span class="hk">${esc(k)}</span>${d ? `<span class="hd">${esc(d)}</span>` : ""}`; };
  let m;
  if ((m = before.match(CITE_RE))) {
    const part = m[1].split(",").pop().replace(/^\s+/, ""), from = { line: cur.line, ch: cur.ch - part.length };
    const list = bibEntries().filter(e => !part || fuzzyHas(part, `${e.key} ${e.title} ${e.author} ${e.year}`)).slice(0, 60)
      .map(e => ({ text: e.key, render: row(e.key, [e.author, e.year, e.title].filter(Boolean).join(" · ")) }));
    return list.length ? { list, from, to } : null;
  }
  if ((m = before.match(REF_RE))) {
    const part = m[1], from = { line: cur.line, ch: cur.ch - part.length };
    const list = labels().filter(l => !part || fuzzyHas(part, l.key + " " + l.desc)).slice(0, 60).map(l => ({ text: l.key, render: row(l.key, `${l.desc} — ${base(l.file)}:${l.line}`) }));
    return list.length ? { list, from, to } : null;
  }
  if ((m = before.match(ENV_RE))) {
    const isBegin = m[1] === "begin", part = m[2], from = { line: cur.line, ch: cur.ch - part.length };
    let names = [...new Set([...usedEnvs(), ...ENVS])];
    if (!isBegin) {   // the innermost environment still open comes first
      const text = cm.getRange({ line: 0, ch: 0 }, cur), stack = [], re = /\\(begin|end)\{([^}]+)\}/g; let x;
      while ((x = re.exec(text))) x[1] === "begin" ? stack.push(x[2]) : stack.lastIndexOf(x[2]) >= 0 && stack.splice(stack.lastIndexOf(x[2]), 1);
      const open = stack.reverse(); names = [...new Set([...open, ...names])];
    }
    const list = names.filter(n => !part || fuzzyHas(part, n)).slice(0, 40).map(n => ({
      text: n, render: row(n, isBegin ? "insert \\begin…\\end" : ""),
      hint: (cm2, data) => {
        const close = cm2.getLine(data.to.line).charAt(data.to.ch) === "}" ? 1 : 0;
        if (!isBegin) return cm2.replaceRange(n + "}", data.from, { line: data.to.line, ch: data.to.ch + close });
        const indent = (cm2.getLine(cur.line).match(/^\s*/) || [""])[0];
        cm2.replaceRange(`${n}}\n${indent}  \n${indent}\\end{${n}}`, data.from, { line: data.to.line, ch: data.to.ch + close });
        cm2.setCursor({ line: data.from.line + 1, ch: indent.length + 2 });
      },
    }));
    return list.length ? { list, from, to } : null;
  }
  if ((m = before.match(/\\([a-zA-Z]+)$/))) {
    const part = m[1], from = { line: cur.line, ch: cur.ch - part.length };
    const names = [...new Set([...userMacros(), ...CMDS])].filter(n => n.startsWith(part) && n !== part).slice(0, 40);
    const list = names.map(n => ({ text: n, render: row("\\" + n, ARG_CMDS.has(n) ? "{…}" : ""),
      hint: (cm2, data) => { if (ARG_CMDS.has(n)) { cm2.replaceRange(n + "{}", data.from, data.to); cm2.setCursor({ line: data.from.line, ch: data.from.ch + n.length + 1 }); if (n !== "label") setTimeout(() => cm2.showHint(HINT_OPTS), 0); } else cm2.replaceRange(n, data.from, data.to); } }));
    return list.length ? { list, from, to } : null;
  }
  return null;
}
const HINT_OPTS = { hint: texHint, completeSingle: false, closeCharacters: /[\s()\[\]{};>]/ };
ed.on("inputRead", (cm, ch) => {
  if (ch.origin !== "+input" || MD.on) return;
  setTimeout(() => {   // after show-hint has handled the same input (it may have just closed its list)
    if (cm.state.completionActive) return;
    const cur = cm.getCursor(), before = cm.getLine(cur.line).slice(0, cur.ch);
    if (CITE_RE.test(before) || REF_RE.test(before) || ENV_RE.test(before) || /\\[a-zA-Z]{2,}$/.test(before)) cm.showHint(HINT_OPTS);
  }, 0);
});

/* ---------------- spell check ---------------- */
const SP = { on: store.get("spell", true), good: new Set(store.get("dict", [])), bad: new Set(), pending: new Set(), asked: new Set(), worker: null, ready: false, math: new Set(), sugg: new Map() };
const SKIP_ARGS = /^\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite|ref|eqref|autoref|cref|Cref|pageref|label|begin|end|usepackage|RequirePackage|documentclass|includegraphics|input|include|bibliography|bibliographystyle|url|href|newcommand|renewcommand|def|color|textcolor|hspace|vspace|setlength|addtolength|pagestyle|thispagestyle|captionsetup|newenvironment|definecolor|hypersetup|graphicspath|multicolumn|multirow|resizebox|scalebox|tikz|draw|node|path|fill|cline|cmidrule)\*?$/;
const spellOverlay = {
  token(stream) {
    if (SP.math.has(stream.lineOracle && stream.lineOracle.line)) { stream.skipToEnd(); return null; }
    // Markdown: links, inline code, link targets and HTML tags are not prose
    if (MD.on && stream.match(/^(?:https?:\/\/|www\.)[^\s)>\]]+|^`[^`]*`|^\]\([^)]*\)|^<[^>\s][^>]*>/)) return null;
    if (stream.match(/^\\[a-zA-Z@]+\*?/)) {
      if (SKIP_ARGS.test(stream.current())) {   // skip the [..] and {..} arguments that follow (labels, keys, paths, specs)
        for (;;) {
          stream.eatSpace();
          const open = stream.peek(); if (open !== "{" && open !== "[") break;
          const close = open === "{" ? "}" : "]"; let depth = 0;
          while (!stream.eol()) { const c = stream.next(); if (c === open) depth++; else if (c === close && --depth === 0) break; }
          if (stream.eol()) break;
        }
      }
      return null;
    }
    if (stream.match(/^\\./)) return null;
    const c = stream.peek();
    if (c === "%" && !MD.on) { stream.skipToEnd(); return null; }
    if (c === "$") { stream.next(); stream.eat("$"); while (!stream.eol() && stream.next() !== "$"); stream.eat("$"); return null; }
    if (stream.match(/^[A-Za-zÀ-ɏ]+(?:['’][A-Za-z]+)*/)) {
      const w = stream.current().replace(/['’]s$/, "");
      if (w.length < 3 || /^[A-Z]+s?$/.test(w) || /[a-z][A-Z]/.test(w) || SP.good.has(w) || SP.good.has(w.toLowerCase())) return null;
      if (SP.bad.has(w)) return "spell-error";
      if (!SP.asked.has(w)) { SP.pending.add(w); flushSpell(); }
      return null;
    }
    stream.next();
    return null;
  },
};
let spellT, spellRefreshT;
function flushSpell() { clearTimeout(spellT); spellT = setTimeout(() => { if (!SP.worker || !SP.pending.size) return; const ws = [...SP.pending]; ws.forEach(w => SP.asked.add(w)); SP.pending.clear(); SP.worker.postMessage({ check: ws }); }, 120); }
function startSpell() {
  try { SP.worker = new Worker("/static/spell-worker.js"); } catch (e) { console.warn("spell worker", e); return; }
  SP.worker.onmessage = e => {
    const m = e.data;
    if (m.ready) { SP.ready = true; flushSpell(); }
    if (m.error) console.warn("spell:", m.error);
    if (m.checked) { let any = false; for (const [w, ok] of m.checked) if (!ok) { SP.bad.add(w); any = true; } if (any) refreshSpellSoon(); }
    if (m.suggest) { const r = SP.sugg.get(m.suggest); if (r) { r(m.list); SP.sugg.delete(m.suggest); } }
  };
  if (SP.on) ed.addOverlay(spellOverlay);
}
function refreshSpellSoon() { clearTimeout(spellRefreshT); spellRefreshT = setTimeout(refreshSpell, 200); }
function mathLines() {   // lines inside display-math environments; the overlay skips them
  if (MD.on) return mdSkipLines();
  const s = new Set(); let inMath = 0;
  ed.eachLine(lh => {
    const t = lh.text.replace(/(^|[^\\])%.*$/, "$1"), n = ed.getLineNumber(lh);
    const opens = (t.match(/\\begin\{(equation|align|gather|multline|eqnarray|math|displaymath|tikzpicture|verbatim|lstlisting)\*?\}|\\\[/g) || []).length;
    const closes = (t.match(/\\end\{(equation|align|gather|multline|eqnarray|math|displaymath|tikzpicture|verbatim|lstlisting)\*?\}|\\\]/g) || []).length;
    if (inMath || opens) s.add(n);
    inMath = Math.max(0, inMath + opens - closes);
  });
  return s;
}
function refreshSpell() {
  if (!SP.worker) return;
  ed.removeOverlay(spellOverlay);
  if (!SP.on || /\.(bib|sty|cls)$/.test(active || "")) return;
  SP.math = mathLines();
  ed.addOverlay(spellOverlay);
}
let mathT;
ed.on("changes", () => { clearTimeout(mathT); mathT = setTimeout(() => { const m = mathLines(); if (!sameArr([...m], [...SP.math])) { SP.math = m; refreshSpell(); } }, 600); });
function setSpell(on) { SP.on = on; store.set("spell", on); $("#spellbtn").textContent = on ? "Spelling on" : "Spelling off"; $("#spellbtn").classList.toggle("off", !on); refreshSpell(); }
$("#spellbtn").onclick = () => setSpell(!SP.on);
function suggest(w) { return new Promise(res => { SP.sugg.set(w, res); SP.worker.postMessage({ suggest: w }); setTimeout(() => { if (SP.sugg.get(w) === res) { SP.sugg.delete(w); res([]); } }, 4000); }); }
ed.getWrapperElement().addEventListener("contextmenu", async e => {
  const pos = ed.coordsChar({ left: e.clientX, top: e.clientY }, "window"), r = ed.findWordAt(pos);
  const word = ed.getRange(r.anchor, r.head).replace(/['’]s$/, "");
  const items = [];
  if (SP.on && SP.bad.has(word)) {
    e.preventDefault();
    const at = [e.clientX, e.clientY], replace = s => ed.replaceRange(s, r.anchor, { line: r.anchor.line, ch: r.anchor.ch + word.length });
    const tail = [{ label: `Add “${word}” to the dictionary`, run: () => { SP.good.add(word); store.set("dict", [...SP.good]); refreshSpell(); } },
      { label: "Ignore for now", run: () => { SP.good.add(word); refreshSpell(); } }];
    showMenu(...at, [{ label: "Looking for suggestions…", cls: "muted" }, "-", ...tail]);
    const list = await suggest(word);
    if ($("#menu").style.display !== "block") return;
    showMenu(...at, [...(list.length ? list.map(s => ({ label: s, cls: "sugg", run: () => replace(s) })) : [{ label: "No suggestions", cls: "muted" }]), "-", ...tail]);
    return;
  }
  e.preventDefault();                       // our own small menu; copy/paste stay on the keyboard
  if (!ed.somethingSelected()) ed.setCursor(pos);
  const sel = ed.getSelection();
  if (sel) items.push({ label: "Copy", run: () => navigator.clipboard.writeText(sel).catch(() => toast("Use ⌘C to copy")) }, "-");
  items.push({ label: MD.on ? "Show in the preview (⌘↩)" : "Show in the PDF (⌘↩)", run: () => toPdf() });
  const link = linkAt(pos); if (link) items.push("-", { label: link.label, run: link.go });
  showMenu(e.clientX, e.clientY, items);
});

/* ---------------- hover cards and ⌘-click on \cite, \ref, \input ---------------- */
function linkAt(pos) {
  const line = ed.getLine(pos.line), re = /\\([a-zA-Z]*cite[a-zA-Z]*|nocite|ref|eqref|autoref|cref|Cref|pageref|input|include|includegraphics)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)\}/g; let m;
  while ((m = re.exec(line))) {
    const start = m.index, argStart = m.index + m[0].length - 1 - m[2].length, end = m.index + m[0].length;
    if (pos.ch < start || pos.ch > end) continue;
    let key = m[2].trim(), off = argStart;
    if (/cite/.test(m[1])) for (const k of m[2].split(",")) { if (pos.ch >= off && pos.ch <= off + k.length) { key = k.trim(); break; } off += k.length + 1; }
    if (/cite/.test(m[1]) && pos.ch < argStart) key = m[2].split(",")[0].trim();
    const kind = /cite/.test(m[1]) ? "cite" : /input|include$/.test(m[1]) ? "input" : m[1] === "includegraphics" ? "graphic" : "ref";
    if (kind === "cite") { const e = bibEntries().find(b => b.key === key); return { kind, key, e, label: e ? `Open ${key} in ${base(e.file)}` : `${key} is not in any .bib file`, go: () => e && openFile(e.file, e.line) }; }
    if (kind === "ref") { const l = labels().find(b => b.key === key); return { kind, key, l, label: l ? `Go to \\label{${key}}` : `No \\label{${key}}`, go: () => l && openFile(l.file, l.line) }; }
    if (kind === "input") { const p = /\.tex$/.test(key) ? key : key + ".tex", have = p in sources; return { kind, key, p, have, label: have ? `Open ${p}` : `${p} not found`, go: () => have && openFile(p) }; }
    return null;
  }
  return null;
}
let tipT;
const tip = $("#tip"), hideTip = () => { tip.style.display = "none"; };
ed.getWrapperElement().addEventListener("mousemove", e => {
  clearTimeout(tipT); if (tip.style.display === "block") hideTip();
  if (e.buttons) return;
  tipT = setTimeout(() => {
    const pos = ed.coordsChar({ left: e.clientX, top: e.clientY }, "window"), cc = ed.charCoords(pos, "window");
    if (Math.abs(cc.left - e.clientX) > 14 || e.clientY < cc.top - 2 || e.clientY > cc.bottom + 2) return;
    const L = linkAt(pos); if (!L) return;
    let h = "";
    if (L.kind === "cite") h = L.e ? `<b>${esc(L.e.title || L.key)}</b><span>${esc([L.e.author, L.e.year].filter(Boolean).join(" · "))}</span><span>${esc(L.key)} — ⌘-click to open</span>` : `<b>${esc(L.key)}</b><span style="color:var(--err)">Not in any .bib file</span>`;
    else if (L.kind === "ref") h = L.l ? `<b>${esc(L.l.desc)}</b><span>${esc(L.l.file)}:${L.l.line} — ⌘-click to go there</span>` : `<b>${esc(L.key)}</b><span style="color:var(--err)">No \\label{${esc(L.key)}} in the project</span>`;
    else if (L.kind === "input") h = `<b>${esc(L.p)}</b><span>${L.have ? "⌘-click to open" : "File not found"}</span>`;
    if (!h) return;
    tip.innerHTML = h; tip.style.display = "block";
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.min(e.clientX + 8, innerWidth - r.width - 8) + "px";
    tip.style.top = (cc.bottom + 6 + r.height > innerHeight ? cc.top - r.height - 6 : cc.bottom + 6) + "px";
  }, 300);
});
ed.getWrapperElement().addEventListener("mouseleave", () => { clearTimeout(tipT); hideTip(); });
ed.on("keydown", hideTip); ed.on("scroll", hideTip);
ed.on("mousedown", (cm, e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  const L = linkAt(cm.coordsChar({ left: e.clientX, top: e.clientY }, "window"));
  if (L && (L.e || L.l || L.have)) { e.preventDefault(); hideTip(); L.go(); }
});

/* ---------------- outline ---------------- */
let outline = [];
const cleanTex = s => s.replace(/\\(label|cite[a-z]*|ref)\{[^}]*\}/g, "").replace(/\\[a-zA-Z]+\*?/g, "").replace(/[{}~]/g, " ").replace(/\s+/g, " ").trim();
function buildOutline() {
  if (MD.on) return mdOutline();   // the headings of the open Markdown file
  const out = [], seen = new Set();
  const walk = p => {
    if (seen.has(p) || !files.has(p)) return; seen.add(p);
    const L = files.get(p).doc.getValue().split("\n"); let env = null;
    L.forEach((raw, i) => {
      const t = raw.replace(/(^|[^\\])%.*$/, "$1");
      const inc = t.match(/\\(?:input|include|subfile)\{([^}]+)\}/); if (inc) walk(/\.tex$/.test(inc[1]) ? inc[1] : inc[1] + ".tex");
      const s = t.match(/\\(part|chapter|section|subsection|subsubsection|paragraph)(\*?)\{([^}]*)\}/);
      if (s) out.push({ kind: "sec", level: { part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4 }[s[1]], title: s[3], star: !!s[2], file: p, line: i + 1 });
      const b = t.match(/\\begin\{(figure|table)\*?\}/); if (b) env = { kind: b[1] === "figure" ? "fig" : "table", file: p, line: i + 1, title: "" };
      const c = env && t.match(/\\caption(?:\[[^\]]*\])?\{(.*)/); if (c && !env.title) env.title = c[1].replace(/\}\s*$/, "");
      if (env && /\\end\{(figure|table)\*?\}/.test(t)) { out.push({ ...env, level: 9, title: cleanTex(env.title) || "(no caption)" }); env = null; }
    });
  };
  walk(mainFile);
  return out;
}
let outlineT;
function scheduleOutline() { clearTimeout(outlineT); outlineT = setTimeout(() => { outline = buildOutline(); renderOutline(); }, 600); }
function renderOutline() {
  const v = $("#v-outline"); if (!v || v.hidden) return;
  if (!outline.length) outline = buildOutline();
  let secNo = [0, 0, 0, 0, 0], figNo = 0, tabNo = 0;
  v.innerHTML = `<div class="vh">OUTLINE${MD.on ? "" : `<span class="act"><button class="btn small" id="olfig" title="Show or hide figures and tables">${store.get("olfig", true) ? "Hide figures" : "Show figures"}</button></span>`}</div>` +
    (outline.length ? outline.map((o, i) => {
      if (o.kind === "sec") {
        let num = "";
        if (!o.star && o.level >= 1 && o.level <= 3) { secNo[o.level]++; for (let k = o.level + 1; k < 5; k++) secNo[k] = 0; num = secNo.slice(1, o.level + 1).join(".") + " "; }
        return `<div class="row ol" data-i="${i}" style="--d:${Math.max(0, o.level - 1)}" title="${esc(o.file)}:${o.line}"><span>${esc(num)}${esc(o.plain ? o.title : cleanTex(o.title))}</span></div>`;
      }
      if (!store.get("olfig", true)) return "";
      const n = o.kind === "fig" ? ++figNo : ++tabNo;
      return `<div class="row ol ol-cap" data-i="${i}" style="--d:${Math.max(0, (outline.slice(0, i).reverse().find(x => x.kind === "sec") || { level: 1 }).level)}" title="${esc(o.title)}">${icon(o.kind === "fig" ? "fig" : "table")}<span>${o.kind === "fig" ? "Fig." : "Table"} ${n}: ${esc(o.title)}</span></div>`;
    }).join("") : `<div class="empty">${MD.on ? "No headings yet." : "No \\section commands yet."}</div>`);
  markOutline();
}
function markOutline() {
  const v = $("#v-outline"); if (!v || v.hidden || !outline.length) return;
  const cur = ed.getCursor().line + 1; let best = -1;
  outline.forEach((o, i) => { if (o.kind === "sec" && o.file === active && o.line <= cur) best = i; });
  if (best < 0) { const idx = outline.findIndex(o => o.file === active); if (idx > 0) best = outline.slice(0, idx).map(o => o.kind).lastIndexOf("sec"); }
  v.querySelectorAll(".row.ol").forEach(r => r.classList.toggle("on", +r.dataset.i === best));
}
$("#v-outline").addEventListener("click", async e => {
  if (e.target.id === "olfig") { store.set("olfig", !store.get("olfig", true)); renderOutline(); return; }
  const r = e.target.closest(".row.ol"); if (!r) return;
  const o = outline[+r.dataset.i];
  await openFile(o.file, o.line);
  if (MD.on) return mdShowLine(o.line, true);
  if (!isDirty(files.get(o.file))) { const b = (await syncBoxes(o.file, o.line))[0]; if (b) scrollToPdf(b.Page, b.v - b.H - 20); }
});
