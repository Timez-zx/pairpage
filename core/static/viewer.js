// PDF viewer: lazy page rendering, zoom at the pointer, area zoom, magnifier, pan, SyncTeX,
// the words on each page (for quotes and change highlights), and the overlay layers.
const CSS_UNITS = 96 / 72, PAD = 16;
const viewer = $("#viewer"), pagesEl = $("#pages");
// src: the PDF to show instead of the paper (History's diff PDF: {id, url}); shown: the id of the one on screen (null: the paper)
const PV = { pdf: null, pages: [], mode: store.get("zoom", "width"), scale: 1, version: 0, tool: null, words: null, prevWords: null, liveWords: null, wordsMtime: 0, range: {}, src: null, shown: null };
const clampScale = s => Math.max(0.2, Math.min(12, s));

async function loadPdf() {
  loadingPdf = true;
  const mt = pdfMtime, src = PV.src;
  try {
    const pdf = await pdfjsLib.getDocument({ url: src ? src.url : "/pdf?t=" + Date.now() }).promise;
    if (PV.src !== src) { pdf.destroy(); return; }   // something else was picked meanwhile
    const sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) { const vp = (await pdf.getPage(i)).getViewport({ scale: 1 }); sizes.push({ w: vp.width, h: vp.height }); }
    const same = PV.pages.length === sizes.length && sizes.every((s, i) => Math.abs(s.w - PV.pages[i].w) < .5 && Math.abs(s.h - PV.pages[i].h) < .5);
    const old = PV.pdf; PV.pdf = pdf; PV.shown = src ? src.id : null; PV.version++; syncCache.clear(); readBar();
    if (!same) buildPages(sizes);
    $("#pgtot").textContent = "/ " + sizes.length;
    renderVisible();
    if (old) setTimeout(() => old.destroy(), 3000);
    const words = await extractWords(pdf);
    if (PV.pdf !== pdf) return;
    PV.wordsOf = PV.shown;   // whose words these are (the PDF is on screen before its words are read)
    if (src) PV.words = words;   // the paper's words stay the baseline for the agent's edits
    else { PV.prevWords = PV.liveWords; PV.liveWords = PV.words = words; PV.wordsMtime = mt; }
    PV.range = pageRanges(words); clearSel();
    computePdfChanges(); computeHistMarks(); drawNotes();
    if (src) isReadId(src.id) ? readShown() : diffShown();
  } catch (e) { console.warn(e); } finally { loadingPdf = false; }
}

// Every word on every page with its box in PDF points (top-left origin). pdf.js gives one item per
// line, so word positions are estimated: glyph widths measured in a serif font (scaled per PDF font),
// and the rest of the line width shared by the spaces, as TeX stretches spaces to justify a line.
const MC = document.createElement("canvas").getContext("2d");
MC.font = "100px 'Times New Roman', Times, serif";
const em = s => MC.measureText(s).width / 100;
async function extractWords(pdf) {
  const items = [], samples = {};
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i), vp = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim() || !it.width) continue;
      const [a, b, c, d, e, f] = it.transform;
      if (Math.abs(b) > 0.01 * Math.abs(a)) continue;        // rotated text
      const [x, y] = vp.convertToViewportPoint(e, f), fh = Math.hypot(c, d) || it.height || 10;
      items.push({ page: i, str: it.str, W: it.width, x, y, fh, font: it.fontName });
      const t = it.str.trim();
      if (!/\s/.test(t) && t.length > 2) (samples[it.fontName] = samples[it.fontName] || []).push(it.width / (em(t) * fh));
    }
  }
  const ratio = {};
  for (const [k, v] of Object.entries(samples)) { v.sort((p, q) => p - q); ratio[k] = v[v.length >> 1]; }
  const out = [];
  for (const it of items) {
    const toks = it.str.match(/\S+|\s+/g), words = toks.filter(t => /\S/.test(t)), S = toks.length - words.length;
    const r = ratio[it.font] || 1.08, G = words.reduce((s, w) => s + em(w) * it.fh * r, 0);
    let sp = S ? (it.W - G) / S : 0, k = 1;
    if (!S) k = it.W / G;
    else if (sp < 0.12 * it.fh || sp > 1.6 * it.fh) { sp = 0.33 * it.fh; k = Math.max(0.3, (it.W - S * sp) / G); }
    let cx = it.x;
    for (const t of toks) {
      if (!/\S/.test(t)) { cx += sp; continue; }
      const w = em(t) * it.fh * r * k;
      out.push({ s: t, page: it.page, x0: cx, x1: cx + w, y0: it.y - it.fh * 0.78, y1: it.y + it.fh * 0.22 });
      cx += w;
    }
  }
  return out;
}
const wordsIn = (page, r) => (PV.words || []).filter(w => w.page === page && (w.x0 + w.x1) / 2 >= r[0] && (w.x0 + w.x1) / 2 <= r[2] && (w.y0 + w.y1) / 2 >= r[1] && (w.y0 + w.y1) / 2 <= r[3]);
const pageRanges = W => { const r = {}; W.forEach((w, i) => { (r[w.page] = r[w.page] || [i, i])[1] = i + 1; }); return r; };
// the word at (x, y) on page n, in PDF points; loose: the nearest word (a line away weighs more than a column away)
function wordAt(n, x, y, loose) {
  const W = PV.words, r = PV.range[n]; if (!W || !r) return -1;
  let best = -1, bd = Infinity;
  for (let i = r[0]; i < r[1]; i++) {
    const w = W[i], d = Math.max(w.y0 - y, 0, y - w.y1) * 4 + Math.max(w.x0 - x, 0, x - w.x1);
    if (d < bd) { bd = d; best = i; if (!d) break; }
  }
  return loose || bd <= 3 ? best : -1;
}
const bboxOf = ws => ws.length ? [Math.min(...ws.map(w => w.x0)), Math.min(...ws.map(w => w.y0)), Math.max(...ws.map(w => w.x1)), Math.max(...ws.map(w => w.y1))] : null;

