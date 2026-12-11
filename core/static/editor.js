// Editor: files, tabs, tree, sidebar, saving, outside changes, quick open, polling, shared state.
const files = new Map();             // path -> {doc, mtime, gen, conflict}
let tabs = [], active = null, sources = {}, mainFile = "main.tex", treeKeys = "";
const collapsed = new Set(store.get("collapsed", []));
const isDirty = f => !!f && !f.doc.isClean(f.gen);

const ed = CodeMirror.fromTextArea($("#src"), {
  lineNumbers: true, lineWrapping: true, indentUnit: 2, matchBrackets: true, styleActiveLine: true,
  gutters: ["CodeMirror-linenumbers", "chg-gutter"],
  extraKeys: {
    "Cmd-S": () => save(), "Ctrl-S": () => save(), "Shift-Cmd-S": () => saveAll(), "Shift-Ctrl-S": () => saveAll(),
    "Cmd-Enter": () => toPdf(), "Ctrl-Enter": () => toPdf(), "Cmd-P": () => palette(), "Ctrl-P": () => palette(),
    "Cmd-B": () => toggleSide(), "Ctrl-B": () => toggleSide(),
    "Cmd-F": "findPersistent", "Ctrl-F": "findPersistent", "Alt-Cmd-F": "replace", "Alt-Ctrl-F": "replace",
    "Ctrl-Space": cm => cm.showHint({ hint: texHint, completeSingle: false }),
  },
});
ed.on("changes", () => { refreshDirty(); scheduleWords(); scheduleOutline(); scheduleShare(); });
ed.on("cursorActivity", () => { const c = ed.getCursor(); $("#pos").textContent = `Ln ${c.line + 1}, Col ${c.ch + 1}`; markOutline(); scheduleShare(); });
ed.on("scroll", () => scheduleShare());

async function fetchSrc(path) { const r = await api("/src?f=" + enc(path)); return r.ok ? r.json() : null; }
async function load(path) {
  const d = await fetchSrc(path); if (!d) return null;
  const doc = CodeMirror.Doc(d.text, MD.on ? mdMode() : "stex");
  const f = { doc, mtime: d.mtime, gen: doc.changeGeneration(), conflict: false };
  files.set(path, f);
  return f;
}

// A jump lands in the same place every time: a third of the way down the editor, where the PDF pane shows its target too
// (higher or lower only near the file's ends). CodeMirror estimates the height of lines it has not drawn; when it draws and
// measures them a moment later the text shifts, and its scrollbar can pull the old position back. So look again for a few frames.
let jumps = 0;
function showAt(pos) {
  const id = ++jumps, doc = ed.getDoc();
  (function place(frames) {
    if (id !== jumps || ed.getDoc() !== doc) return;   // a later jump, another file or the user's own scrolling took over
    const s = ed.getScrollInfo(), top = Math.max(0, Math.min(ed.charCoords(pos, "local").top - s.clientHeight / 3, s.height - s.clientHeight));
    if (Math.abs(s.top - top) > 1) ed.scrollTo(null, top);
    if (frames) requestAnimationFrame(() => place(frames - 1));
  })(6);
}
ed.getWrapperElement().addEventListener("wheel", () => jumps++, { passive: true });

async function openFile(path, line, opts = {}) {
  const f = files.get(path) || await load(path);
  if (!f) { toast("Can't open " + path); return false; }
  if (!tabs.includes(path)) tabs.push(path);
  if (active !== path) { ed.swapDoc(f.doc); active = path; CodeMirror.signal(ed, "cursorActivity", ed); refreshSpell(); }
  renderTabs(); renderTree(); renderBanner(); refreshDirty(); scheduleWords(0);
  if (MD.on) mdShow();   // the preview follows the open file
  if (line) {
    const pos = { line: line - 1, ch: opts.ch || 0 };
    ed.setCursor(pos); showAt(pos);
    if (!opts.noFlash) flash(line);
  }
  if (!opts.noFocus) ed.focus();
  store.set("tabs", tabs); store.set("active", active);
  return true;
}

