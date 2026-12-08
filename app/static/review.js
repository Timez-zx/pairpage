// Review: when Claude edits a file on disk (its edit hook marks the change), the change becomes a hunk you can see,
// accept or revert — in the source (line tint, word marks, struck-out deletions) and on the PDF.
const H = { list: [], seq: 0, cur: null, base: null, marks: [], bar: null, card: null, announce: null };
const hunksIn = p => H.list.filter(h => h.path === p);
const docLines = doc => doc.getValue().split("\n");

// current [a, b) line range of a hunk (0-based), or null when its text is gone
function hunkRange(h) {
  const m = h.marker.find(); if (!m) return null;
  if (h.kind === "del") return h.atEnd ? [h.doc.lineCount(), h.doc.lineCount()] : [m.line, m.line];
  const end = !h.toEnd && m.to.ch === 0 && m.to.line > m.from.line ? m.to.line : m.to.line + 1;
  return [m.from.line, end];
}
const hunkLines = h => { const r = hunkRange(h); return r ? h.doc.getRange({ line: r[0], ch: 0 }, { line: r[1] - 1, ch: h.doc.getLine(r[1] - 1).length }).split("\n") : []; };

// replace lines [o0, o1) with `lines`, as one minimal edit
function replaceLines(doc, o0, o1, lines) {
  const N = doc.lineCount(), len = l => doc.getLine(l).length;
  if (o1 < N) return doc.replaceRange(lines.map(l => l + "\n").join(""), { line: o0, ch: 0 }, { line: o1, ch: 0 }, "+outside");
  if (o0 > 0) return doc.replaceRange(lines.map(l => "\n" + l).join(""), { line: o0 - 1, ch: len(o0 - 1) }, { line: N - 1, ch: len(N - 1) }, "+outside");
  doc.replaceRange(lines.join("\n"), { line: 0, ch: 0 }, { line: N - 1, ch: len(N - 1) }, "+outside");
}

function makeHunk(path, old, b0, b1, time, mtime) {
  const doc = files.get(path).doc, N = doc.lineCount();
  const h = { id: ++H.seq, path, doc, old, time, mtime, kind: !old.length ? "add" : b1 === b0 ? "del" : "mod", deco: null };
  if (h.kind === "del") {
    h.atEnd = b0 >= N;
    h.marker = doc.setBookmark(h.atEnd ? { line: N - 1, ch: doc.getLine(N - 1).length } : { line: b0, ch: 0 });
  } else {
    h.toEnd = b1 >= N;
    const to = !h.toEnd ? { line: b1, ch: 0 } : { line: N - 1, ch: doc.getLine(N - 1).length };
    h.marker = doc.markText({ line: b0, ch: 0 }, to, { clearWhenEmpty: false, inclusiveLeft: false, inclusiveRight: false });
  }
  return h;
}