function buildPages(sizes) {
  const anchor = PV.pages.length ? currentPage() : 1, top = PV.pages.length ? viewer.scrollTop : 0;
  pagesEl.replaceChildren();
  PV.pages = sizes.map((s, i) => {
    const box = document.createElement("div"); box.className = "page"; box.dataset.n = i + 1;
    box.innerHTML = `<span class="pnum">${i + 1}</span><div class="layer chg-layer"></div><div class="layer hist-layer"></div><div class="layer note-layer"></div><div class="layer sel-layer"></div>`;
    pagesEl.appendChild(box);
    return { w: s.w, h: s.h, box, chg: box.querySelector(".chg-layer"), hist: box.querySelector(".hist-layer"), note: box.querySelector(".note-layer"), sel: box.querySelector(".sel-layer"), canvas: null, rs: 0, rv: 0, task: null, want: null, hi: null };
  });
  computeScale(); layout();
  viewer.scrollTop = top && anchor <= PV.pages.length ? top : 0;
  renderChangeMarks(); drawHistMarks();
}

function computeScale() {
  if (!PV.pages.length) return;
  const w = Math.max(...PV.pages.map(p => p.w)), h = Math.max(...PV.pages.map(p => p.h));
  const aw = viewer.clientWidth - 2 * PAD - 24, ah = viewer.clientHeight - 2 * PAD;
  PV.scale = clampScale(PV.mode === "width" ? aw / w : PV.mode === "page" ? Math.min(aw / w, ah / h) : +PV.mode);
}
function layout() {
  for (const p of PV.pages) { p.box.style.width = p.w * PV.scale + "px"; p.box.style.height = p.h * PV.scale + "px"; }
  updateZoomUI(); placeCard(); placeHistCard(); placeNoteCard();
}
function updateZoomUI() {
  const sel = $("#zoomsel"), pct = Math.round(PV.scale / CSS_UNITS * 100), cust = $("#zcustom");
  if (PV.mode === "width" || PV.mode === "page") { sel.value = PV.mode; cust.hidden = true; }
  else if ([...sel.options].some(o => o.value === String(pct))) { sel.value = String(pct); cust.hidden = true; }
  else { cust.hidden = false; cust.textContent = pct + "%"; sel.value = "custom"; }
}
function currentPage() {
  const mid = viewer.scrollTop + viewer.clientHeight / 2;
  for (const p of PV.pages) if (p.box.offsetTop + p.box.offsetHeight + 6 >= mid) return +p.box.dataset.n;
  return PV.pages.length;
}

function renderVisible() {
  const vh = viewer.clientHeight, top = viewer.scrollTop - vh, bot = viewer.scrollTop + 2 * vh;
  for (const p of PV.pages) {
    const y = p.box.offsetTop, h = p.box.offsetHeight;
    if (y + h >= top && y <= bot) { if (p.rs !== PV.scale || p.rv !== PV.version) renderPage(p); }
    else if (p.canvas && (y + h < top - 3 * vh || y > bot + 3 * vh)) { p.canvas.remove(); p.canvas = null; p.rs = 0; p.rv = 0; }
  }
  if (document.activeElement !== $("#pgin")) $("#pgin").value = currentPage();
}
async function renderPage(p) {
  const want = { s: PV.scale, v: PV.version, pdf: PV.pdf };
  if (p.want && p.want.s === want.s && p.want.v === want.v) return;
  if (p.task) { try { p.task.cancel(); } catch {} }
  p.want = want;
  try {
    const pg = await want.pdf.getPage(+p.box.dataset.n);
    if (p.want !== want) return;
    let dpr = window.devicePixelRatio || 1;
    const cw = p.w * want.s, ch = p.h * want.s, maxPx = 16e6;
    if (cw * ch * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (cw * ch));
    const vp = pg.getViewport({ scale: want.s * dpr });
    const c = document.createElement("canvas");
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    p.task = pg.render({ canvasContext: c.getContext("2d"), viewport: vp });
    await p.task.promise;
    p.task = null;
    if (p.want !== want) return;
    if (p.canvas) p.canvas.replaceWith(c); else p.box.prepend(c);
    p.canvas = c; p.rs = want.s; p.rv = want.v; p.want = null;
  } catch (e) { if (p.want === want) p.want = null; p.task = null; }
}

