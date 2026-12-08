// History: the paper's git log, read only. Nothing shows until you open the History view. Pick a commit, your last
// pull, or "from here to now", and its changes are listed by section, marked on the PDF in each author's color, and
// open as before/after cards. Going back to the list (or leaving the view) clears the marks.
const HI = { data: null, sel: null, diff: null, items: [], marks: [], cur: null, card: null, cache: new Map(), err: null };
const WHO = ["#2f6fde", "#d97706", "#8250df", "#c2417a", "#0e7490", "#8a6d3b"];   // never green or red: those are Claude's edits and the diff
const whoColor = name => { const a = (HI.data && HI.data.authors) || [], i = a.indexOf(name); return name ? WHO[(i < 0 ? a.length : i) % WHO.length] : "var(--faint)"; };
const wdot = name => `<span class="wdot" style="--who:${whoColor(name)}"></span>`;
const histOn = () => !$("#v-history").hidden && !!HI.sel;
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

/* ---------------- the list: commits, the selected one opened in place ---------------- */
// Nothing picked yet means the newest commit. Only the selection's changes are marked on the PDF.
async function loadHistory(quiet) {
  let changed = true;
  try {
    const d = await (await api("/history")).json();
    changed = !HI.data || d.head !== HI.data.head || JSON.stringify(d.pull) !== JSON.stringify(HI.data.pull);
    if (changed) HI.data = d;
  } catch { if (!quiet) HI.data = { repo: false, error: true }; }
  const top = HI.data && HI.data.repo && HI.data.commits[0], s = HI.sel;
  if (top && !$("#v-history").hidden && (s ? s.auto && s.commit !== top.hash : !HI.cleared)) return selectHistory({ commit: top.hash, auto: true });
  if (changed) renderHistory();
}
setInterval(() => { if (!$("#v-history").hidden && HI.data && HI.data.repo) loadHistory(true); }, 20000);