// Bring a doc up to date with `text` (the disk version). Returns how many hunks to review it created.
function applyOutside(path, text, reviewable) {
  const f = files.get(path), doc = f.doc;
  const A = docLines(doc), B = text.replace(/\r\n?/g, "\n").split("\n");
  const hs = hunksOf(A, B);
  const ex = hunksIn(path).map(h => ({ h, r: hunkRange(h) })).filter(x => x.r);
  if (!hs.length) return 0;
  const run = () => { for (let k = hs.length - 1; k >= 0; k--) replaceLines(doc, hs[k].o0, hs[k].o1, B.slice(hs[k].n0, hs[k].n1)); };
  if (!reviewable) {   // not Claude's: pending edits it touches give way to it, the others stay to review
    ex.filter(x => hs.some(n => n.o0 <= x.r[1] && x.r[0] <= n.o1)).forEach(x => dropHunk(x.h));
    path === active ? ed.operation(run) : run();
    afterHunksChanged(); return 0;
  }
  path === active ? ed.operation(run) : run();

  if (!H.base) setPdfBase(sources[path]);                    // the PDF as it was before these edits, for word-level highlights
  // cluster new hunks with the pending ones they touch, so a re-edit shows as one change from the original text
  const items = [...hs.map(x => ({ a: x.o0, b: x.o1, nw: x })), ...ex.map(x => ({ a: x.r[0], b: x.r[1], ex: x }))].sort((p, q) => p.a - q.a || p.b - q.b);
  const clusters = [];
  for (const it of items) {
    const c = clusters[clusters.length - 1];
    if (c && it.a <= c.b) { c.b = Math.max(c.b, it.b); c.items.push(it); } else clusters.push({ a: it.a, b: it.b, items: [it] });
  }
  let made = 0;
  for (const c of clusters) {
    const nws = c.items.filter(i => i.nw).map(i => i.nw), exs = c.items.filter(i => i.ex).map(i => i.ex).sort((p, q) => p.r[0] - q.r[0]);
    if (!nws.length) continue;
    const orig = []; let i = c.a;
    for (const E of exs) { while (i < E.r[0]) orig.push(A[i++]); orig.push(...E.h.old); i = Math.max(i, E.r[1]); }
    while (i < c.b) orig.push(A[i++]);
    const pre = hs.filter(n => n.o1 < c.a).pop();               // last new hunk wholly before this cluster
    const b0 = pre ? c.a - pre.o1 + pre.n1 : c.a;
    const last = nws[nws.length - 1], b1 = c.b - last.o1 + last.n1;
    const time = exs.length ? Math.min(...exs.map(E => E.h.time)) : Date.now();
    exs.forEach(E => dropHunk(E.h));
    if (sameArr(orig, B.slice(b0, b1))) continue;            // Claude put the text back as it was
    const nh = makeHunk(path, orig, b0, b1, time, sources[path] || Date.now() / 1000);
    H.list.push(nh); made++;
    if (!H.card && !H.announce) H.announce = nh;              // its card opens on the PDF once the PDF catches up
  }
  H.list.sort((p, q) => p.path === q.path ? (hunkRange(p) || [0])[0] - (hunkRange(q) || [0])[0] : p.path.localeCompare(q.path));
  afterHunksChanged();
  return made;
}

function dropHunk(h) {
  clearDeco(h); h.marker.clear();
  H.list = H.list.filter(x => x !== h);
  if (H.cur === h) { H.cur = null; hideBar(); }
  if (H.card && H.card.h === h) closeCard();
  if (H.announce === h) H.announce = null;
}

/* ---------------- decorations in the source ---------------- */
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

// word-level chunks [{t: "=", "+", "-", s}] with tiny equal runs folded into the change, so rewrites read cleanly
function wordChunks(oldText, newText) {
  const a = tokens(oldText), b = tokens(newText), out = [];
  const push = (t, s) => { const l = out[out.length - 1]; if (l && l.t === t) l.s += s; else out.push({ t, s }); };
  for (const op of diffOps(a, b, 2000)) op[0] === "=" ? push("=", a[op[1]]) : op[0] === "-" ? push("-", a[op[1]]) : push("+", b[op[1]]);
  for (let k = 1; k < out.length - 1; k++) {
    const c = out[k];
    if (c.t === "=" && out[k - 1].t !== "=" && out[k + 1].t !== "=" && (/^\s*$/.test(c.s) || (c.s.trim().length <= 3 && !/\n/.test(c.s)))) c.fold = true;
  }
  const res = []; let del = "", ins = "";
  const flush = () => { if (del) res.push({ t: "-", s: del }); if (ins) res.push({ t: "+", s: ins }); del = ins = ""; };
  for (const c of out) {
    if (c.t === "=" && !c.fold) { flush(); res.push(c); }
    else { if (c.t !== "+") del += c.s; if (c.t !== "-") ins += c.s; }
  }
  flush();
  return res;
}

function clearDeco(h) {
  const d = h.deco; if (!d) return;
  for (const [lh, where, cls] of d.lines) h.doc.removeLineClass(lh, where, cls);
  for (const lh of d.gutter) h.doc.setGutterMarker(lh, "chg-gutter", null);
  for (const m of d.marks) m.clear();
  for (const w of d.widgets) w.clear();
  h.deco = null;
}