function closeTab(path) {
  const i = tabs.indexOf(path); if (i < 0) return;
  tabs.splice(i, 1);                 // unsaved edits stay in memory; the file keeps its dot in the tree
  if (!tabs.length) tabs.push(mainFile);
  if (active === path) openFile(tabs[Math.min(i, tabs.length - 1)]);
  else { renderTabs(); store.set("tabs", tabs); }
}
function flash(line) { const h = ed.addLineClass(line - 1, "background", "flash"); setTimeout(() => ed.removeLineClass(h, "background", "flash"), 1600); }

function renderTabs() {
  const names = tabs.map(base);
  $("#tabs").innerHTML = tabs.map(p => {
    const f = files.get(p), dup = names.filter(n => n === base(p)).length > 1, dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    const nch = hunksIn(p).length;
    return `<div class="tab ${p === active ? "on" : ""} ${isDirty(f) ? "dirty" : ""}" data-p="${esc(p)}" title="${esc(p)}">
      ${icon(fileIcon(p))}<span>${esc(base(p))}</span>${dup && dir ? `<span class="dir">${esc(dir)}</span>` : ""}
      ${nch ? `<span class="chgc" title="Suggested edits to review">${nch}</span>` : ""}
      ${f && f.conflict ? `<span class="warn" title="Changed on disk">${icon("alert")}</span>` : ""}
      <button class="x" data-close="${esc(p)}" title="Close">${icon("x")}<span class="dot"></span></button></div>`;
  }).join("");
  const on = $("#tabs .tab.on"); if (on) on.scrollIntoView({ block: "nearest", inline: "nearest" });
}
$("#tabs").addEventListener("click", e => {
  const x = e.target.closest("[data-close]"); if (x) { e.stopPropagation(); return closeTab(x.dataset.close); }
  const t = e.target.closest(".tab"); if (t) openFile(t.dataset.p);
});
$("#tabs").addEventListener("auxclick", e => { const t = e.target.closest(".tab"); if (t && e.button === 1) closeTab(t.dataset.p); });

function renderTree() {
  const root = { dirs: {}, files: [] };
  for (const p of Object.keys(sources)) {
    const parts = p.split("/"); let n = root;
    for (const d of parts.slice(0, -1)) n = n.dirs[d] = n.dirs[d] || { dirs: {}, files: [] };
    n.files.push(p);
  }
  const walk = (n, prefix, depth) => {
    let h = "";
    for (const d of Object.keys(n.dirs).sort()) {
      const full = prefix + d, open = !collapsed.has(full);
      h += `<div class="row" data-dir="${esc(full)}" style="--d:${depth}">${icon("chev", "chev" + (open ? " open" : ""))}${icon("folder")}<span>${esc(d)}</span></div>`;
      if (open) h += walk(n.dirs[d], full + "/", depth + 1);
    }
    const order = p => (p === mainFile ? "0" : "1") + p;
    for (const p of n.files.sort((a, b) => order(a).localeCompare(order(b)))) {
      const nch = hunksIn(p).length;
      h += `<div class="row ${p === active ? "on" : ""}" data-p="${esc(p)}" style="--d:${depth}" title="${esc(p)}">${icon(fileIcon(p))}<span>${esc(base(p))}</span>
        ${p === mainFile ? "<em>main</em>" : ""}${nch ? `<em style="color:var(--add)">${nch} edit${nch > 1 ? "s" : ""}</em>` : ""}${isDirty(files.get(p)) ? '<i class="dot"></i>' : ""}</div>`;
    }
    return h;
  };
  $("#tree").innerHTML = walk(root, "", 0);
}
$("#tree").addEventListener("click", e => {
  const r = e.target.closest(".row"); if (!r) return;
  if (r.dataset.dir) { const d = r.dataset.dir; collapsed.has(d) ? collapsed.delete(d) : collapsed.add(d); store.set("collapsed", [...collapsed]); renderTree(); }
  else { openFile(r.dataset.p); if (sideFloats()) toggleSide(); }
});