function renderHistory() {
  const v = $("#v-history"); if (!v || v.hidden) return;
  const d = HI.data;
  if (!d) { v.innerHTML = `<div class="vh">HISTORY</div><div class="empty">Loading…</div>`; return; }
  if (!d.repo) { v.innerHTML = `<div class="vh">HISTORY</div><div class="empty">${d.error ? "Could not read the history." : "This paper is not in a git repository, so there is no history to show."}</div>`; return; }
  const idx = secIndex(), pull = d.pull, inPull = new Set(pull ? pull.hashes : []), s = HI.sel;
  let html = `<div class="vh">HISTORY<span class="act"><button class="ib" data-a="reload" title="Refresh">${icon("refresh")}</button></span></div>`;
  if (pull && pull.hashes.length) {
    const by = {}; for (const c of d.commits) if (inPull.has(c.hash)) by[c.author] = (by[c.author] || 0) + 1;
    const on = s && s.pull;
    html += `<div class="hpull ${on ? "sel" : ""}" data-pull="1" title="Everything your last pull brought in, as one set of changes">
      <div class="t">Your last pull <span class="m">· ${ago(pull.time)}</span></div>
      <div class="m">${pull.hashes.length} commit${pull.hashes.length > 1 ? "s" : ""} · ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${wdot(a)}${esc(a)} ${n}`).join(" ")}</div></div>`;
    if (on) html += expansion(idx);
  }
  let sep = false;
  d.commits.forEach((c, i) => {
    if (pull && !sep && i > 0 && inPull.has(d.commits[i - 1].hash) && !inPull.has(c.hash)) { sep = true; html += `<div class="hsep">before your last pull</div>`; }
    const secs = c.heads.map(([, t]) => secLabel(t, idx)).filter((t, k, a) => t && a.indexOf(t) === k);
    const where = secs.length ? secs.slice(0, 2).join(", ") + (secs.length > 2 ? ` +${secs.length - 2}` : "") : c.files.map(base).join(", ");
    const since = s && s.since && s.since.hash === c.hash, on = s && (s.commit === c.hash || since);
    html += `<div class="hc ${on ? "sel" : ""}" data-c="${c.hash}">${wdot(c.author)}<div class="body"><div class="t">${esc(c.subject || "(no message)")}</div>
      <div class="m"><b>${esc(c.author)}</b> · ${ago(c.time)} · <span class="n-add">+${c.add}</span> <span class="n-del">−${c.del}</span></div>
      <div class="m">${esc(where)}</div></div>
      <button class="btn small since ${since ? "on" : ""}" data-since="${c.hash}" title="Everything changed from this commit on, up to now">To now</button></div>`;
    if (on) html += expansion(idx);
  });
  if (!d.commits.length) html += `<div class="empty">No commits have touched the paper's sources yet.</div>`;
  v.innerHTML = html;
}
// the selection's changes, by section; in a range each one names the commit it came from
function expansion() {
  const s = HI.sel, d = HI.diff, range = !s.commit;
  let h = `<div class="hx">`;
  if (range && d && s.since) {
    const by = {}; for (const x of d.commits) by[x.author] = (by[x.author] || 0) + 1;
    h += `<div class="hxh">To now: ${d.commits.length} commit${d.commits.length === 1 ? "" : "s"} · ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${wdot(a)}${esc(a)} ${n}`).join(" ")}</div>`;
  }
  if (HI.err) h += `<div class="empty">${esc(HI.err)}</div>`;
  else if (!d) h += `<div class="empty">Loading changes…</div>`;
  else if (!HI.items.length) h += `<div class="empty">No text changed in the paper's sources.</div>`;
  else {
    h += `<div class="hcount">${HI.items.length} change${HI.items.length === 1 ? "" : "s"}${HI.items.length > 1 ? " · ] and [ step through them" : ""}</div>`;
    let last = null;
    for (const it of HI.items) {
      const g = it.path + "\u0000" + it.sec;
      if (g !== last) { last = g; h += `<div class="row ol-cap hgrp" style="--d:0" title="${esc(it.path)}"><span>${esc(it.sec)}</span></div>`; }
      // as the reader sees it; a change only to comments or markup shows its source instead
      let o = texPlain(it.old), n = texPlain(it.now);
      if (it.src) { o = it.old.replace(/\s+/g, " ").trim(); n = it.now.replace(/\s+/g, " ").trim(); }
      const sum = !o ? `<ins>${esc(n.slice(0, 160))}</ins>` : !n ? `<del>${esc(o.slice(0, 160))}</del>` : summaryDiff(o, n);
      const c = it.commit, chip = range && c ? `<div class="hcm" data-ch="${c.hash}" style="--who:${whoColor(c.author)}" title="${esc(c.subject)} — ${esc(c.author)}, ${ago(c.time)}. Click to see only this commit.">${esc(c.subject || "(no message)")}${it.commits.length > 1 ? `<b>+${it.commits.length - 1}</b>` : ""}</div>` : "";
      h += `<div class="item ${it === HI.cur ? "on" : ""}" data-i="${it.id}">${wdot(it.who[0])}<div class="body"><div class="t dwt${it.src ? " src" : ""}">${sum}</div>
        <div class="m">${esc(base(it.path))}:${(it.cur ? it.cur.a : it.n0) + 1}${it.src ? " · source only" : ""}${range && it.who.length ? " · " + esc(it.who.join(", ")) : ""}</div>${chip}</div></div>`;
    }
  }
  return h + `</div>`;
}

