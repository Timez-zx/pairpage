// History: the paper's git log, read only. A commit is the unit: pick one (the newest, until you pick), your last pull,
// or "To now" on a commit, and each picked commit opens under its row with its own changes, by section. Only the picked
// commits' changes are marked on the PDF, in each author's color; each opens as a before/after card.
const HI = { data: null, sel: null, diffs: new Map(), items: [], marks: [], cur: null, card: null, cleared: false, folded: new Set() };
const WHO = ["#2f6fde", "#d97706", "#8250df", "#c2417a", "#0e7490", "#8a6d3b"];   // never green or red: those are Claude's edits and the diff
const whoColor = name => { const a = (HI.data && HI.data.authors) || [], i = a.indexOf(name); return name ? WHO[(i < 0 ? a.length : i) % WHO.length] : "var(--faint)"; };
const wdot = name => `<span class="wdot" style="--who:${whoColor(name)}"></span>`;
const histOn = () => !$("#v-history").hidden && !!HI.sel;
const commitOf = h => HI.data && HI.data.commits.find(c => c.hash === h);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
function ago(t) {
  const s = Date.now() / 1000 - t;
  if (s < 60) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  if (s < 2 * 86400) return "yesterday";
  if (s < 7 * 86400) return Math.floor(s / 86400) + " days ago";
  return new Date(t * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
}

/* ---------------- sections: "§4.1.2 Title", numbered as the PDF numbers them ---------------- */
function secIndex() {
  const map = new Map(), n = [0, 0, 0, 0, 0], order = new Map();
  for (const o of buildOutline()) {
    if (!order.has(o.file)) order.set(o.file, order.size);
    if (o.kind !== "sec") continue;
    let num = "";
    if (!o.star && o.level >= 1 && o.level <= 3) { n[o.level]++; for (let k = o.level + 1; k < 5; k++) n[k] = 0; num = n.slice(1, o.level + 1).join("."); }
    const k = cleanTex(o.title); if (!map.has(k)) map.set(k, num);
  }
  return { map, order };
}
const texPlain = s => s ? texRuns(s).map(r => r.t).join("").replace(/\s+/g, " ").trim() : "";
const secLabel = (title, idx) => { const t = cleanTex(title), num = idx.map.get(t); return num ? `§${num} ${t}` : t; };
function headingIn(line) {   // the title of a \section-like command on this line, or null
  const t = line.replace(/(^|[^\\])%.*$/, "$1"), m = t.match(/\\(?:section|subsection|subsubsection|paragraph)\*?\{/); if (!m) return null;
  let d = 1, i = m.index + m[0].length;
  for (let j = i; j < t.length; j++) { d += t[j] === "{" ? 1 : t[j] === "}" ? -1 : 0; if (!d) return t.slice(i, j); }
  return t.slice(i);
}
function sectionAt(lines, at) { for (let i = Math.min(at, lines.length - 1); i >= 0; i--) { const h = headingIn(lines[i]); if (h != null) return h; } return null; }

/* ---------------- the list: commits, each picked one opened under its row ---------------- */
async function loadHistory(quiet) {
  let changed = true;
  try {
    const d = await (await api("/history")).json();
    changed = !HI.data || d.head !== HI.data.head || JSON.stringify(d.pull) !== JSON.stringify(HI.data.pull);
    if (changed) HI.data = d;
  } catch { if (!quiet) HI.data = { repo: false, error: true }; }
  // nothing picked (or the newest was picked for you and a newer one came in): the newest commit
  const top = HI.data && HI.data.repo && HI.data.commits[0], s = HI.sel;
  if (top && !$("#v-history").hidden && (s ? s.auto && s.commits[0] !== top.hash : !HI.cleared)) return selectHistory({ kind: "one", commits: [top.hash], auto: true });
  if (changed) renderHistory();
}
setInterval(() => { if (!$("#v-history").hidden && HI.data && HI.data.repo) loadHistory(true); }, 20000);

function renderHistory() {
  const v = $("#v-history"); if (!v || v.hidden) return;
  const d = HI.data;
  if (!d) { v.innerHTML = `<div class="vh">HISTORY</div><div class="empty">Loading…</div>`; return; }
  if (!d.repo) { v.innerHTML = `<div class="vh">HISTORY</div><div class="empty">${d.error ? "Could not read the history." : "This paper is not in a git repository, so there is no history to show."}</div>`; return; }
  const idx = secIndex(), pull = d.pull, inPull = new Set(pull ? pull.hashes : []), s = HI.sel, picked = new Set(s ? s.commits : []);
  let html = `<div class="vh">HISTORY<span class="act"><button class="ib" data-a="reload" title="Refresh">${icon("refresh")}</button></span></div>`;
  if (pull && pull.hashes.length) {
    const by = {}; for (const c of d.commits) if (inPull.has(c.hash)) by[c.author] = (by[c.author] || 0) + 1;
    html += `<div class="hpull ${s && s.kind === "pull" ? "sel" : ""}" data-pull="1" title="Open every commit your last pull brought in">
      <div class="t">Your last pull <span class="m">· ${ago(pull.time)}</span></div>
      <div class="m">${plural(pull.hashes.length, "commit")} · ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${wdot(a)}${esc(a)} ${n}`).join(" ")}</div></div>`;
  }
  let sep = false;
  d.commits.forEach((c, i) => {
    if (pull && !sep && i > 0 && inPull.has(d.commits[i - 1].hash) && !inPull.has(c.hash)) { sep = true; html += `<div class="hsep">before your last pull</div>`; }
    const secs = c.heads.map(([, t]) => secLabel(t, idx)).filter((t, k, a) => t && a.indexOf(t) === k);
    const where = secs.length ? secs.slice(0, 2).join(", ") + (secs.length > 2 ? ` +${secs.length - 2}` : "") : c.files.map(base).join(", ");
    const on = picked.has(c.hash), since = s && s.kind === "since" && s.anchor === c.hash;
    html += `<div class="hc ${on ? "sel" : ""}" data-c="${c.hash}">${wdot(c.author)}<div class="body"><div class="t">${esc(c.subject || "(no message)")}</div>
      <div class="m"><b>${esc(c.author)}</b> · ${ago(c.time)} · <span class="n-add">+${c.add}</span> <span class="n-del">−${c.del}</span></div>
      <div class="m">${esc(where)}</div></div>
      <button class="btn small since ${since ? "on" : ""}" data-since="${c.hash}" title="Open this commit and every newer one">To now</button></div>`;
    if (on) html += commitChanges(c.hash);
  });
  if (!d.commits.length) html += `<div class="empty">No commits have touched the paper's sources yet.</div>`;
  v.innerHTML = html;
}
// one picked commit's changes, by section
function commitChanges(hash) {
  const its = HI.items.filter(x => x.commit.hash === hash), d = HI.diffs.get(hash), c = commitOf(hash);
  let h = `<div class="hx" data-x="${hash}" style="--who:${whoColor(c && c.author)}">`;
  if (d === null) h += `<div class="empty">Could not load this commit.</div>`;
  else if (!d) h += `<div class="empty">Loading changes…</div>`;
  else if (!its.length) h += `<div class="empty">No text changed in the paper's sources.</div>`;
  else if (HI.folded.has(hash)) h += `<div class="hcount">${plural(its.length, "change")} · click the commit to show them</div>`;
  else {
    h += `<div class="hcount">${plural(its.length, "change")}<span class="hleg" title="How the PDF shows the words"><u class="add">added</u><s>removed</s></span></div>`;
    let last = null;
    for (const it of its) {
      const g = it.path + "\u0000" + it.sec;
      if (g !== last) { last = g; h += `<div class="row ol-cap hgrp" style="--d:0" title="${esc(it.path)}"><span>${esc(it.sec)}</span></div>`; }
      // as the reader sees it; a change only to comments or markup shows its source instead
      let o = texPlain(it.old), n = texPlain(it.now);
      if (it.src) { o = it.old.replace(/\s+/g, " ").trim(); n = it.now.replace(/\s+/g, " ").trim(); }
      const sum = !o ? `<ins>${esc(n.slice(0, 160))}</ins>` : !n ? `<del>${esc(o.slice(0, 160))}</del>` : summaryDiff(o, n);
      h += `<div class="item ${it === HI.cur ? "on" : ""}" data-i="${it.id}"><div class="body"><div class="t dwt${it.src ? " src" : ""}">${sum}</div>
        <div class="m">${esc(base(it.path))}:${(it.cur ? it.cur.a : it.n0) + 1}${it.src ? " · source only" : ""}${it.cur && it.cur.stale ? " · changed later" : ""}</div></div></div>`;
    }
  }
  return h + `</div>`;
}

/* ---------------- picking: one commit, the last pull, or a commit and every newer one ---------------- */
const sameSel = (a, b) => !!a && !!b && a.kind === b.kind && a.commits.join() === b.commits.join();
async function selectHistory(sel, opts = {}) {
  HI.sel = sel; HI.items = []; HI.marks = []; HI.cur = null; HI.cleared = false; HI.folded.clear(); HI.force = false;
  closeHistCard(); renderHistory(); drawHistMarks(); renderHistNav(); syncHistPdf();
  const row = $(sel.kind === "pull" ? "#v-history .hpull" : `#v-history [data-c="${sel.anchor || sel.commits[0]}"]`); if (row && !sel.auto) row.scrollIntoView({ block: "nearest" });
  await Promise.all(sel.commits.filter(h => !HI.diffs.get(h)).map(async h => {
    try { const r = await api(`/history/diff?commit=${h}`); HI.diffs.set(h, r.ok ? await r.json() : null); } catch { HI.diffs.set(h, null); }
  }));
  for (let k = 0; k < 50 && !files.has(mainFile); k++) await new Promise(r => setTimeout(r, 200));   // at startup: the sources are still loading
  if (HI.sel !== sel) return;
  HI.items = sel.commits.flatMap(h => HI.diffs.get(h) ? histItems(HI.diffs.get(h), commitOf(h)) : []);
  HI.items.forEach((it, i) => it.id = i + 1);
  remapHist();
  renderHistory(); renderHistNav(); computeHistMarks();
  if (opts.first && HI.items.length) focusHist(HI.items[0]);   // you picked it: show its first change
}
function pick(sel) { if (!sameSel(HI.sel, sel)) selectHistory(sel, { first: true }); }
function clearHistory() {
  if (!HI.sel) return;
  HI.sel = HI.cur = null; HI.items = []; HI.marks = []; HI.cleared = true;   // until you leave History, nothing is picked for you again
  closeHistCard(); drawHistMarks(); renderHistNav(); renderHistory(); syncHistPdf();
}

// the line hunks of one commit, each with its section and its place in the open file
function histItems(d, commit) {
  const idx = secIndex(), items = [];
  commit = commit || d.commits[0];
  for (const f of d.files) {
    const A = f.old ? f.old.split("\n") : [], B = f.new ? f.new.split("\n") : [];
    for (const k of hunksOf(A, B)) {
      const old = A.slice(k.o0, k.o1).join("\n"), now = B.slice(k.n0, k.n1).join("\n");
      if (old.trim() === now.trim()) continue;   // only blank lines changed
      const sec = sectionAt(B.length ? B : A, B.length ? k.n0 : k.o0);
      items.push({ path: f.path, B, n0: k.n0, n1: k.n1, old, now, src: texPlain(old) === texPlain(now), commit, who: [commit.author],
        sec: sec != null ? secLabel(sec, idx) : base(f.path), fileOrder: idx.order.has(f.path) ? idx.order.get(f.path) : 1e6, cur: null, marks: [], mv: -1 });
    }
  }
  return items.sort((a, b) => a.fileOrder - b.fileOrder || a.path.localeCompare(b.path) || a.n0 - b.n0);
}
// where each change is in the open file now (the file may have moved on since, or hold unsaved edits)
function remapHist(items = HI.items) {
  const maps = new Map();
  for (const it of items) {
    const f = files.get(it.path); if (!f) { it.cur = null; continue; }
    const key = it.commit.hash + ":" + it.path;
    if (!maps.has(key)) {
      const C = docLines(f.doc), m = new Int32Array(it.B.length).fill(-1);
      for (const op of diffOps(it.B, C, 3000)) if (op[0] === "=") m[op[1]] = op[2];
      maps.set(key, { m, n: C.length });
    }
    const { m, n } = maps.get(key), got = [];
    for (let j = it.n0; j < it.n1; j++) if (m[j] >= 0) got.push(m[j]);
    if (got.length) { it.cur = { a: Math.min(...got), b: Math.max(...got) + 1, stale: got.length < it.n1 - it.n0 }; continue; }
    let j = it.n0 - 1; while (j >= 0 && m[j] < 0) j--;
    const at = Math.min(j >= 0 ? m[j] + 1 : 0, n - 1);
    it.cur = { a: at, b: at, stale: it.n1 > it.n0, gone: it.n1 > it.n0 };   // gone: none of its lines are left
  }
}

$("#v-history").addEventListener("click", e => {
  if (e.target.closest("[data-a]")) { HI.data = null; renderHistory(); loadHistory(); return; }
  const i = e.target.closest("[data-i]"); if (i) { const it = HI.items.find(x => x.id === +i.dataset.i); if (it) focusHist(it); return; }
  const d = HI.data, s = HI.sel, since = e.target.closest("[data-since]");
  if (since) { const k = d.commits.findIndex(x => x.hash === since.dataset.since); return pick({ kind: "since", anchor: since.dataset.since, commits: d.commits.slice(0, k + 1).map(x => x.hash) }); }
  if (e.target.closest("[data-pull]")) return pick({ kind: "pull", commits: d.pull.hashes.slice() });
  const c = e.target.closest("[data-c]"); if (!c) return;
  const h = c.dataset.c;
  if (s && s.kind === "one" && s.commits[0] === h) { HI.folded.has(h) ? HI.folded.delete(h) : HI.folded.add(h); return renderHistory(); }   // the picked commit: fold or unfold its changes
  pick({ kind: "one", commits: [h] });
});
// with several commits open: point at one to light up its changes on the PDF
let hoverC = null;
function markSame(hash) {
  if (hash === hoverC) return; hoverC = hash;
  const ids = new Set(hash ? HI.items.filter(x => x.commit.hash === hash).map(x => x.id) : []);
  document.querySelectorAll(".hbar").forEach(e => e.classList.toggle("same", ids.has(+e.dataset.hi)));
}
$("#v-history").addEventListener("mouseover", e => {
  if (!HI.sel || HI.sel.commits.length < 2) return markSame(null);
  const x = e.target.closest("[data-x], .hc.sel");
  markSame(x ? x.dataset.x || x.dataset.c : null);
});
$("#v-history").addEventListener("mouseleave", () => markSame(null));

/* ---------------- on the PDF: a bar per change in its author's color, and a card ---------------- */
let histRun = 0;
// the change's lines that print something (not blank, not only a comment), at most 120 of them. When none is left
// (lines removed, or turned into comments), the line after the change, or the line before it when it ended a paragraph.
function markLines(it) {
  const f = files.get(it.path); if (!f || !it.cur || it.cur.gone || it.src) return [];
  const N = f.doc.lineCount(), ok = l => l >= 0 && l < N && !/^\s*(%.*)?$/.test(f.doc.getLine(l)), { a, b } = it.cur;
  const ls = []; for (let l = a; l < b; l++) if (ok(l)) ls.push(l);
  if (!ls.length) {
    const end = Math.max(a, b);
    if (ok(end)) return [end];
    if (ok(a - 1)) return [a - 1];
    for (let l = end; l < Math.min(N, end + 4); l++) if (ok(l)) return [l];
    return [];
  }
  return ls.length <= 120 ? ls : Array.from({ length: 120 }, (_, k) => ls[Math.round(k * (ls.length - 1) / 119)]);
}
// SyncTeX can tag a box with a line that did not write it: a \section ends the paragraph before it, so that paragraph's
// last lines come back tagged with the \section's line. Keep a box only if the PDF words in it share a word with the line
// (when the line has words to compare: a figure or a rule has none).
const noComment = s => s.split("\n").map(l => l.replace(/(^|[^\\])%.*$/, "$1")).join("\n");
function lineWords(line) {
  const t = toks(texPlain(noComment(line)));
  const long = t.filter(w => w.length >= 4);
  return new Set(long.length ? long : t.filter(w => w.length >= 2));
}
function boxWords(b) {   // indices of the PDF words inside a SyncTeX box
  const W = PV.words, r = PV.range[b.Page], out = []; if (!W || !r) return out;
  const x0 = b.h - 2, x1 = b.h + b.W + 2, y0 = b.v - b.H - 2, y1 = b.v + 3;
  for (let i = r[0]; i < r[1]; i++) {
    const w = W[i], cy = (w.y0 + w.y1) / 2, cx = (w.x0 + w.x1) / 2;
    if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) out.push(i);
  }
  return out;
}
const boxHas = (ws, want) => !want.size || !PV.words || ws.some(i => toks(PV.words[i].s).some(t => want.has(t)));