let renderT, rafPending = false;
const scheduleRender = (ms = 120) => { clearTimeout(renderT); renderT = setTimeout(renderVisible, ms); };
viewer.addEventListener("scroll", () => {
  if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; renderVisible(); }); }
  scheduleShare(800);
});
new ResizeObserver(() => { if (!PV.pages.length) return; const r = viewer.getBoundingClientRect(); setZoom(PV.mode, r.left + r.width / 2, r.top + 1, true); }).observe(viewer);

// client point -> page + position in PDF points
function locate(cx, cy, strict) {
  let best = null, bestD = Infinity;
  for (const p of PV.pages) {
    const r = p.box.getBoundingClientRect();
    const d = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
    if (d < bestD) { bestD = d; best = { p, r }; }
    if (d === 0) break;
  }
  if (!best) return null;
  const { p, r } = best, inside = cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
  if (strict && !inside) return null;
  return { p, r, inside, n: +p.box.dataset.n, x: (cx - r.left) / PV.scale, y: (cy - r.top) / PV.scale };
}

function setZoom(mode, cx, cy, quiet) {
  if (!PV.pages.length) return;
  const vr = viewer.getBoundingClientRect();
  if (cx == null) { cx = vr.left + vr.width / 2; cy = vr.top + vr.height / 2; }
  const a = locate(cx, cy);
  PV.mode = mode; computeScale(); layout();
  if (a) {
    viewer.scrollLeft = a.p.box.offsetLeft + a.x * PV.scale - (cx - vr.left);
    viewer.scrollTop = a.p.box.offsetTop + a.y * PV.scale - (cy - vr.top);
  }
  scheduleRender(quiet ? 60 : 140);
  if (typeof mode === "string" || !quiet) store.set("zoom", typeof mode === "string" ? mode : PV.scale);
}
const STEPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 600, 800];
function stepZoom(dir, cx, cy) {
  const pct = PV.scale / CSS_UNITS * 100;
  const next = dir > 0 ? STEPS.find(s => s > pct + 1) || 800 : [...STEPS].reverse().find(s => s < pct - 1) || 25;
  setZoom(next / 100 * CSS_UNITS, cx, cy);
}
$("#zin").onclick = () => stepZoom(1);
$("#zout").onclick = () => stepZoom(-1);
$("#zoomsel").onchange = e => { const v = e.target.value; if (v === "custom") return; setZoom(v === "width" || v === "page" ? v : +v / 100 * CSS_UNITS); viewer.focus(); };
$("#pgin").addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  const n = Math.max(1, Math.min(PV.pages.length, parseInt(e.target.value) || 1));
  viewer.scrollTop = PV.pages[n - 1].box.offsetTop - 8; viewer.focus();
});
viewer.addEventListener("wheel", e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const k = e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 30 ? 0.012 : 0.0025;   // trackpad pinch vs wheel
  const f = Math.max(0.8, Math.min(1.25, Math.exp(-e.deltaY * k)));
  setZoom(clampScale(PV.scale * f), e.clientX, e.clientY, true);
}, { passive: false });
function scrollToPdf(page, y, x) {
  const p = PV.pages[page - 1]; if (!p) return;
  viewer.scrollTop = p.box.offsetTop + y * PV.scale - viewer.clientHeight / 3;
  if (x != null && viewer.scrollWidth > viewer.clientWidth) viewer.scrollLeft = p.box.offsetLeft + x * PV.scale - 40;
}