function decorate(h) {
  clearDeco(h);
  const r = hunkRange(h); if (!r) return;
  const doc = h.doc, d = h.deco = { lines: [], gutter: [], marks: [], widgets: [] };
  const lineCls = (l, where, cls) => d.lines.push([doc.addLineClass(l, where, cls), where, cls]);
  const gut = (l, cls) => { const m = el("div", "chg-mark " + cls); m.title = "Claude's edit — click to review"; d.gutter.push(doc.setGutterMarker(l, "chg-gutter", m)); };
  if (h.kind === "del") {
    const ln = h.atEnd ? doc.lineCount() - 1 : r[0];
    lineCls(ln, "wrap", h.atEnd ? "chg-del-after" : "chg-del-before"); gut(ln, "del");
    const w = el("div", "chg-delblock"); w.textContent = h.old.join("\n");
    d.widgets.push(doc.addLineWidget(ln, w, { above: !h.atEnd }));
    return;
  }
  for (let l = r[0]; l < r[1]; l++) { lineCls(l, "background", h.kind === "mod" ? "chg-line mod" : "chg-line"); gut(l, h.kind); }
  if (h.kind !== "mod") return;
  const newText = hunkLines(h).join("\n"), oldText = h.old.join("\n");
  if (newText.length + oldText.length > 20000) return;
  let line = r[0], ch = 0;
  const adv = s => { const parts = s.split("\n"); if (parts.length > 1) { line += parts.length - 1; ch = parts[parts.length - 1].length; } else ch += s.length; };
  for (const c of wordChunks(oldText, newText)) {
    if (c.t === "=") adv(c.s);
    else if (c.t === "+") { const from = { line, ch }; adv(c.s); if (c.s.trim()) d.marks.push(doc.markText(from, { line, ch }, { className: "chg-ins" })); }
    else if (c.s.trim()) {
      const w = el("span", "chg-delw"); w.textContent = c.s.length > 400 ? c.s.slice(0, 400) + "…" : c.s; w.title = "Removed by Claude";
      d.marks.push(doc.setBookmark({ line, ch }, { widget: w, insertLeft: true }));
    }
  }
}

function redecorate(path) {
  for (const h of H.list) if (!path || h.path === path) {
    const r = hunkRange(h);
    if (!r || (h.kind !== "del" && sameArr(hunkLines(h), h.old))) { dropHunk(h); continue; }   // you edited it back by hand
    decorate(h);
  }
}
let redecoT;
ed.on("changes", () => {
  if (!hunksIn(active).length) return;
  clearTimeout(redecoT);
  redecoT = setTimeout(() => { const n = H.list.length; redecorate(active); if (H.list.length !== n) afterHunksChanged(true); else { clearTimeout(saveHT); saveHT = setTimeout(saveHunks, 300); } }, 350);
});