async function itemMarks(it) {
  if (it.mv === PV.version) return it.marks;
  const v = PV.version, out = [];
  const f = files.get(it.path), lines = markLines(it);
  if (PV.pdf) (await Promise.all(lines.map(l => syncBoxes(it.path, l + 1)))).forEach((bs, k) => {
    const want = lineWords(f.doc.getLine(lines[k]));
    for (const b of bs) { const p = PV.pages[b.Page - 1]; if (p && b.H < p.h * .5 && boxHas(boxWords(b), want)) out.push({ it, key: it.id, page: b.Page, x0: b.h, x1: b.h + b.W, y0: b.v - b.H, y1: b.v + 2 }); }
  });
  if (v === PV.version) { it.marks = out; it.mv = v; }
  return out;
}
async function computeHistMarks() {
  const run = ++histRun;
  if (!barsOn() || !PV.pdf) { HI.marks = []; drawHistMarks(); return; }
  remapHist();
  HI.items.forEach(it => it.mv = -1);
  const its = HI.items.slice();
  for (let i = 0; i < its.length; i += 4) {
    await Promise.all(its.slice(i, i + 4).map(itemMarks));
    if (run !== histRun) return;
    HI.marks = its.flatMap(x => x.mv === PV.version ? x.marks : []);
    drawHistMarks();
  }
  placeHistCard();
}
function drawHistMarks() {
  marginBars(HI.marks, "hist", 9, 30, b => {
    const e = document.createElement("div"), it = b.m.it;
    e.className = "hbar" + (HI.cur === it ? " cur" : "");
    e.dataset.hi = it.id; e.style.setProperty("--who", whoColor(it.who[0]));
    e.title = `${it.commit.author}: ${it.commit.subject}`;
    return e;
  });
}
function renderHistNav() {
  const on = histOn() && HI.items.length;
  $("#histnav").hidden = !on; if (!on) return;
  const i = HI.items.indexOf(HI.cur);
  $("#histlabel").textContent = (i >= 0 ? `${i + 1}/` : "") + `${HI.items.length} change${HI.items.length === 1 ? "" : "s"}`;
}
function stepHist(dir) {
  if (!HI.items.length) return;
  const i = HI.items.indexOf(HI.cur);
  focusHist(HI.items[i < 0 ? (dir > 0 ? 0 : HI.items.length - 1) : (i + dir + HI.items.length) % HI.items.length]);
}
$("#hprev").onclick = () => stepHist(-1);
$("#hnext").onclick = () => stepHist(1);
$("#hclose").onclick = () => clearHistory();
async function focusHist(it, opts = {}) {
  HI.cur = it;
  document.querySelectorAll("#v-history [data-i]").forEach(e => e.classList.toggle("on", +e.dataset.i === it.id));
  const row = $(`#v-history [data-i="${it.id}"]`); if (row) row.scrollIntoView({ block: "nearest" });
  document.querySelectorAll(".hbar").forEach(e => e.classList.toggle("cur", +e.dataset.hi === it.id));
  renderHistNav();
  if (it.cur && files.has(it.path) && !opts.noSource) openFile(it.path, it.cur.a + 1, { noFocus: true, noFlash: true });
  const w = diffWanted();
  if (w && HI.diffErr !== w.id) {   // the diff PDF shows it (once it is up: then diffShown comes back here)
    if (PV.shown !== w.id || PV.wordsOf !== w.id) return closeHistCard();
    const ls = diffLines(it);
    if (ls.length && !opts.noScroll) scrollToPdf(ls[0].page, ls[0].y0, ls[0].x0);
    flashPdf(ls);
    return openHistCard(it);
  }
  const ms = await itemMarks(it);
  if (HI.cur !== it) return;
  if (ms.length && !opts.noScroll) scrollToPdf(ms[0].page, Math.min(...ms.filter(m => m.page === ms[0].page).map(m => m.y0)), ms[0].x0);
  openHistCard(it);
}
function openHistCard(it) {
  if (typeof closeCard === "function") closeCard();   // one card at a time: Claude's suggestion card gives way
  if (!HI.card) {
    const e = el("div", "sugg hist");
    e.addEventListener("mousedown", ev => { if (ev.target.closest("button, a")) ev.preventDefault(); });
    e.addEventListener("click", ev => {
      const a = ev.target.closest("[data-a]"), c = HI.card; if (!a || !c) return;
      ({ prev: () => stepHist(-1), next: () => stepHist(1), close: closeHistCard,
         src: () => { if (c.it.cur && files.has(c.it.path)) openFile(c.it.path, c.it.cur.a + 1); } })[a.dataset.a]();
    });
    HI.card = { el: e };
  }
  HI.card.it = it;
  $("#diffbar").classList.add("carded");   // the card names the commit: the note above the PDF steps aside
  placeHistCard();
}
function closeHistCard() { if (HI.card) { HI.card.el.remove(); HI.card = null; } $("#diffbar").classList.remove("carded"); }
function placeHistCard() {   // under the change's lines on the PDF; at the top of the page in view when it is not in the PDF
  const c = HI.card; if (!c) return;
  const it = c.it; if (!HI.items.includes(it)) return closeHistCard();
  const ms = PV.shown ? (PV.wordsOf === PV.shown ? diffLines(it) : []) : it.mv === PV.version ? it.marks : [], s = PV.scale;
  let pg, x0, y0, y1;
  if (ms.length) { pg = ms[0].page; const on = ms.filter(m => m.page === pg); x0 = Math.min(...on.map(m => m.x0)); y0 = Math.min(...on.map(m => m.y0)); y1 = Math.max(...on.map(m => m.y1)); }
  else { pg = currentPage(); const p = PV.pages[pg - 1]; if (!p) return c.el.remove(); x0 = 30; y0 = y1 = Math.max(0, (viewer.scrollTop - p.box.offsetTop) / s) + 12; }
  const p = PV.pages[pg - 1]; if (!p) return c.el.remove();
  const i = HI.items.indexOf(it), who = it.commit.author, when = ago(it.commit.time);
  const mine = HI.items.filter(x => x.commit === it.commit);
  const note = it.src ? "Source only" : !ms.length ? (PV.shown ? "Not in this PDF" : it.cur ? "Not in the PDF" : "This file is gone now") : it.cur && it.cur.stale ? "Changed later" : "";
  c.el.innerHTML = `<div class="sh">${wdot(it.who[0])}<b>${esc(who)}</b><span class="grow">${esc(base(it.path))}:${(it.cur ? it.cur.a : it.n0) + 1}${when ? " · " + when : ""}</span>
    ${HI.items.length > 1 ? `<span class="pos">${i + 1}/${HI.items.length}</span><button class="ib" data-a="prev" title="Previous change">${icon("up")}</button><button class="ib" data-a="next" title="Next change">${icon("down")}</button>` : ""}
    <button class="ib" data-a="close" title="Close (Esc)">${icon("x")}</button></div>
    <div class="cmp">${compareBlocks(it.old, it.now, it.src)}</div>
    <div class="sf">${it.cur && files.has(it.path) ? `<a data-a="src">Show in source</a>` : ""}${note ? `<span class="note">${note}</span>` : ""}
      <span class="subj" title="${esc(it.commit ? it.commit.subject : "")}">${esc(it.commit ? it.commit.subject : "")}${mine.length > 1 ? ` · ${mine.indexOf(it) + 1} of ${mine.length} in this commit` : ""}</span></div>`;
  if (c.el.parentNode !== p.box) p.box.appendChild(c.el);
  c.el.style.width = CARD_W + "px";   // before measuring its height
  const left = Math.max(4, Math.min(x0 * s - 12, p.w * s - CARD_W - 4)), hgt = c.el.offsetHeight;
  let top = y1 * s + 8;
  if (top + hgt > p.h * s + 6 && y0 * s - hgt - 8 > 0) top = y0 * s - hgt - 8;
  Object.assign(c.el.style, { left: left + "px", top: top + "px", width: CARD_W + "px" });
}
pagesEl.addEventListener("click", e => {
  if (dragged || PV.tool || e.target.closest(".sugg")) return;
  const m = e.target.closest("[data-hi]"), it = m ? HI.items.find(x => x.id === +m.dataset.hi) : PV.shown && !readingShown() ? diffItemAt(e) : null;
  if (it) focusHist(it, { noScroll: true });
});