/* ---------------- keys, tools ---------------- */
let overViewer = false, spaceDown = false, lastMouse = null;
viewer.addEventListener("mouseenter", () => overViewer = true);
viewer.addEventListener("mouseleave", () => { overViewer = false; hideLoupe(); });
addEventListener("keydown", e => {
  const typing = e.target.closest && (e.target.closest(".CodeMirror") || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName));
  if (typing) return;
  if (!(overViewer || document.activeElement === viewer || document.activeElement === mdview)) return;
  if (MD.on && !/^(\[|\]|h|H|Escape|Enter|Backspace)$/.test(e.key)) return;   // the Markdown preview has no zoom, pan or magnifier
  const mod = e.metaKey || e.ctrlKey, at = lastMouse ? [lastMouse.clientX, lastMouse.clientY] : [];
  if (e.key === "+" || e.key === "=") { e.preventDefault(); stepZoom(1, ...at); }
  else if (e.key === "-" || e.key === "_") { e.preventDefault(); stepZoom(-1, ...at); }
  else if (e.key === "0" && !mod) { e.preventDefault(); setZoom("width"); }
  else if (e.key === " " && !spaceDown) { e.preventDefault(); spaceDown = true; viewer.classList.add("grab"); }
  else if (e.key === "Alt") { if (lastMouse) showLoupe(lastMouse.clientX, lastMouse.clientY); }
  else if (SEL && mod && e.key.toLowerCase() === "c") { e.preventDefault(); copySel(); }
  else if (e.key.toLowerCase() === "h" && !mod) { e.preventDefault(); toggleChanges(); }
  else if ((e.key === "]" || e.key === "[") && !mod) { e.preventDefault(); const d = e.key === "]" ? 1 : -1; readingShown() ? stepNote(d) : !H.list.length && histOn() ? stepHist(d) : gotoHunk(d, { noFocus: true }); }
  else if (H.card && e.altKey && e.key === "Enter") { e.preventDefault(); acceptHunk(H.card.h, true); }
  else if (H.card && e.altKey && e.shiftKey && e.key === "Backspace") { e.preventDefault(); revertHunk(H.card.h, true); }
  else if (e.key === "Escape") { if (H.card) closeCard(); else if (HI.card) closeHistCard(); else if (RD.card) closeNoteCard(); else if (SEL) clearSel(); else setTool(null); }
});
addEventListener("keyup", e => {
  if (e.key === " ") { spaceDown = false; viewer.classList.remove("grab"); }
  if (e.key === "Alt" && PV.tool !== "loupe") hideLoupe();
});
function setTool(t) {
  PV.tool = PV.tool === t ? null : t;
  $("#tarea").classList.toggle("on", PV.tool === "area"); $("#tloupe").classList.toggle("on", PV.tool === "loupe");
  viewer.classList.toggle("area", PV.tool === "area"); viewer.classList.toggle("loupe", PV.tool === "loupe");
  if (PV.tool !== "loupe") hideLoupe();
  if (PV.tool) { viewer.classList.remove("txt"); clearSel(); }
}
$("#tarea").onclick = () => setTool("area");
$("#tloupe").onclick = () => setTool("loupe");
function toggleChanges(force) {
  const hide = force != null ? !force : !document.body.classList.contains("hidechg");
  document.body.classList.toggle("hidechg", hide); $("#tchg").classList.toggle("on", !hide); store.set("showchg", !hide);
}
$("#tchg").onclick = () => toggleChanges();
$("#cprev").onclick = () => gotoHunk(-1);
$("#cnext").onclick = () => gotoHunk(1);