/* ---------------- one commit or a range: its changes ---------------- */
const sameSel = (a, b) => !!a && !!b && a.commit === b.commit && !!a.pull === !!b.pull && (a.since && a.since.hash) === (b.since && b.since.hash);
async function selectHistory(sel, opts = {}) {
  HI.sel = sel; HI.diff = null; HI.items = []; HI.marks = []; HI.cur = null; HI.err = null; HI.cleared = false;
  closeHistCard(); renderHistory(); drawHistMarks(); renderHistNav();
  const row = $("#v-history .sel"); if (row && !sel.auto) row.scrollIntoView({ block: "nearest" });
  const key = sel.commit ? "c:" + sel.commit : `r:${sel.from}:${sel.to}:${HI.data.head}`;
  let d = HI.cache.get(key);
  if (!d) {
    try { const r = await api(sel.commit ? `/history/diff?commit=${sel.commit}` : `/history/diff?from=${enc(sel.from)}&to=${enc(sel.to)}`); d = r.ok ? await r.json() : null; } catch { d = null; }
    if (d) HI.cache.set(key, d);
  }
  for (let k = 0; k < 50 && !files.has(mainFile); k++) await new Promise(r => setTimeout(r, 200));   // at startup: the sources are still loading
  if (HI.sel !== sel) return;
  if (!d) { HI.err = "Could not load these changes."; renderHistory(); return; }
  HI.diff = d; HI.items = histItems(d, sel);
  renderHistory(); renderHistNav(); computeHistMarks();
  if (opts.first && HI.items.length) focusHist(HI.items[0]);   // you picked it: show its first change
}
function pick(sel) { if (!sameSel(HI.sel, sel)) selectHistory(sel, { first: true }); }
function clearHistory() {
  if (!HI.sel) return;
  HI.sel = HI.diff = HI.cur = null; HI.items = []; HI.marks = []; HI.cleared = true;   // until you leave History, nothing is picked for you again
  closeHistCard(); drawHistMarks(); renderHistNav(); renderHistory();
}

// line hunks between the two versions of each file, each with its authors, section and place in the open file
function histItems(d, sel) {
  const idx = secIndex(), items = [];
  for (const f of d.files) {
    const A = f.old ? f.old.split("\n") : [], B = f.new ? f.new.split("\n") : [];
    for (const k of hunksOf(A, B)) {
      const old = A.slice(k.o0, k.o1), now = B.slice(k.n0, k.n1);
      if (old.join("\n").trim() === now.join("\n").trim()) continue;   // only blank lines changed
      const cnt = new Map(), add = w => { if (w != null && w >= 0) cnt.set(w, (cnt.get(w) || 0) + 1); };   // commit index -> lines it wrote or removed here
      if (sel.commit) cnt.set(0, 1);
      else {
        if (f.who) for (let j = k.n0; j < k.n1; j++) add(f.who[j]);
        if (f.gone) for (let j = k.o0; j < k.o1; j++) add(f.gone[j]);
      }
      if (!cnt.size && f.touch.length && new Set(f.touch.map(i => d.commits[i].author)).size === 1) cnt.set(f.touch[0], 1);   // only one person touched the file
      const cs = [...cnt].sort((a, b) => b[1] - a[1]).map(([i]) => d.commits[i]).filter(Boolean);
      const sec = sectionAt(B.length ? B : A, B.length ? k.n0 : k.o0);
      items.push({ id: items.length + 1, path: f.path, B, n0: k.n0, n1: k.n1, old: old.join("\n"), now: now.join("\n"), src: texPlain(old.join("\n")) === texPlain(now.join("\n")),
        who: [...new Set(cs.map(c => c.author))], commit: cs[0] || null, commits: cs, sec: sec != null ? secLabel(sec, idx) : base(f.path),
        fileOrder: idx.order.has(f.path) ? idx.order.get(f.path) : 1e6, cur: null, marks: [], mv: -1 });
    }
  }
  items.sort((a, b) => a.fileOrder - b.fileOrder || a.path.localeCompare(b.path) || a.n0 - b.n0);
  items.forEach((it, i) => it.id = i + 1);
  remapHist(items);
  return items;
}
// where each change is in the open file now (the file may have moved on since, or hold unsaved edits)
function remapHist(items = HI.items) {
  const maps = new Map();
  for (const it of items) {
    const f = files.get(it.path); if (!f) { it.cur = null; continue; }
    if (!maps.has(it.path)) {
      const C = docLines(f.doc), m = new Int32Array(it.B.length).fill(-1);
      for (const op of diffOps(it.B, C, 3000)) if (op[0] === "=") m[op[1]] = op[2];
      maps.set(it.path, { m, n: C.length });
    }
    const { m, n } = maps.get(it.path), got = [];
    for (let j = it.n0; j < it.n1; j++) if (m[j] >= 0) got.push(m[j]);
    if (got.length) { it.cur = { a: Math.min(...got), b: Math.max(...got) + 1, stale: got.length < it.n1 - it.n0 }; continue; }
    let j = it.n0 - 1; while (j >= 0 && m[j] < 0) j--;
    const at = Math.min(j >= 0 ? m[j] + 1 : 0, n - 1);
    it.cur = { a: at, b: at, stale: it.n1 > it.n0 };
  }
}