/* ---------------- action bar for the hunk at the cursor ---------------- */
function hideBar() { if (H.bar) { H.bar.clear(); H.bar = null; } }
function showBar(h) {
  hideBar(); H.cur = h;
  if (!h || h.path !== active) return;
  const r = hunkRange(h); if (!r) return;
  const idx = H.list.indexOf(h) + 1, ago = timeAgo(h.time);
  const w = el("div", "dw", `<div class="dh">${icon("check")}<span class="info"><b>Claude</b> ${h.kind === "add" ? "added" : h.kind === "del" ? "removed" : "changed"} ${h.kind === "del" ? h.old.length : r[1] - r[0]} line${(h.kind === "del" ? h.old.length : r[1] - r[0]) > 1 ? "s" : ""} · ${ago}</span>
    <span class="acts"><span class="pos">${idx}/${H.list.length}</span>
    <button class="ib" data-a="prev" title="Previous edit (⌥[)">${icon("up")}</button><button class="ib" data-a="next" title="Next edit (⌥])">${icon("down")}</button>
    ${h.kind === "mod" ? `<button class="ib" data-a="diff" title="Old and new text side by side (⌥D)">${icon("hash")}</button>` : ""}
    <button class="btn small" data-a="revert" title="Put the old text back (⇧⌥⌫)">${icon("undo")} Reject</button><button class="btn small primary" data-a="accept" title="Keep Claude's edit (⌥↩)">Accept</button></span></div>
    ${h.kind === "mod" ? `<div class="db" hidden>${wordDiffHTML(h.old.join("\n"), hunkLines(h).join("\n"))}</div>` : ""}`);
  w.addEventListener("mousedown", e => e.preventDefault());
  w.addEventListener("click", e => {
    const a = e.target.closest("[data-a]"); if (!a) return;
    ({ prev: () => gotoHunk(-1), next: () => gotoHunk(1), diff: () => toggleBarDiff(), accept: () => acceptHunk(h, true), revert: () => revertHunk(h, true) })[a.dataset.a]();
  });
  const at = h.kind === "del" ? (h.atEnd ? h.doc.lineCount() - 1 : r[0]) : r[1] - 1;
  H.bar = h.doc.addLineWidget(at, w, { above: h.kind === "del" && !h.atEnd });
}
const timeAgo = t => { const s = (Date.now() - t) / 1000; return s < 50 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
const hunkAt = (path, line) => hunksIn(path).find(h => { const r = hunkRange(h); return r && (h.kind === "del" ? line === Math.min(r[0], h.doc.lineCount() - 1) : line >= r[0] && line < r[1]); });
ed.on("cursorActivity", () => { const h = hunkAt(active, ed.getCursor().line) || null; if (h !== H.cur || (h && !H.bar)) h ? showBar(h) : (H.cur = null, hideBar()); });
ed.on("gutterClick", (cm, line, g) => { if (g === "chg-gutter") { const h = hunkAt(active, line); if (h) focusHunk(h); } });

/* ---------------- accept / revert / navigate ---------------- */
// tell the server what the user decided, so Claude hears it with the next message
function reviewItem(h, action) {
  const r = hunkRange(h);
  return { action, file: h.path, line: r ? r[0] + 1 : null, old: h.old.join("\n"), now: h.kind === "del" ? "" : hunkLines(h).join("\n") };
}
const reportReview = items => { if (items.length) postJSON("/review", { items }).catch(() => {}); };

async function acceptHunk(h, advance) {
  const next = advance ? neighbour(h, 1) : null;
  reportReview([reviewItem(h, "accept")]);
  dropHunk(h); afterHunksChanged();
  if (next && next !== h) focusHunk(next, { noFocus: true }); else if (!H.list.length) toast("All edits reviewed");
}
async function revertHunk(h, advance) {
  const r = hunkRange(h); if (!r) return dropHunk(h);
  const f = files.get(h.path), wasClean = !isDirty(f), next = advance ? neighbour(h, 1) : null;
  const old = h.old, path = h.path;
  reportReview([reviewItem(h, "reject")]);
  dropHunk(h);
  replaceLines(f.doc, r[0], h.kind === "del" ? r[0] : r[1], old);
  afterHunksChanged();
  if (wasClean) await save(path); else toast("Rejected — save to write it to disk");
  if (next && next !== h) focusHunk(next, { noFocus: true }); else if (!H.list.length && wasClean) toast("All edits reviewed");
}
async function acceptAll(path) {
  const hs = H.list.filter(h => !path || h.path === path);
  reportReview(hs.map(h => reviewItem(h, "accept")));
  hs.forEach(dropHunk); afterHunksChanged();
}
async function revertAll(path) {
  const paths = [...new Set(H.list.filter(h => !path || h.path === path).map(h => h.path))];
  for (const p of paths) {
    const f = files.get(p), wasClean = !isDirty(f);
    const hs = hunksIn(p).map(h => ({ h, r: hunkRange(h) })).filter(x => x.r).sort((a, b) => b.r[0] - a.r[0]);
    reportReview(hs.map(x => reviewItem(x.h, "reject")).reverse());
    for (const { h, r } of hs) { dropHunk(h); replaceLines(f.doc, r[0], h.kind === "del" ? r[0] : r[1], h.old); }
    if (wasClean) await save(p);
  }
  afterHunksChanged();
}
const neighbour = (h, dir) => { const i = H.list.indexOf(h); return H.list.length > 1 ? H.list[(i + dir + H.list.length) % H.list.length] : null; };
function gotoHunk(dir, opts) {
  if (!H.list.length) return toast("No edits to review");
  let h;
  if (H.cur && H.list.includes(H.cur)) h = neighbour(H.cur, dir) || H.cur;
  else {   // nearest after/before the cursor
    const curLine = ed.getCursor().line;
    const after = H.list.filter(x => x.path === active && (hunkRange(x) || [0])[0] * dir > curLine * dir);
    h = (dir > 0 ? after[0] : after[after.length - 1]) || (dir > 0 ? H.list[0] : H.list[H.list.length - 1]);
  }
  focusHunk(h, opts);
}
async function focusHunk(h, opts = {}) {
  const r = hunkRange(h); if (!r) return;
  await openFile(h.path, Math.min(r[0], h.doc.lineCount() - 1) + 1, { noFlash: true, noFocus: opts.noFocus });
  showBar(h);
  renderReview();
  showChangeOnPdf(h, opts.noScroll);
}
function toggleBarDiff() { const db = H.bar && H.bar.node.querySelector(".db"); if (db) { db.hidden = !db.hidden; H.bar.changed(); } }
ed.addKeyMap({
  "Alt-]": () => gotoHunk(1), "Alt-[": () => gotoHunk(-1),
  "Alt-Enter": () => { if (H.cur) acceptHunk(H.cur, true); },
  "Shift-Alt-Backspace": () => { if (H.cur) revertHunk(H.cur, true); },
  "Alt-D": () => toggleBarDiff(),
});

/* ---------------- after any change to the list ---------------- */
let saveHT;
function afterHunksChanged(light) {
  if (!H.list.length) H.base = null;
  if (!light) for (const h of H.list) decorate(h);
  if (H.cur && !H.list.includes(H.cur)) { H.cur = null; hideBar(); }
  renderTabs(); renderTree(); renderReview();
  const n = H.list.length, pill = $("#revpill");
  pill.hidden = !n; pill.innerHTML = `${icon("check")}${n} edit${n === 1 ? "" : "s"} to review`;
  const c = $("#rcnt"); c.hidden = !n; c.textContent = n;
  $("#chgnav").hidden = !n;
  clearTimeout(saveHT); saveHT = setTimeout(saveHunks, 300);
  computePdfChanges();
  scheduleShare();
}

function renderReview() {
  const v = $("#v-review"); if (!v || v.hidden) return;
  if (!H.list.length) { v.innerHTML = `<div class="vh">CLAUDE'S EDITS</div><div class="empty">Nothing to review. When Claude edits a file, each change shows up here, tinted in the source and highlighted on the PDF.</div>`; return; }
  let html = `<div class="vh">CLAUDE'S EDITS<span class="act"><button class="btn small" data-all="revert">Reject all</button><button class="btn small primary" data-all="accept">Accept all</button></span></div>`;
  for (const p of [...new Set(H.list.map(h => h.path))]) {
    html += `<div class="row ol-cap" style="--d:0">${icon(fileIcon(p))}<span>${esc(p)}</span></div>`;
    for (const h of hunksIn(p)) {
      const r = hunkRange(h); if (!r) continue;
      const cur = h.kind === "del" ? "" : hunkLines(h).join(" ");
      const summary = h.kind === "del" ? `<del>${esc(h.old.join(" ").slice(0, 160))}</del>`
        : h.kind === "add" ? `<ins>${esc(cur.slice(0, 160))}</ins>` : summaryDiff(h.old.join(" "), cur);
      html += `<div class="item ${h === H.cur ? "on" : ""}" data-h="${h.id}"><span class="num chg">${H.list.indexOf(h) + 1}</span>
        <div class="body"><div class="t dwt">${summary}</div><div class="m">line ${r[0] + 1}${h.kind === "del" ? "" : r[1] - r[0] > 1 ? "–" + r[1] : ""} · ${timeAgo(h.time)}</div></div>
        <span class="acts"><button class="ib" data-a="revert" title="Revert">${icon("undo")}</button><button class="ib" data-a="accept" title="Accept">${icon("check")}</button></span></div>`;
    }
  }
  v.innerHTML = html;
}
// the changed words with a little context, for the review list
function summaryDiff(o, n) {
  const ch = wordChunks(o, n); let h = "";
  ch.forEach((c, i) => {
    if (c.t === "=") {
      const s = c.s, first = i === 0, last = i === ch.length - 1;
      const head = n => s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + " …" : s, tail = n => s.length > n ? "… " + s.slice(-n).replace(/^\S*\s+/, "") : s;
      h += esc(first ? tail(32) : last ? head(32) : s.length > 56 ? head(24) + tail(24).slice(1) : s);
    } else h += c.t === "-" ? `<del>${esc(c.s)}</del>` : `<ins>${esc(c.s)}</ins>`;
  });
  return h;
}
$("#v-review").addEventListener("click", e => {
  const all = e.target.closest("[data-all]"); if (all) return all.dataset.all === "accept" ? acceptAll() : revertAll();
  const it = e.target.closest("[data-h]"); if (!it) return;
  const h = H.list.find(x => x.id === +it.dataset.h); if (!h) return;
  const a = e.target.closest("[data-a]");
  if (a) return a.dataset.a === "accept" ? acceptHunk(h) : revertHunk(h);
  focusHunk(h);
});
$("#revpill").onclick = () => { openReview(); gotoHunk(1); };

/* ---------------- keep pending reviews across page reloads ---------------- */
function saveHunks() {
  const out = {};
  for (const h of H.list) { const r = hunkRange(h); if (r) (out[h.path] = out[h.path] || []).push({ old: h.old, now: h.kind === "del" ? null : hunkLines(h), line: r[0], time: h.time, mtime: h.mtime }); }
  store.set("hunks", out);
}
function restoreHunks() {
  const saved = store.get("hunks", {});
  for (const [p, list] of Object.entries(saved)) {
    const f = files.get(p); if (!f) continue;
    const L = docLines(f.doc);
    for (const s of list) {
      let at = -1;
      if (s.now) {   // find the edited lines again, nearest to where they were
        for (let d = 0; d < L.length && at < 0; d++) for (const c of [s.line - d, s.line + d]) if (c >= 0 && c + s.now.length <= L.length && s.now.every((x, k) => L[c + k] === x)) { at = c; break; }
        if (at >= 0) H.list.push(makeHunk(p, s.old, at, at + s.now.length, s.time, s.mtime));
      } else if (s.line <= L.length) H.list.push(makeHunk(p, s.old, s.line, s.line, s.time, s.mtime));
    }
  }
  if (H.list.length) afterHunksChanged();
}

/* ---------------- the same changes on the PDF ---------------- */
// PDF words from before Claude's edits; diffed against the current PDF and kept only where SyncTeX puts the hunks
function setPdfBase(srcMtime) {
  if (!PV.words) { H.base = null; return; }
  H.base = PV.wordsMtime && srcMtime && PV.wordsMtime >= srcMtime ? PV.prevWords : PV.words;
}
let pdfChgRun = 0;
async function computePdfChanges() {
  const run = ++pdfChgRun;
  if (!H.list.length || !PV.words) { H.marks = []; renderChangeMarks(); return; }
  if (Math.max(...H.list.map(h => h.mtime || 0)) > (PV.wordsMtime || 0) + 1e-6) return;   // the PDF has not caught up yet
  const regions = [];
  for (const h of H.list) {
    const r = hunkRange(h); if (!r) continue;
    const lines = h.kind === "del" ? [Math.min(r[0], h.doc.lineCount() - 1)] : Array.from({ length: Math.min(r[1] - r[0], 40) }, (_, k) => r[0] + k);
    for (const l of lines) for (const b of await syncBoxes(h.path, l + 1)) regions.push({ h, page: b.Page, x0: b.h - 3, x1: b.h + b.W + 3, y0: b.v - b.H - 3, y1: b.v + 3 });
    if (run !== pdfChgRun) return;
  }
  const inRegion = m => regions.find(g => g.page === m.page && m.x1 >= g.x0 && m.x0 <= g.x1 && (m.y0 + m.y1) / 2 >= g.y0 && (m.y0 + m.y1) / 2 <= g.y1);
  const marks = [];
  if (H.base) {
    const A = H.base, B = PV.words, ops = diffOps(A.map(w => w.s), B.map(w => w.s), 3000);
    let lastB = -1;
    for (const op of ops) {
      if (op[0] === "=") lastB = op[2];
      else if (op[0] === "+") { const w = B[op[1]]; lastB = op[1]; const g = inRegion(w); if (g) marks.push({ kind: "ins", page: w.page, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1, h: g.h }); }
      else {   // deletion: a caret where the words used to be in the new PDF
        const nb = B[lastB + 1], pb = B[lastB];
        const at = nb && (!pb || nb.page === pb.page) ? { page: nb.page, x: nb.x0 - 1, y0: nb.y0, y1: nb.y1 } : pb ? { page: pb.page, x: pb.x1 + 1, y0: pb.y0, y1: pb.y1 } : null;
        if (!at) continue;
        const m = { kind: "del", page: at.page, x0: at.x, x1: at.x, y0: at.y0, y1: at.y1, text: A[op[1]].s };
        const g = inRegion(m); if (!g) continue;
        const prev = marks[marks.length - 1];
        if (prev && prev.kind === "del" && prev.page === m.page && Math.abs(prev.x0 - m.x0) < .5 && Math.abs(prev.y0 - m.y0) < .5) prev.text += " " + m.text;
        else marks.push({ ...m, h: g.h });
      }
    }
  }
  // hunks with no word-level evidence (no baseline, or only layout changed): tint their SyncTeX boxes
  for (const h of H.list) if (!marks.some(m => m.h === h)) for (const g of regions.filter(g => g.h === h)) marks.push({ kind: "box", page: g.page, x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, h });
  H.marks = mergeMarks(marks);
  renderChangeMarks();
  const a = H.announce;   // Claude's new edit: show it on the PDF with its card
  if (a && H.list.includes(a)) { H.announce = null; H.marks.some(m => m.h === a) ? showChangeOnPdf(a) : focusHunk(a, { noFocus: true }); }
}
function mergeMarks(ms) {   // join neighbouring inserted words on one line into one rectangle
  const out = [];
  for (const m of ms) {
    const p = out[out.length - 1];
    if (p && m.kind === "ins" && p.kind === "ins" && p.h === m.h && p.page === m.page && Math.abs(p.y1 - m.y1) < 2 && m.x0 - p.x1 < 12 && m.x0 >= p.x0) {
      p.x1 = Math.max(p.x1, m.x1); p.y0 = Math.min(p.y0, m.y0); p.y1 = Math.max(p.y1, m.y1);
    } else out.push({ ...m });
  }
  return out;
}
function showChangeOnPdf(h, noScroll) {
  const ms = H.marks.filter(m => m.h === h); if (!ms.length) return;
  const m = ms[0], p = PV.pages[m.page - 1]; if (!p) return;
  const s = PV.scale;
  if (!noScroll) {
    viewer.scrollTop = p.box.offsetTop + m.y0 * s - viewer.clientHeight / 4;
    if (viewer.scrollWidth > viewer.clientWidth) viewer.scrollLeft = p.box.offsetLeft + m.x0 * s - 40;
  }
  document.querySelectorAll(".pchg.cur, .pdel.cur").forEach(e => e.classList.remove("cur"));
  document.querySelectorAll(`[data-hk="${h.id}"]`).forEach(e => e.classList.add("cur"));
  openCard(h);
}

/* ---------------- suggestion card on the PDF: old and new text, Accept / Reject ---------------- */
// Opens under the change when Claude's edit lands, or when you click a change on the PDF. The file already
// holds the new text (so the PDF shows it); Reject puts the old text back.
const CARD_W = 360;
function openCard(h) {
  if (!H.card) {
    const e = el("div", "sugg");
    e.addEventListener("mousedown", ev => { if (ev.target.closest("button, a")) ev.preventDefault(); });
    e.addEventListener("click", ev => {
      const a = ev.target.closest("[data-a]"), c = H.card; if (!a || !c) return;
      ({ accept: () => acceptHunk(c.h, true), revert: () => revertHunk(c.h, true), prev: () => gotoHunk(-1, { noFocus: true }),
         next: () => gotoHunk(1, { noFocus: true }), src: () => focusHunk(c.h), close: closeCard,
         view: () => { c.h.view = splitView(c.h) ? "inline" : "split"; placeCard(); } })[a.dataset.a]();
    });
    H.card = { el: e };
  }
  H.card.h = h;
  placeCard();
}
function closeCard() { if (H.card) { H.card.el.remove(); H.card = null; } }
// how much an edit changed, counting real words only: citation keys, labels, commands and punctuation don't count.
// share: the part of the words that changed; runs: separate stretches of change.
function editStats(old, now) {
  const strip = t => t.replace(/\\(?:cite[a-z]*|[a-z]*ref|label)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, " ");
  const a = tokens(strip(old)), b = tokens(strip(now)), word = t => /^[A-Za-z0-9À-ɏ]+$/.test(t);
  let same = 0, runs = 0, inRun = false;
  for (const op of diffOps(a, b, 2000)) {
    const t = op[0] === "+" ? b[op[1]] : a[op[1]];
    if (!word(t)) continue;
    if (op[0] === "=") { same++; inRun = false; } else if (!inRun) { runs++; inRun = true; }
  }
  const words = Math.max(1, a.filter(word).length, b.filter(word).length);
  return { share: 1 - same / words, runs, words };
}
// A rewrite reads best as the old and new text in full; a small edit, as a word diff. Rewrite: over 40% of the words
// changed, or changes scattered all through it (4+ stretches, more than one per 12 words). h.view: the user's own choice.
function rewritten(old, now) { const s = editStats(old, now); return s.share > 0.4 || (s.runs >= 4 && s.runs / s.words > 1 / 12); }
const splitView = h => h.kind === "mod" && (h.view ? h.view === "split" : rewritten(h.old.join("\n"), hunkLines(h).join("\n")));
function cardBody(h) {
  const now = h.kind === "del" ? "" : hunkLines(h).join("\n"), old = h.old.join("\n");
  if (h.kind === "del") return `<del>${esc(old)}</del>`;
  if (h.kind === "add") return `<ins>${esc(now)}</ins>`;
  if (splitView(h)) return `<div class="lab">Before</div><div class="old">${esc(old)}</div><div class="lab">After</div><div>${esc(now)}</div>`;
  return wordChunks(old, now).map(c => c.t === "=" ? esc(c.s) : c.t === "-" ? `<del>${esc(c.s)}</del>` : `<ins>${esc(c.s)}</ins>`).join("");
}
function placeCard() {   // (re)draw the card under its change; called whenever the marks or the zoom change
  const c = H.card; if (!c) return;
  const h = c.h, r = hunkRange(h);
  if (!H.list.includes(h) || !r) return closeCard();
  const ms = H.marks.filter(m => m.h === h);
  if (!ms.length || !PV.pages[ms[0].page - 1]) { c.el.remove(); return; }   // the PDF has not caught up yet
  const pg = ms[0].page, on = ms.filter(m => m.page === pg), p = PV.pages[pg - 1], s = PV.scale;
  c.el.innerHTML = `<div class="sh"><b>Claude</b><span class="grow">${esc(base(h.path))}:${r[0] + 1} · ${timeAgo(h.time)}</span>
    ${H.list.length > 1 ? `<span class="pos">${H.list.indexOf(h) + 1}/${H.list.length}</span><button class="ib" data-a="prev" title="Previous edit ([)">${icon("up")}</button><button class="ib" data-a="next" title="Next edit (])">${icon("down")}</button>` : ""}
    <button class="ib" data-a="close" title="Close (Esc)">${icon("x")}</button></div>
    <div class="sb${splitView(h) ? " split" : ""}">${cardBody(h)}</div>
    <div class="sf"><a data-a="src">Show in source</a>${h.kind === "mod" ? `<a data-a="view">${splitView(h) ? "Word changes" : "Before and after"}</a>` : ""}<span class="grow"></span>
    <button class="btn small" data-a="revert" title="Put the old text back (⇧⌥⌫)">${icon("undo")} Reject</button>
    <button class="btn small primary" data-a="accept" title="Keep Claude's edit (⌥↩)">${icon("check")} Accept</button></div>`;
  if (c.el.parentNode !== p.box) p.box.appendChild(c.el);
  const x0 = Math.min(...on.map(m => m.x0)), y0 = Math.min(...on.map(m => m.y0)), y1 = Math.max(...on.map(m => m.y1));
  const left = Math.max(4, Math.min(x0 * s - 12, p.w * s - CARD_W - 4)), hgt = c.el.offsetHeight;
  let top = y1 * s + 8;
  if (top + hgt > p.h * s + 6 && y0 * s - hgt - 8 > 0) top = y0 * s - hgt - 8;
  Object.assign(c.el.style, { left: left + "px", top: top + "px", width: CARD_W + "px" });
}