/* ---------------- drag: select text, box an area, pan, area zoom ---------------- */
// Plain drag over text selects words (reading order); plain drag on blank space boxes an area. Either one
// shows up in the agent's prompt (core/context.py); ⌘C copies. Shift+drag zooms, Space+drag pans.
let drag = null, pan = null, dragged = false;
const zb = $("#zoombox"), sb = $("#selbox");
viewer.addEventListener("mousedown", e => {
  if (e.target.closest(".sugg")) return;
  viewer.focus({ preventScroll: true });
  if (H.card && !e.target.closest("[data-hk]")) closeCard();   // a click elsewhere closes the edit card
  if (HI.card && !e.target.closest("[data-hi]")) closeHistCard();
  dragged = false;
  if (spaceDown || e.button === 1) {
    e.preventDefault(); pan = { x: e.clientX, y: e.clientY, l: viewer.scrollLeft, t: viewer.scrollTop }; viewer.classList.add("grabbing"); return;
  }
  if (e.button !== 0) return;
  clearSel();
  let kind = e.shiftKey || PV.tool === "area" ? "area" : null;
  const a = locate(e.clientX, e.clientY, kind !== "area"); if (!a) return;
  if (!kind) {
    const i = wordAt(a.n, a.x, a.y);
    if (i >= 0) { e.preventDefault(); hideLoupe(); drag = { x: e.clientX, y: e.clientY, kind: "text", a, i }; return; }
    kind = "box";
  }
  e.preventDefault(); hideLoupe();
  drag = { x: e.clientX, y: e.clientY, kind, a, box: kind === "area" ? zb : sb };
  Object.assign(drag.box.style, { display: kind === "box" ? "none" : "block", left: e.clientX + "px", top: e.clientY + "px", width: 0, height: 0 });
});
addEventListener("mousemove", e => {
  if (pan) { viewer.scrollLeft = pan.l - (e.clientX - pan.x); viewer.scrollTop = pan.t - (e.clientY - pan.y); dragged = true; return; }
  if (!drag) return;
  if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) dragged = true;
  if (drag.kind === "text") {
    if (!dragged) return;
    const vr = viewer.getBoundingClientRect();
    if (e.clientY > vr.bottom - 20) viewer.scrollTop += 14; else if (e.clientY < vr.top + 20) viewer.scrollTop -= 14;
    const a = locate(e.clientX, e.clientY); if (!a) return;
    const j = wordAt(a.n, Math.max(0, Math.min(a.p.w, a.x)), Math.max(0, Math.min(a.p.h, a.y)), true);
    if (j >= 0 && (!SEL || SEL.b !== j)) { SEL = { a: drag.i, b: j }; renderSel(); }
    return;
  }
  let x = e.clientX, y = e.clientY;
  if (drag.kind !== "area") { const r = drag.a.p.box.getBoundingClientRect(); x = Math.max(r.left, Math.min(r.right, x)); y = Math.max(r.top, Math.min(r.bottom, y)); }
  if (drag.kind === "box" && !dragged) return;
  Object.assign(drag.box.style, { display: "block", left: Math.min(x, drag.x) + "px", top: Math.min(y, drag.y) + "px", width: Math.abs(x - drag.x) + "px", height: Math.abs(y - drag.y) + "px" });
});
addEventListener("mouseup", e => {
  if (pan) { pan = null; viewer.classList.remove("grabbing"); return; }
  if (!drag) return;
  const d = drag; drag = null; if (d.box) d.box.style.display = "none";
  if (d.kind === "text") { if (SEL) locateSel(); return; }
  if (d.kind === "box") {
    const p = d.a.p, r = p.box.getBoundingClientRect(), s = PV.scale;
    const cx = Math.max(r.left, Math.min(r.right, e.clientX)), cy = Math.max(r.top, Math.min(r.bottom, e.clientY));
    const x0 = (Math.min(cx, d.x) - r.left) / s, x1 = (Math.max(cx, d.x) - r.left) / s, y0 = (Math.min(cy, d.y) - r.top) / s, y1 = (Math.max(cy, d.y) - r.top) / s;
    if (dragged && x1 - x0 > 6 && y1 - y0 > 6) { SEL = { page: d.a.n, rect: [x0, y0, x1, y1] }; renderSel(); locateSel(); }
    return;
  }
  const w = Math.abs(e.clientX - d.x), h = Math.abs(e.clientY - d.y);
  if (PV.tool === "area") setTool(null);
  if (w < 8 || h < 8) return;
  const a = locate((e.clientX + d.x) / 2, (e.clientY + d.y) / 2); if (!a) return;
  const s = PV.scale, L = Math.min(e.clientX, d.x) - a.r.left, T = Math.min(e.clientY, d.y) - a.r.top;
  zoomToRect(a.n, [L / s, T / s, (L + w) / s, (T + h) / s]);
});
function zoomToRect(page, rect) {   // rect in PDF points
  const p = PV.pages[page - 1]; if (!p) return;
  const vr = viewer.getBoundingClientRect(), w = (rect[2] - rect[0]) * PV.scale, h = (rect[3] - rect[1]) * PV.scale;
  PV.mode = clampScale(PV.scale * Math.min(vr.width / w, vr.height / h) * 0.92); computeScale(); layout();
  viewer.scrollLeft = p.box.offsetLeft + (rect[0] + rect[2]) / 2 * PV.scale - vr.width / 2;
  viewer.scrollTop = p.box.offsetTop + (rect[1] + rect[3]) / 2 * PV.scale - vr.height / 2;
  scheduleRender(); store.set("zoom", PV.scale);
}
viewer.addEventListener("mousemove", e => {   // text cursor over words
  if (drag || pan || PV.tool || spaceDown) return;
  const a = locate(e.clientX, e.clientY, true);
  viewer.classList.toggle("txt", !!a && wordAt(a.n, a.x, a.y) >= 0);
});