$("#v-history").addEventListener("click", e => {
  const a = e.target.closest("[data-a]");
  if (a) { HI.data = null; renderHistory(); loadHistory(); return; }
  const ch = e.target.closest("[data-ch]"); if (ch) return pick({ commit: ch.dataset.ch });
  const i = e.target.closest("[data-i]"); if (i) { const it = HI.items.find(x => x.id === +i.dataset.i); if (it) focusHist(it); return; }
  const s = e.target.closest("[data-since]");
  if (s) { const c = HI.data.commits.find(x => x.hash === s.dataset.since); return pick({ from: c.hash + "^", to: "HEAD", since: c }); }
  if (e.target.closest("[data-pull]")) return pick({ pull: true, from: HI.data.pull.before, to: HI.data.pull.after });
  const c = e.target.closest("[data-c]"); if (c) return pick({ commit: c.dataset.c });
});
// in a range: point at a change to light up the others from the same commit, in the list and on the PDF
let hoverC = null;
function markSame(hash) {
  if (hash === hoverC) return; hoverC = hash;
  const ids = new Set(hash ? HI.items.filter(x => x.commits.some(c => c.hash === hash)).map(x => x.id) : []);
  document.querySelectorAll("#v-history .item[data-i]").forEach(e => e.classList.toggle("same", ids.has(+e.dataset.i)));
  document.querySelectorAll(".hbar").forEach(e => e.classList.toggle("same", ids.has(+e.dataset.hi)));
}
$("#v-history").addEventListener("mouseover", e => {
  if (!HI.sel || HI.sel.commit) return markSame(null);
  const ch = e.target.closest("[data-ch]"), row = e.target.closest(".item[data-i]"), it = row && HI.items.find(x => x.id === +row.dataset.i);
  markSame(ch ? ch.dataset.ch : it && it.commit ? it.commit.hash : null);
});
$("#v-history").addEventListener("mouseleave", () => markSame(null));