// sidebar views
function showView(v) {
  const wasHist = !$("#v-history").hidden;
  document.querySelectorAll(".stabs button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  document.querySelectorAll(".view").forEach(el => el.hidden = el.id !== "v-" + v);
  if (v === "history" || wasHist) historyShown(v === "history");
  store.set("view", v);
  if (v === "outline") renderOutline();
  if (v === "review") renderReview();
  if (v === "reading") renderReading();
}
document.querySelectorAll(".stabs button").forEach(b => b.onclick = () => showView(b.dataset.view));
function openReview() { if (document.body.classList.contains("noside")) toggleSide(); showView("review"); }

function refreshDirty() {
  const dirty = [...files.values()].filter(isDirty).length, cur = isDirty(files.get(active));
  const b = $("#savebtn");
  b.disabled = !dirty;
  b.innerHTML = dirty ? `Save${dirty > 1 ? ` <span class="n">${dirty}</span>` : ""}` : "Saved";
  const s = $("#savestate"); s.textContent = cur ? "Unsaved changes" : "Saved"; s.className = "right" + (cur ? " dirty" : "");
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("dirty", isDirty(files.get(t.dataset.p))));
  document.querySelectorAll("#tree .row[data-p]").forEach(r => {
    const want = isDirty(files.get(r.dataset.p)), has = r.querySelector(".dot");
    if (want && !has) r.insertAdjacentHTML("beforeend", '<i class="dot"></i>'); else if (!want && has) has.remove();
  });
}