/* ---------------- the selection ---------------- */
let SEL = null;   // {a, b}: word indices, in either order; or {page, rect} for a box; .src = its source lines
const selWords = () => !SEL || SEL.rect || !PV.words ? [] : PV.words.slice(Math.min(SEL.a, SEL.b), Math.max(SEL.a, SEL.b) + 1);
function selLines(ws) {   // the selected words merged into one box per printed line
  const out = [];
  for (const w of ws) {
    const l = out[out.length - 1];
    if (l && l.page === w.page && Math.abs(l.y1 - w.y1) < 1.5 && w.x0 >= l.x1 - 1) { l.x1 = w.x1; l.y0 = Math.min(l.y0, w.y0); l.y1 = Math.max(l.y1, w.y1); }
    else out.push({ page: w.page, x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 });
  }
  return out;
}
function selText() {   // words joined; a hyphen at a line end joins the halves
  const ws = selWords();
  return ws.map((w, i) => {
    const nx = ws[i + 1]; if (!nx) return w.s;
    const eol = nx.page !== w.page || Math.abs(nx.y1 - w.y1) > 1.5;
    return eol && /[a-z]-$/i.test(w.s) ? w.s.slice(0, -1) : w.s + " ";
  }).join("");
}
function clearSel() { if (!SEL) return; SEL = null; renderSel(); }
function renderSel() {
  for (const p of PV.pages) p.sel.replaceChildren();
  scheduleShare(400);
  if (!SEL) return;
  let lines;
  if (SEL.rect) lines = [{ page: SEL.page, x0: SEL.rect[0], y0: SEL.rect[1], x1: SEL.rect[2], y1: SEL.rect[3] }];
  else lines = selLines(selWords());
  if (!lines.length) return;
  for (const l of lines) {
    const p = PV.pages[l.page - 1]; if (!p) continue;
    const e = document.createElement("div"); e.className = SEL.rect ? "psbox" : "psel";
    if (SEL.rect) pct(e, p, l.x0, l.y0, l.x1, l.y1); else pct(e, p, l.x0 - 1, l.y0 - 1, l.x1 + 1, l.y1 + 1);
    p.sel.appendChild(e);
  }
}
async function locateSel() {   // the source lines of the selection, for the shared state (and the agent's prompt hook)
  const s = SEL; if (!s || PV.shown) return;   // another PDF is on screen (History's changes, or one opened for reading): no source lines
  let a, b;
  if (s.rect) a = b = await sourceAt(s.page, (s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2, -1);
  else {
    const i = Math.min(s.a, s.b), j = Math.max(s.a, s.b);
    [a, b] = await Promise.all([sourceAt(PV.words[i].page, 0, 0, i), sourceAt(PV.words[j].page, 0, 0, j)]);
  }
  if (SEL !== s || !a) return;
  s.src = { file: a.file, line: a.line, toLine: b && b.file === a.file ? Math.max(a.line, b.line) : a.line };
  scheduleShare(0);
}
let copyText = null;
function copySel() {   // through a copy event, which needs no clipboard permission (the async API can be blocked)
  const t = selText(); if (!t) return;
  copyText = t; const ok = document.execCommand("copy"); copyText = null;
  toast(ok ? "Copied" : "Could not copy");
}
const selShare = () => MD.on ? MD.sel : !SEL ? null : Object.assign(SEL.rect ? { page: SEL.page, box: SEL.rect.map(Math.round), src: SEL.src || null }
  : { page: PV.words[Math.min(SEL.a, SEL.b)].page, text: selText().slice(0, 3000), src: SEL.src || null }, readingShown() ? { doc: RD.name } : {});
document.addEventListener("copy", e => {   // Edit > Copy copies the PDF selection unless a text field has focus
  const t = e.target;
  if (copyText == null && (!SEL || SEL.rect || (t.closest && (t.closest(".CodeMirror") || /INPUT|TEXTAREA/.test(t.tagName))))) return;
  e.clipboardData.setData("text/plain", copyText ?? selText()); e.preventDefault();
});
pagesEl.addEventListener("click", e => {
  const m = e.target.closest("[data-hk]"); if (!m || dragged || PV.tool) return;
  const h = H.list.find(x => x.id === +m.dataset.hk); if (h) focusHunk(h, { noFocus: true, noScroll: true });
});

/* ---------------- magnifier ---------------- */
const loupe = $("#loupe"), lc = loupe.querySelector("canvas"), LSIZE = 240, LMAG = 3;
let hiPage = null;
viewer.addEventListener("mousemove", e => {
  lastMouse = e;
  if ((PV.tool === "loupe" || e.altKey) && !drag && !pan) showLoupe(e.clientX, e.clientY); else if (loupe.style.display === "block") hideLoupe();
});
function hideLoupe() { loupe.style.display = "none"; }
function hiRes(p, k) {
  const key = PV.version + ":" + k.toFixed(2);
  if (p.hi && p.hi.key === key) return p.hi.ready ? p.hi : null;
  if (hiPage && hiPage !== p) hiPage.hi = null;
  hiPage = p;
  let kk = k; if (p.w * p.h * kk * kk > 24e6) kk = Math.sqrt(24e6 / (p.w * p.h));
  const hi = { key, k: kk, ready: false, canvas: document.createElement("canvas") }; p.hi = hi;
  (async () => {
    try {
      const pg = await PV.pdf.getPage(+p.box.dataset.n), vp = pg.getViewport({ scale: kk });
      hi.canvas.width = Math.floor(vp.width); hi.canvas.height = Math.floor(vp.height);
      await pg.render({ canvasContext: hi.canvas.getContext("2d"), viewport: vp }).promise;
      hi.ready = true;
      if (lastMouse && loupe.style.display === "block") showLoupe(lastMouse.clientX, lastMouse.clientY);
    } catch {}
  })();
  return null;
}
function showLoupe(cx, cy) {
  const a = locate(cx, cy, true); if (!a) return hideLoupe();
  const dpr = window.devicePixelRatio || 1, ls = PV.scale * LMAG;
  loupe.style.display = "block"; loupe.style.left = cx - LSIZE / 2 + "px"; loupe.style.top = cy - LSIZE / 2 + "px";
  if (lc.width !== LSIZE * dpr) { lc.width = lc.height = LSIZE * dpr; }
  const ctx = lc.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, lc.width, lc.height);
  const hi = hiRes(a.p, ls * dpr);
  const src = hi ? { c: hi.canvas, k: hi.k } : a.p.canvas ? { c: a.p.canvas, k: a.p.canvas.width / a.p.w } : null;
  if (!src) return;
  const span = LSIZE / ls;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src.c, (a.x - span / 2) * src.k, (a.y - span / 2) * src.k, span * src.k, span * src.k, 0, 0, lc.width, lc.height);
}