// ---- the diff PDF: the changes typeset into the paper by latexdiff (built by the server, once per range). It takes the
// paper's place while History shows something; when it cannot be built, bars on the paper show where the changes are.
HI.force = false; HI.diffErr = null; HI.diffMsg = "";
let diffRun = 0;
function diffWanted() {   // the range to typeset, or null: {from, to, id, label}
  if (!histOn() || HI.force || !HI.data) return null;
  const s = HI.sel, c = commitOf(s.anchor || s.commits[0]), name = c ? `“${c.subject || c.hash.slice(0, 7)}”` : "this commit";
  const r = s.kind === "pull" && HI.data.pull ? { from: HI.data.pull.before, to: HI.data.pull.after, label: "your last pull" }
    : s.kind === "since" ? { from: s.anchor + "^", to: s.commits[0], label: name + " and newer" }
    : { from: s.commits[0] + "^", to: s.commits[0], label: name };
  r.id = r.from + ".." + r.to;
  return r;
}
function barsOn() {   // the diff PDF could not be built: the paper is up, with bars where the changes are
  if (!histOn() || PV.src || PV.shown) return false;
  const w = diffWanted(); return !!w && HI.diffErr === w.id;
}
async function syncHistPdf() {
  const w = diffWanted(), run = ++diffRun;
  if (!w || HI.diffErr === w.id) {
    diffBar(w ? "error" : HI.force && histOn() ? "paper" : null, w);
    if (PV.src) { PV.src = null; await loadPdf(); } else computeHistMarks();   // back to the paper (loading it redraws the bars)
    return;
  }
  if (PV.src && PV.src.id === w.id) { diffBar("on", w); return; }
  diffBar("building", w);
  computeHistMarks();   // none while it builds
  let r;
  try { r = await (await api(`/history/diffpdf?from=${enc(w.from)}&to=${enc(w.to)}`)).json(); } catch { r = { ok: false, error: "the editor did not answer" }; }
  if (run !== diffRun) return;
  if (!r.ok) { HI.diffErr = w.id; HI.diffMsg = r.error || ""; return syncHistPdf(); }
  PV.src = { id: w.id, url: "/history/diffpdf/file?key=" + r.key };
  diffBar("on", w);
  await loadPdf();
}
function diffShown() {   // the diff PDF is up: back to the change you were on
  if (HI.cur && HI.items.includes(HI.cur)) focusHist(HI.cur, { noSource: true });
  else closeHistCard();
}
function diffBar(state, w) {
  const b = $("#diffbar"); b.hidden = !state; if (!state) return;
  b.className = state + (HI.card ? " carded" : "");
  const name = w ? esc(w.label) : "";   // (no range when the paper is shown for Claude)
  b.innerHTML = state === "building" ? `<span class="spin"></span>Typesetting the changes in ${name}…`
    : state === "on" ? `<span class="t" title="Typeset into the PDF by latexdiff: removed words struck through, new ones underlined. Click a change for its card. Pages differ from the paper.">Changes in ${name}</span><a data-a="close" title="Back to the paper">${icon("x")}</a>`
    : state === "error" ? `Could not typeset the changes${HI.diffMsg ? ": " + esc(HI.diffMsg) : ""}<span class="m">· showing where they are on the paper</span><a data-a="retry">Try again</a>`
    : `Showing the paper: Claude edited it<a data-a="back">Back to the changes</a>`;
}
$("#diffbar").onclick = e => {
  const a = e.target.closest("[data-a]"); if (!a) return;
  ({ close: clearHistory, retry: () => { HI.diffErr = null; syncHistPdf(); }, back: () => { HI.force = false; syncHistPdf(); } })[a.dataset.a]();
};
function paperForClaude() { HI.force = true; syncHistPdf(); }   // Claude's new edit needs the paper for its card