let wordsT;
function scheduleWords(ms = 400) {
  clearTimeout(wordsT);
  wordsT = setTimeout(() => {
    const t = MD.on ? ed.getValue() : ed.getValue().replace(/(^|[^\\])%.*$/gm, "$1").replace(/\\[a-zA-Z@]+\*?/g, " ").replace(/[{}$\\&~^_[\]]/g, " ");
    const n = (t.match(/[A-Za-z0-9À-ɏ]+(?:['’-][A-Za-z]+)*/g) || []).length + (t.match(/[一-鿿]/g) || []).length;
    $("#words").textContent = `≈ ${n.toLocaleString()} words`;
  }, ms);
}

/* ---------------- saving and outside changes ---------------- */
async function save(path = active, force = false) {
  const f = files.get(path); if (!f) return false;
  if (!isDirty(f) && !force) return true;
  const gen = f.doc.changeGeneration(), text = f.doc.getValue();
  $("#savestate").textContent = "Saving…";
  const r = await api(`/src?f=${enc(path)}&base=${f.mtime}${force ? "&force=1" : ""}`, { method: "POST", body: text });
  if (r.status === 409) { f.conflict = true; renderTabs(); renderBanner(); refreshDirty(); toast(`${base(path)} changed on disk — not saved`); return false; }
  if (!r.ok) { toast("Save failed"); refreshDirty(); return false; }
  f.mtime = (await r.json()).mtime; f.gen = gen; f.conflict = false;
  renderTabs(); renderBanner(); refreshDirty();
  return true;
}
async function saveAll() { for (const [p, f] of files) if (isDirty(f)) await save(p); }

// bring a file up to date with the disk, as minimal edits. Changes the agent marked as its own become reviewable
// hunks; any other change (a git pull, another editor) loads as it is.
async function reloadFromDisk(path, opts = {}) {
  const f = files.get(path), d = await fetchSrc(path); if (!f || !d) return;
  if (d.by === "wait" && !opts.discard) return;   // too new to tell who wrote it: the agent's mark may still be on its way
  const byAgent = !opts.discard && d.by !== "other";
  const n = applyOutside(path, d.text, byAgent);
  f.mtime = d.mtime; f.gen = f.doc.changeGeneration(); f.conflict = false;
  renderTabs(); renderTree(); renderBanner(); refreshDirty(); renderReview();
  if (opts.quiet) return;
  if (n) toast(`Assistant edited ${base(path)} — ${n} change${n > 1 ? "s" : ""} to review`);
  else if (!byAgent && !opts.discard) toast(`${base(path)} changed on disk — loaded`);
}

function renderBanner() {
  const f = files.get(active), b = $("#banner");
  if (!f || !f.conflict) { b.style.display = "none"; return; }
  b.style.display = "flex";
  b.innerHTML = `${icon("alert")}<span><b>${esc(base(active))}</b> changed on disk while you had unsaved edits.</span>
    <button class="btn" id="b-disk">Load the disk version</button><button class="btn primary" id="b-mine">Keep mine and save</button>`;
  $("#b-disk").onclick = () => reloadFromDisk(active, { discard: true });
  $("#b-mine").onclick = () => save(active, true);
}

/* ---------------- build status + polling ---------------- */
let pdfMtime = 0, loadingPdf = false, lastProblems = "", lastFinished = 0;
function renderBuild(s) {
  const pill = $("#build");
  if (MD.on) { pill.className = "pill ok"; pill.innerHTML = `${icon("check")}Live preview`; return; }   // nothing is built
  if (s.running) { pill.className = "pill"; pill.innerHTML = '<span class="spin"></span>Compiling…'; }
  else if (!s.ok) { pill.className = "pill err"; pill.innerHTML = `${icon("alert")}${s.errors.length} error${s.errors.length === 1 ? "" : "s"}`; }
  else { pill.className = "pill ok"; pill.innerHTML = `${icon("check")}Compiled ${new Date((s.finished || s.mtime) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`; }
  const key = s.ok ? "" : JSON.stringify(s.errors);
  if (key !== lastProblems || (s.finished !== lastFinished && !s.ok)) {
    lastProblems = key; lastFinished = s.finished;
    const p = $("#problems");
    if (s.ok) { p.style.display = "none"; return; }
    p.style.display = "block";
    p.innerHTML = `<div class="ph">${icon("alert")}COMPILE ERRORS<button class="ib" id="pclose" title="Hide">${icon("x")}</button></div>` +
      s.errors.map((er, i) => `<div class="prob" data-i="${i}"><span class="loc">${er.file ? esc(er.file + ":" + er.line) : "log"}</span><span>${esc(er.msg)}</span></div>`).join("");
    p.querySelectorAll(".prob").forEach(el => el.onclick = () => { const er = s.errors[+el.dataset.i]; if (er.file) openFile(er.file, er.line); });
    $("#pclose").onclick = () => p.style.display = "none";
  }
}
$("#build").onclick = () => { if ($("#build").classList.contains("err")) $("#problems").style.display = "block"; };

// The server holds each /status until something changes (or a few seconds pass), so this asks again at once.
let statusRev = "";
async function poll() {
  let again = 700;   // after an error: the server may be restarting
  try {
    const s = await (await api("/status?since=" + statusRev)).json();
    statusRev = s.rev; again = 0;
    sources = s.sources;
    const keys = Object.keys(sources).sort().join("|");
    if (keys !== treeKeys) {
      treeKeys = keys; renderTree();
      for (const p of Object.keys(sources)) if (!files.has(p)) await load(p);   // new files, e.g. added by the agent
    }
    for (const [p, f] of files) {
      const disk = sources[p];
      if (disk && disk > f.mtime + 1e-6) {
        if (!isDirty(f)) await reloadFromDisk(p);
        else if (!f.conflict) { f.conflict = true; renderTabs(); renderBanner(); }
      }
    }
    renderBuild(s);
    readingStatus(s.reading);
    if (s.mtime && s.mtime !== pdfMtime && !loadingPdf) { pdfMtime = s.mtime; loadRefs(); if (!PV.src) await loadPdf(); }   // History's diff PDF stays up
  } catch (e) { console.warn(e); const pill = $("#build"); pill.className = "pill err"; pill.innerHTML = icon("alert") + "Server not reachable"; }
  setTimeout(poll, again);
}

/* ---------------- what you're looking at, for the agent ---------------- */
let shareOn = store.get("share", true), shareT, pdfClick = null;
function setShare(on) {
  shareOn = on; store.set("share", on);
  $("#share").classList.toggle("off", !on);
  $("#share").title = on ? "Your assistant can see your file, cursor, selection and PDF page (.editor-state.json). Click to pause."
                         : "Selection sharing is paused. Click to resume.";
  scheduleShare(0);
}
$("#share").onclick = () => setShare(!shareOn);
function scheduleShare(ms = 500) { clearTimeout(shareT); shareT = setTimeout(shareState, ms); }
// the tab in front is the one the agent hears about first (the paper editor or a reader), so say so when it comes forward
addEventListener("focus", () => scheduleShare(50));
document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleShare(50); });
function shareState() {
  if (READER) return shareReading();
  if (!active) return;
  if (!shareOn) return postJSON("/state", { paused: true, time: nowISO() });
  const sel = ed.somethingSelected() ? ed.getSelection() : "", from = ed.getCursor("from"), to = ed.getCursor("to");
  const sc = ed.getScrollInfo(), top = ed.lineAtHeight(sc.top, "local"), bot = ed.lineAtHeight(sc.top + sc.clientHeight, "local");
  postJSON("/state", {
    time: nowISO(), file: active, cursor: { line: ed.getCursor().line + 1, col: ed.getCursor().ch + 1 },
    selection: sel ? { text: sel.slice(0, 3000), fromLine: from.line + 1, toLine: to.line + 1 } : null,
    visibleLines: [top + 1, bot + 1],
    unsaved: [...files].filter(([, f]) => isDirty(f)).map(([p]) => p),
    pdf: { page: PV.pages.length ? currentPage() : null, pages: PV.pages.length, zoomPct: Math.round(PV.scale / CSS_UNITS * 100) },
    pdfClick, pdfSelection: selShare(),
    pendingEdits: H.list.map(h => ({ file: h.path, lines: hunkRange(h) && hunkRange(h).map((x, i) => x + (i ? 0 : 1)) })),
  }).catch(() => {});
}

/* ---------------- quick open ---------------- */
let palSel = 0, palItems = [];
function palette() { $("#pal").style.display = "block"; $("#palin").value = ""; palSel = 0; drawPal(); $("#palin").focus(); }
function closePal() { $("#pal").style.display = "none"; setTimeout(() => ed.focus(), 0); }
function fuzzy(q, p) {   // lower is better; null = no match
  if (!q) return 0;
  const s = p.toLowerCase(); let i = 0, gaps = 0, last = -1;
  for (const c of q.toLowerCase()) { const j = s.indexOf(c, i); if (j < 0) return null; gaps += j - last - 1; last = j; i = j + 1; }
  return gaps - (s.includes(q.toLowerCase()) ? 50 : 0) - (base(s).startsWith(q.toLowerCase()) ? 50 : 0);
}
function drawPal() {
  const q = $("#palin").value.trim(), all = Object.keys(sources);
  palItems = q ? all.map(p => [fuzzy(q, p), p]).filter(x => x[0] !== null).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).map(x => x[1])
               : [...tabs.filter(t => all.includes(t)).reverse(), ...all.filter(p => !tabs.includes(p)).sort()];
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  $("#pallist").innerHTML = palItems.map((p, i) => `<div class="pi ${i === palSel ? "sel" : ""}" data-p="${esc(p)}">${icon(fileIcon(p))}<span>${esc(base(p))}</span><small>${esc(p)}</small></div>`).join("")
    || '<div class="pi"><small>No matching file</small></div>';
  const sel = $("#pallist .sel"); if (sel) sel.scrollIntoView({ block: "nearest" });
}
$("#palin").addEventListener("input", () => { palSel = 0; drawPal(); });
$("#palin").addEventListener("keydown", e => {
  if (e.key === "ArrowDown") { palSel = Math.min(palSel + 1, palItems.length - 1); drawPal(); e.preventDefault(); }
  else if (e.key === "ArrowUp") { palSel = Math.max(palSel - 1, 0); drawPal(); e.preventDefault(); }
  else if (e.key === "Enter") { e.preventDefault(); const p = palItems[palSel]; closePal(); if (p) openFile(p); }
  else if (e.key === "Escape") { e.preventDefault(); closePal(); }
});
$("#pallist").addEventListener("click", e => { const it = e.target.closest(".pi[data-p]"); if (it) { closePal(); openFile(it.dataset.p); } });
$("#pal").addEventListener("mousedown", e => { if (e.target.id === "pal") closePal(); });

function toggleSide() { document.body.classList.toggle("noside"); store.set("side", !document.body.classList.contains("noside")); }
$("#tgside").onclick = toggleSide;
// in narrower windows the sidebar floats over the editor; a click anywhere else puts it away
const sideFloats = () => !document.body.classList.contains("noside") && getComputedStyle($("#side")).position === "absolute";
document.addEventListener("mousedown", e => { if (sideFloats() && !e.target.closest("#side, #tgside, #revpill, #menu")) toggleSide(); });
$("#quick").onclick = palette;
$("#savebtn").onclick = () => saveAll();
$("#helpbtn").onclick = e => { e.stopPropagation(); const h = $("#help"); h.style.display = h.style.display === "block" ? "none" : "block"; };
document.addEventListener("click", e => { if (!e.target.closest("#help")) $("#help").style.display = "none"; });
addEventListener("keydown", e => {
  const mod = e.metaKey || e.ctrlKey, inEditor = e.target.closest && e.target.closest(".CodeMirror, textarea, input");
  if (READER && mod && /^[ps]$/i.test(e.key)) e.preventDefault();   // the reader has no sources to open or save
  else if (mod && e.key.toLowerCase() === "p" && !inEditor) { e.preventDefault(); palette(); }
  else if (mod && e.key.toLowerCase() === "s" && !inEditor) { e.preventDefault(); e.shiftKey ? saveAll() : save(); }
  else if (mod && e.key.toLowerCase() === "b" && !inEditor) { e.preventDefault(); toggleSide(); }
});
addEventListener("beforeunload", e => { if ([...files.values()].some(isDirty)) { e.preventDefault(); e.returnValue = ""; } });

/* ---------------- sidebar width: drag its edge, as narrow as you like; let go under 40px and it folds away (⌘B or a button brings it back) ---------------- */
const sideEl = $("#side"), SIDE_FOLD = 40;
{ const w = store.get("sidew", null); if (w) sideEl.style.width = w + "px"; }
$("#sidegrip").addEventListener("mousedown", e => {
  e.preventDefault(); $("#sidegrip").classList.add("drag");
  const left = sideEl.getBoundingClientRect().left, was = sideEl.style.width;
  const move = ev => { sideEl.style.width = Math.round(Math.max(0, Math.min(innerWidth * 0.6, ev.clientX - left))) + "px"; };
  const up = () => { removeEventListener("mousemove", move); removeEventListener("mouseup", up); $("#sidegrip").classList.remove("drag");
    const w = sideEl.getBoundingClientRect().width;
    if (w >= SIDE_FOLD) return store.set("sidew", w);
    sideEl.style.width = parseFloat(was) >= SIDE_FOLD ? was : "";   // fold it, and reopen at the width it had
    toggleSide(); };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});
$("#sidegrip").addEventListener("dblclick", () => { sideEl.style.width = ""; store.set("sidew", null); });

/* ---------------- split divider ---------------- */
const edpane = $("#edpane");
{ const w = store.get("split", null); if (w) edpane.style.flexBasis = w + "px"; }
$("#divider").addEventListener("mousedown", e => {
  e.preventDefault(); $("#divider").classList.add("drag");
  const left = edpane.getBoundingClientRect().left;
  const move = ev => { edpane.style.flexBasis = Math.max(240, Math.min(innerWidth - 280 - left, ev.clientX - left)) + "px"; ed.refresh(); };
  const up = () => { removeEventListener("mousemove", move); removeEventListener("mouseup", up); $("#divider").classList.remove("drag");
    store.set("split", edpane.getBoundingClientRect().width); };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});