/* ---------------- SyncTeX ---------------- */
const syncCache = new Map();
async function syncBoxes(file, line) {   // every PDF box a source line produced (cached per PDF version)
  const k = file + ":" + line;
  if (!syncCache.has(k)) syncCache.set(k, api(`/synctex/view?f=${enc(file)}&line=${line}&all=1`).then(r => r.ok ? r.json() : []).catch(() => []));
  return syncCache.get(k);
}
async function syncEdit(page, x, y) {
  const r = await api(`/synctex/edit?page=${page}&x=${x}&y=${y}`);
  return r.ok ? r.json() : null;
}
// SyncTeX gives the line TeX was reading, which is sometimes a line early. Knowing the PDF word (index wi),
// look for it and the words after it in the nearby source lines: returns {file, line, ch}.
const toks = s => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]+/g) || [];
async function sourceAt(page, x, y, wi) {
  const W = PV.words || [], w = wi >= 0 ? W[wi] : null;
  const d = await syncEdit(page, w ? (w.x0 + w.x1) / 2 : x, w ? (w.y0 + w.y1) / 2 : y);
  if (!d || !w) return d;
  const seq = W.slice(wi, wi + 3).filter(v => v.page === page).flatMap(v => toks(v.s)).slice(0, 3);
  // the last line of an \input file can come back tagged with the parent file: try the other files too (2+ words)
  const others = [...files.keys()].filter(p => p !== d.file && /\.tex$/.test(p));
  for (let n = seq.length; n >= 1; n--) {
    if (n === 1 && seq[0].length < 4) break;          // one short word matches too much
    for (const path of n > 1 ? [d.file, ...others] : [d.file]) {
      const f = files.get(path); if (!f) continue;
      for (const off of [0, 1, -1, 2, 3, -2]) {
        const ln = d.line + off; if (ln < 1 || ln > f.doc.lineCount()) continue;
        const text = f.doc.getLine(ln - 1).replace(/(^|[^\\])%.*$/, "$1").replace(/\\[a-zA-Z@]+\*?/g, m => " ".repeat(m.length));
        const t = [...text.matchAll(/[A-Za-z0-9]+/g)].map(m => ({ s: m[0].toLowerCase(), i: m.index }));
        const k = t.findIndex((_, k) => seq.slice(0, n).every((q, j) => t[k + j] && t[k + j].s === q));
        if (k >= 0) return { file: path, line: ln, ch: t[k].i };
      }
    }
  }
  return d;
}
async function openSource(d) {
  if (!d) return toast("No source line here");
  await openFile(d.file, d.line, { ch: d.ch });
}
viewer.addEventListener("dblclick", async e => {
  if (PV.tool || e.shiftKey || e.target.closest(".sugg")) return;
  if (readingShown()) return;   // a PDF opened for reading has no source
  if (PV.shown) return diffSource(e);   // History's diff PDF: the change's source line
  const a = locate(e.clientX, e.clientY, true); if (!a) return;
  pdfClick = { page: a.n, x: +a.x.toFixed(1), y: +a.y.toFixed(1) }; scheduleShare(0);
  openSource(await sourceAt(a.n, a.x, a.y, wordAt(a.n, a.x, a.y)));
});
async function toPdf() {
  if (MD.on) return mdShowLine(ed.getCursor().line + 1, true);   // a Markdown file: its line in the preview
  if (PV.shown) return toast(readingShown() ? `The PDF pane shows “${RD.name}”: close it (×) to find this line in the paper`
    : "The PDF shows History's changes: close them (×) to find this line in the paper");
  if (isDirty(files.get(active))) { await save(); toast("Saved — the PDF updates in a moment"); }
  const line = ed.getCursor().line + 1, boxes = await syncBoxes(active, line);
  if (!boxes.length) return toast("This line is not in the PDF yet");
  const page = boxes[0].Page, p = PV.pages[page - 1]; if (!p) return;
  for (const b of boxes.filter(b => b.Page === page)) {
    const hl = document.createElement("div"); hl.className = "hl";
    pct(hl, p, b.h - 2, b.v - b.H - 2, b.h + b.W + 2, b.v + 3);
    p.box.appendChild(hl); setTimeout(() => hl.remove(), 2300);
  }
  scrollToPdf(page, boxes[0].v - boxes[0].H, boxes[0].h);
}