// find a change in the diff PDF by its words: its old and new words are both printed there
let streamV = null, stream = null;   // (cached per word list: a new PDF's words come in after the PDF itself)
function pdfStream() {   // every word piece of the PDF in reading order, and where each piece occurs
  if (streamV === PV.words && stream) return stream;
  const out = [], at = new Map();
  (PV.words || []).forEach((w, i) => { for (const t of toks(w.s)) out.push({ t, i }); });
  out.forEach((p, k) => { if (!at.has(p.t)) at.set(p.t, []); at.get(p.t).push(k); });
  streamV = PV.words; return stream = { out, at };
}
// where the PDF prints most of seq: [first word, last word], or null. Every run of k pieces of seq found in the PDF
// votes for where seq starts there; removed words printed in between push later runs a little further on (by at most
// `slack` pieces), so the place is the densest cluster of votes within that slack. A phrase that also appears elsewhere
// in the paper gets outvoted.
function seqSpan(seq, slack) {
  const { out, at } = pdfStream(), k = seq.length >= 5 ? 5 : seq.length >= 3 ? 3 : 0;
  if (!k) return null;
  const hits = [];
  for (let s = 0; s + k <= seq.length; s++) {
    if (seq.slice(s, s + k).every(t => t.length < 3)) continue;
    for (const p of at.get(seq[s]) || []) {
      let j = 1; while (j < k && out[p + j] && out[p + j].t === seq[s + j]) j++;
      if (j === k) hits.push({ off: p - s, p });
    }
  }
  if (!hits.length) return null;
  hits.sort((x, y) => x.off - y.off);
  let best = [0, 0];
  for (let i = 0, j = 0; i < hits.length; i++) {
    while (hits[i].off - hits[j].off > slack + 16) j++;
    if (i - j > best[1] - best[0]) best = [j, i];
  }
  const ps = hits.slice(best[0], best[1] + 1).map(h => h.p);
  return [out[Math.min(...ps)].i, out[Math.max(...ps) + k - 1].i];
}
function diffRange(it) {   // [first, last] PDF word of a change on the diff PDF, or null
  if (it.dv === PV.words) return it.dr;
  const now = toks(texPlain(noComment(it.now))), old = toks(texPlain(noComment(it.old)));
  const n = seqSpan(now, old.length), o = seqSpan(old, now.length);
  // the new text and the removed text sit together: one range over both (when they were found in the same place)
  const r = n && o && o[0] <= n[1] + 40 && n[0] <= o[1] + 40 ? [Math.min(n[0], o[0]), Math.max(n[1], o[1])] : n || o;
  it.dv = PV.words; it.dr = it.src ? null : r;
  return it.dr;
}
function diffLines(it) {   // a change's lines on the diff PDF, as rectangles
  const r = diffRange(it), W = PV.words, out = []; if (!r) return out;
  for (let i = r[0]; i <= r[1]; i++) {
    const w = W[i], l = out[out.length - 1];
    if (l && l.page === w.page && Math.abs(l.y1 - w.y1) < 2 && w.x0 >= l.x0 - 1) l.x1 = Math.max(l.x1, w.x1);
    else out.push({ page: w.page, x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 });
  }
  return out;
}
function flashPdf(ls) {   // a brief highlight over these lines of the PDF
  for (const l of ls.slice(0, 16)) {
    const p = PV.pages[l.page - 1]; if (!p) continue;
    const hl = document.createElement("div"); hl.className = "hl"; pct(hl, p, l.x0 - 2, l.y0 - 2, l.x1 + 2, l.y1 + 2);
    p.box.appendChild(hl); setTimeout(() => hl.remove(), 2300);
  }
}
function diffItemAt(e) {   // the change under the pointer on the diff PDF (the smallest one, when they overlap)
  const a = locate(e.clientX, e.clientY); if (!a) return null;
  const i = wordAt(a.n, a.x, a.y); if (i < 0) return null;
  let best = null, size = Infinity;
  for (const it of HI.items) { const r = diffRange(it); if (r && r[0] <= i && i <= r[1] && r[1] - r[0] < size) { best = it; size = r[1] - r[0]; } }
  return best;
}
function diffSource(e) {   // double-click on the diff PDF: the change's line in the source
  const it = diffItemAt(e);
  if (!it || !it.cur || !files.has(it.path)) return toast("This PDF shows History's changes: double-click a change to open its source");
  openFile(it.path, it.cur.a + 1);
}

// the History view was shown or left
function historyShown(on) {
  if (on) { renderHistory(); loadHistory(!!HI.data); computeHistMarks(); }
  else { closeHistCard(); HI.marks = []; drawHistMarks(); HI.cleared = false; }
  renderHistNav(); syncHistPdf();
}