/* ---------------- on the PDF: a bar per change in its author's color, and a card ---------------- */
let histRun = 0;
// the change's lines that print something (not blank, not only a comment), at most 40 of them
function markLines(it) {
  const f = files.get(it.path); if (!f || !it.cur || it.src) return [];
  const N = f.doc.lineCount(), ok = l => l >= 0 && l < N && !/^\s*(%.*)?$/.test(f.doc.getLine(l));
  if (it.cur.b <= it.cur.a) { for (let l = it.cur.a; l < Math.min(N, it.cur.a + 4); l++) if (ok(l)) return [l]; return []; }
  const ls = []; for (let l = it.cur.a; l < it.cur.b; l++) if (ok(l)) ls.push(l);
  return ls.length <= 40 ? ls : Array.from({ length: 40 }, (_, k) => ls[Math.round(k * (ls.length - 1) / 39)]);
}
async function itemMarks(it) {
  if (it.mv === PV.version) return it.marks;
  const v = PV.version, out = [];
  if (PV.pdf) for (const bs of await Promise.all(markLines(it).map(l => syncBoxes(it.path, l + 1))))
    for (const b of bs) { const p = PV.pages[b.Page - 1]; if (p && b.H < p.h * .5) out.push({ it, key: it.id, page: b.Page, x0: b.h, y0: b.v - b.H, y1: b.v + 2 }); }
  if (v === PV.version) { it.marks = out; it.mv = v; }
  return out;
}
async function computeHistMarks() {
  const run = ++histRun;
  if (!histOn() || !PV.pdf) { HI.marks = []; drawHistMarks(); return; }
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
    e.title = (it.who.length ? it.who.join(", ") : "Removed") + (it.commit ? ": " + it.commit.subject : "");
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
  placeHistCard();
}
function closeHistCard() { if (HI.card) { HI.card.el.remove(); HI.card = null; } }
function placeHistCard() {   // under the change's lines on the PDF; at the top of the page in view when it is not in the PDF
  const c = HI.card; if (!c) return;
  const it = c.it; if (!HI.items.includes(it)) return closeHistCard();
  const ms = it.mv === PV.version ? it.marks : [], s = PV.scale;
  let pg, x0, y0, y1;
  if (ms.length) { pg = ms[0].page; const on = ms.filter(m => m.page === pg); x0 = Math.min(...on.map(m => m.x0)); y0 = Math.min(...on.map(m => m.y0)); y1 = Math.max(...on.map(m => m.y1)); }
  else { pg = currentPage(); const p = PV.pages[pg - 1]; if (!p) return c.el.remove(); x0 = 30; y0 = y1 = Math.max(0, (viewer.scrollTop - p.box.offsetTop) / s) + 12; }
  const p = PV.pages[pg - 1]; if (!p) return c.el.remove();
  const i = HI.items.indexOf(it), who = it.who.length ? it.who.join(", ") : "Removed";
  const when = it.commit ? ago(it.commit.time) : "";
  const mine = it.commit ? HI.items.filter(x => x.commits.some(c => c.hash === it.commit.hash)) : [];   // as many as a hover lights up
  const note = it.src ? "Source only" : !ms.length ? (it.cur ? "Not in the PDF" : "This file is gone now") : it.cur && it.cur.stale ? "Changed again since" : "";
  c.el.innerHTML = `<div class="sh">${wdot(it.who[0])}<b>${esc(who)}</b><span class="grow">${esc(base(it.path))}:${(it.cur ? it.cur.a : it.n0) + 1}${when ? " · " + when : ""}</span>
    ${HI.items.length > 1 ? `<span class="pos">${i + 1}/${HI.items.length}</span><button class="ib" data-a="prev" title="Previous change">${icon("up")}</button><button class="ib" data-a="next" title="Next change">${icon("down")}</button>` : ""}
    <button class="ib" data-a="close" title="Close (Esc)">${icon("x")}</button></div>
    <div class="cmp">${compareBlocks(it.old, it.now, it.src)}</div>
    <div class="sf">${it.cur && files.has(it.path) ? `<a data-a="src">Show in source</a>` : ""}${note ? `<span class="note">${note}</span>` : ""}
      <span class="subj" title="${esc(it.commit ? it.commit.subject : "")}">${esc(it.commit ? it.commit.subject : "")}${mine.length > 1 && !HI.sel.commit ? ` · ${mine.indexOf(it) + 1} of ${mine.length} in this commit` : ""}</span></div>`;
  if (c.el.parentNode !== p.box) p.box.appendChild(c.el);
  const left = Math.max(4, Math.min(x0 * s - 12, p.w * s - CARD_W - 4)), hgt = c.el.offsetHeight;
  let top = y1 * s + 8;
  if (top + hgt > p.h * s + 6 && y0 * s - hgt - 8 > 0) top = y0 * s - hgt - 8;
  Object.assign(c.el.style, { left: left + "px", top: top + "px", width: CARD_W + "px" });
}
pagesEl.addEventListener("click", e => {
  const m = e.target.closest("[data-hi]"); if (!m || dragged || PV.tool) return;
  const it = HI.items.find(x => x.id === +m.dataset.hi); if (it) focusHist(it, { noScroll: true });
});

// the History view was shown or left
function historyShown(on) {
  if (on) { renderHistory(); loadHistory(!!HI.data); computeHistMarks(); }
  else { closeHistCard(); HI.marks = []; drawHistMarks(); HI.cleared = false; }
  renderHistNav();
}