/* ---------------- overlays ---------------- */
const pct = (e, p, x0, y0, x1, y1) => Object.assign(e.style, { left: x0 / p.w * 100 + "%", top: y0 / p.h * 100 + "%", width: Math.max(0, x1 - x0) / p.w * 100 + "%", height: Math.max(0, y1 - y0) / p.h * 100 + "%" });
// slim bars in the outer margin, one per change, page and column: left of the left column, right of the right one, so a
// bar never sits in the gap between two columns where it could belong to either (shift: px further out;
// gap: split a change's bar where its lines are further apart than this, in PDF points)
function marginBars(marks, layer, shift, gap, make) {
  for (const p of PV.pages) p[layer].replaceChildren();
  const edges = new Map();   // page:column -> [left, right] edges of the text in that column
  const edge = (pg, col) => {
    const k = pg + ":" + col;
    if (!edges.has(k)) {
      const p = PV.pages[pg - 1], r = PV.range[pg] || [0, 0], W = PV.words || [];
      let lo = Infinity, hi = -Infinity;
      for (let i = r[0]; i < r[1]; i++) if ((W[i].x0 < p.w / 2 ? 0 : 1) === col) { lo = Math.min(lo, W[i].x0); hi = Math.max(hi, W[i].x1); }
      edges.set(k, lo < hi ? [lo, hi] : null);
    }
    return edges.get(k);
  };
  const groups = new Map();
  for (const m of marks) {
    const p = PV.pages[m.page - 1]; if (!p) continue;
    const col = m.x0 < p.w / 2 ? 0 : 1, k = `${m.key}:${m.page}:${col}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ m, p, page: m.page, col, x: m.x0, x1: m.x1 ?? m.x0, y0: m.y0, y1: m.y1 });
  }
  const bars = [];
  for (const g of groups.values()) {
    g.sort((a, b) => a.y0 - b.y0);
    let b = null;
    for (const s of g) {
      if (b && (gap == null || s.y0 <= b.y1 + gap)) { b.x = Math.min(b.x, s.x); b.x1 = Math.max(b.x1, s.x1); b.y1 = Math.max(b.y1, s.y1); }
      else bars.push(b = { ...s });
    }
  }
  for (const b of bars) {
    const e = make(b), ed = edge(b.page, b.col), right = b.col === 1;
    if (right) { const x = Math.max(b.x1, ed ? ed[1] : b.x1) + 4 + shift; pct(e, b.p, x, b.y0, x + 7, b.y1); e.classList.add("r"); }
    else { const x = Math.min(b.x, ed ? ed[0] : b.x) - 4 - shift; pct(e, b.p, x - 7, b.y0, x, b.y1); }
    b.p[layer].appendChild(e);
  }
}
function renderChangeMarks() {
  // The PDF shows where each of the agent's edits is, not what changed (the card does).
  marginBars(H.marks.map(m => ({ ...m, key: m.h.id })), "chg", 0, null, b => {
    const e = document.createElement("div");
    e.className = "pbar" + (H.cur === b.m.h ? " cur" : "");
    e.dataset.hk = b.m.h.id;
    e.title = "Suggested edit: click to review";
    return e;
  });
  const n = H.list.length;
  $("#chglabel").textContent = n ? `${n} edit${n > 1 ? "s" : ""}` : "";
  placeCard();
}

/* ---------------- right-click menu ---------------- */
function showMenu(x, y, items) {
  const m = $("#menu");
  m.innerHTML = items.map((it, i) => it === "-" ? "<hr>" : `<div data-i="${i}" class="${it.cls || ""}">${esc(it.label)}</div>`).join("");
  m.style.display = "block";
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 6) + "px"; m.style.top = Math.min(y, innerHeight - r.height - 6) + "px";
  m.onclick = e => { const d = e.target.closest("[data-i]"); if (!d) return; const it = items[+d.dataset.i]; if (!it.run) return; hideMenu(); it.run(); };
}
function hideMenu() { $("#menu").style.display = "none"; }
addEventListener("mousedown", e => { if (!e.target.closest("#menu")) hideMenu(); }, true);
addEventListener("blur", hideMenu);
viewer.addEventListener("contextmenu", e => {
  if (e.target.closest(".sugg")) return;
  const a = locate(e.clientX, e.clientY, true); if (!a) return;
  e.preventDefault();
  const selItems = !SEL ? [] : [SEL.rect ? { label: "Zoom to the box", run: () => { const s = SEL; clearSel(); zoomToRect(s.page, s.rect); } } : { label: "Copy (⌘C)", run: copySel }, "-"];
  showMenu(e.clientX, e.clientY, [
    ...selItems,
    ...PV.shown ? [] : [{ label: "Show the source line", run: async () => openSource(await sourceAt(a.n, a.x, a.y, wordAt(a.n, a.x, a.y))) }],
    { label: "Fit width", run: () => setZoom("width") },
  ]);
});
