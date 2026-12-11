// Reading: a PDF from elsewhere, such as a downloaded paper, read together with your assistant in a page of its own, the reader
// (/read/<id>: this page with no paper beside it, READER is its id). What you select on it reaches the agent as a selection
// on the paper does; the agent marks passages with a note (pairpage.py note), shown as highlights that open a card. Its sidebar
// lists the PDFs read in this project; a PDF dropped on the paper editor opens in a reader tab of its own. The server
// keeps the copies and the notes (.pairpage/reading/ in the paper folder).
const RD = { docs: [], name: null, notes: [], rev: 0, cur: null, card: null, placed: "", texted: false, loaded: false, arm: null };
const isReadId = id => typeof id === "string" && id.startsWith("read:");
const readingShown = () => !!READER && isReadId(PV.shown);
const readerUrl = id => "/read/" + id;
const clipText = (t, n) => (t = String(t || "").replace(/\s+/g, " ").trim()).length > n ? t.slice(0, n - 1) + "…" : t;

/* ---------------- the reader: start, poll, and tell the server what is on screen ---------------- */
async function startReader() {
  document.body.classList.add("reading");   // CSS: no editor, no paper name, build or save; the sidebar has the notes
  if (store.get("side", true) !== true) document.body.classList.add("noside");
  showView("reading");
  setShare(shareOn);
  PV.src = { id: "read:" + READER, url: "/read/file?id=" + READER };
  await loadReading();
  if (!RD.name) {
    $("#rtitle").innerHTML = `${icon("book")}<span class="t">This PDF is not in Reading any more</span>`;
    document.title = "Reading";
    return readerPoll();
  }
  await loadPdf();
  shareReading();
  readerPoll();
}
let readerRev = "";
async function readerPoll() {   // also tells the server this reader is open; the server holds it until something changes
  let again = 700;
  try { const s = await (await api(`/status?read=${READER}&since=${readerRev}`)).json(); readerRev = s.rev; again = 0; readingStatus(s.reading); } catch {}
  setTimeout(readerPoll, again);
}
function shareReading() {   // which PDF, which page, what is selected: for the agent's prompt hook
  postJSON("/read/state", shareOn ? { id: READER, page: PV.pages.length ? currentPage() : null, pages: PV.pages.length, selection: selShare() }
                                  : { id: READER, paused: true }).catch(() => {});
}

/* ---------------- the server's state: the PDFs, and the reader's notes ---------------- */
function readingStatus(r) {   // from the status poll (the paper editor's poll too, which has nothing to show of it)
  if (READER && r && r.rev !== RD.rev) { RD.rev = r.rev; loadReading(); }
}
async function loadReading() {
  let d;
  try { d = await (await api("/read?id=" + READER)).json(); } catch { return; }
  RD.docs = d.docs || [];
  const first = !RD.loaded, before = new Set(RD.notes.map(n => n.n));
  RD.loaded = true; RD.name = d.name;
  const fresh = first ? [] : (d.notes || []).filter(n => !before.has(n.n));
  // keep each note's place in the PDF (found once per word list) when its words did not change
  const old = new Map(RD.notes.map(n => [n.n, n]));
  RD.notes = (d.notes || []).map(n => { const o = old.get(n.n); return o && o.quote === n.quote ? Object.assign(o, n) : n; });
  if (!RD.notes.some(n => n.n === RD.cur)) RD.cur = null;
  renderReading(); drawNotes(); placeNoteCard(); readBar();
  if (fresh.length && readingShown()) {   // the agent just marked something: say so, and show the first new one
    toast(fresh.length === 1 ? "The assistant marked a passage" : `The assistant marked ${fresh.length} passages`);
    focusNote(fresh[0].n, { noCard: true });
  }
}
function readShown() {   // the PDF is up, with its words: place the notes, and save its text once for the agent to read
  drawNotes(); readBar();
  if (RD.card) placeNoteCard();
  if (!RD.texted) { RD.texted = true; postJSON("/read/text", { id: READER, text: pdfText() }).catch(() => {}); }
}
function pdfText() {   // the PDF's words as printed lines, page by page: what the agent reads and quotes from
  const out = [];
  let page = 0, line = [], prev = null;
  const flush = () => { if (line.length) out.push(line.join(" ")); line = []; };
  for (const w of PV.words || []) {
    if (w.page !== page) { flush(); page = w.page; out.push(`${page > 1 ? "\n" : ""}=== page ${page} ===`); prev = null; }
    else if (prev && (Math.abs(w.y1 - prev.y1) > 1.5 || w.x0 < prev.x0 - 1)) flush();
    line.push(w.s); prev = w;
  }
  flush();
  return out.join("\n") + "\n";
}
function readBar() {   // the reader's top bar names its PDF, where the editor names the paper
  if (!READER || !RD.name) return;
  const n = RD.notes.length;
  $("#rtitle").innerHTML = `${icon("book")}<span class="t" title="A PDF you are reading with your assistant: select a passage and ask about it; Your assistant can mark passages with a note">${esc(RD.name)}</span>`
    + `<small>${n ? `${plural(n, "note")} from your assistant` : "no notes yet"}</small>`;
  document.title = RD.name + " — reading";
}

/* ---------------- opening a PDF: drop it, pick it, or the agent runs `pairpage.py read` ---------------- */
function openReader(id) {   // its own tab from the paper editor; this tab from a reader
  if (READER) { location.href = readerUrl(id); return; }
  if (!window.open(readerUrl(id), "_blank")) toast("The browser blocked a new tab: the reader is at " + location.origin + readerUrl(id));
}
async function uploadPdf(file) {
  if (!file) return;
  if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) return toast("That is not a PDF");
  toast(`Opening ${file.name}…`);
  let r;
  try { r = await (await api("/read/upload?name=" + enc(file.name), { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file })).json(); }
  catch { r = { error: "the editor did not answer" }; }
  if (r.error) return toast("Could not open it: " + r.error);
  if (READER) await loadReading();
  openReader(r.id);
}
const dropFile = e => [...(e.dataTransfer && e.dataTransfer.files || [])].find(f => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name));
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
for (const t of [$("#pdfpane"), $("#side")]) {
  t.addEventListener("dragover", e => { if (!hasFiles(e)) return; e.preventDefault(); $("#pdfpane").classList.add("dropping"); });
  t.addEventListener("dragleave", e => { if (!t.contains(e.relatedTarget)) $("#pdfpane").classList.remove("dropping"); });
  t.addEventListener("drop", e => { if (!hasFiles(e)) return; e.preventDefault(); $("#pdfpane").classList.remove("dropping"); uploadPdf(dropFile(e)); });
}

/* ---------------- notes on the PDF ---------------- */
// where a note's quoted words are printed: [first, last] word, or null. Runs of a few words of the quote vote for where it
// starts (as History finds a change); a page the agent gave breaks ties between places.
function quoteSpan(seq, page) {
  const { out, at } = pdfStream(), k = seq.length >= 5 ? 4 : Math.min(seq.length, 3);
  if (!k) return null;
  let hits = [];
  for (let s = 0; s + k <= seq.length; s++) {
    if (k > 1 && seq.slice(s, s + k).every(t => t.length < 3)) continue;
    for (const p of at.get(seq[s]) || []) {
      let j = 1; while (j < k && out[p + j] && out[p + j].t === seq[s + j]) j++;
      if (j === k) hits.push({ off: p - s, p });
    }
  }
  if (page) { const on = hits.filter(h => PV.words[out[h.p].i].page === page); if (on.length) hits = on; }
  if (!hits.length) return null;
  hits.sort((x, y) => x.off - y.off);
  let best = [0, 0];
  for (let i = 0, j = 0; i < hits.length; i++) {
    while (hits[i].off - hits[j].off > 8) j++;
    if (i - j > best[1] - best[0]) best = [j, i];
  }
  const ps = hits.slice(best[0], best[1] + 1).map(h => h.p);
  return [out[Math.min(...ps)].i, out[Math.max(...ps) + k - 1].i];
}
function noteLines(nt) {   // the note's lines on the PDF on screen, as rectangles (none when its words are not found)
  if (nt.wv !== PV.words) { nt.wv = PV.words; nt.r = nt.quote ? quoteSpan(toks(nt.quote), nt.page) : null; }
  const out = [], W = PV.words; if (!nt.r) return out;
  for (let i = nt.r[0]; i <= nt.r[1]; i++) {
    const w = W[i], l = out[out.length - 1];
    if (l && l.page === w.page && Math.abs(l.y1 - w.y1) < 2 && w.x0 >= l.x0 - 1) l.x1 = Math.max(l.x1, w.x1);
    else out.push({ page: w.page, x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 });
  }
  return out;
}
const placeable = () => readingShown() && PV.wordsOf === PV.shown && PV.words;
function noteOrder() {   // the notes in reading order: by where they are found, else by the page the agent gave
  const key = nt => { const ls = placeable() ? noteLines(nt) : []; return ls.length ? ls[0].page * 1e4 + ls[0].y0 + (ls[0].x0 > PV.pages[ls[0].page - 1].w / 2 ? 5000 : 0) : (nt.page || 999) * 1e4 + 9999; };
  return [...RD.notes].sort((a, b) => key(a) - key(b) || a.n - b.n);
}
function drawNotes() {
  for (const p of PV.pages) if (p.note) p.note.replaceChildren();
  if (!placeable()) return;
  const found = {}, pins = {};
  for (const nt of RD.notes) {
    const ls = noteLines(nt);
    found[nt.n] = ls.length ? ls[0].page : 0;
    for (const l of ls) {
      const p = PV.pages[l.page - 1]; if (!p) continue;
      const e = document.createElement("div");
      e.className = "nhl" + (RD.cur === nt.n ? " cur" : ""); e.dataset.note = nt.n; e.title = clipText(nt.note, 200);
      pct(e, p, l.x0 - 1, l.y0 - 1, l.x1 + 1, l.y1 + 1); p.note.appendChild(e);
    }
    if (!ls.length && nt.page && PV.pages[nt.page - 1]) {   // words not found: a pin in the top corner of its page
      const p = PV.pages[nt.page - 1], e = document.createElement("div"), k = (pins[nt.page] = (pins[nt.page] || 0) + 1) - 1;
      e.className = "npin" + (RD.cur === nt.n ? " cur" : ""); e.dataset.note = nt.n; e.title = clipText(nt.note, 200);
      pct(e, p, 6, 6 + 14 * k, 18, 18 + 14 * k); p.note.appendChild(e);
    }
  }
  const k = JSON.stringify(found);   // tell the server where they are, for `pairpage.py note`
  if (k !== RD.placed) { RD.placed = k; postJSON("/read/placed", { id: READER, found }).catch(() => {}); }
}
pagesEl.addEventListener("click", e => {
  if (dragged || PV.tool || !readingShown()) return;
  const m = e.target.closest("[data-note]"); if (m) focusNote(+m.dataset.note, { noScroll: true });
});
viewer.addEventListener("mousedown", e => { if (RD.card && !e.target.closest("[data-note], .sugg")) closeNoteCard(); });

function focusNote(n, opts = {}) {
  const nt = RD.notes.find(x => x.n === n); if (!nt) return;
  RD.cur = n;
  document.querySelectorAll("#v-reading [data-n]").forEach(e => e.classList.toggle("on", +e.dataset.n === n));
  const row = $(`#v-reading [data-n="${n}"]`); if (row) row.scrollIntoView({ block: "nearest" });
  document.querySelectorAll(".nhl, .npin").forEach(e => e.classList.toggle("cur", +e.dataset.note === n));
  if (!readingShown()) return;
  const ls = placeable() ? noteLines(nt) : [];
  if (!opts.noScroll) { if (ls.length) scrollToPdf(ls[0].page, ls[0].y0, ls[0].x0); else if (nt.page) scrollToPdf(nt.page, 0); }
  if (ls.length) flashPdf(ls);
  if (!opts.noCard) openNoteCard(n);
}
function stepNote(dir) {
  const L = noteOrder(); if (!L.length) return;
  const i = L.findIndex(x => x.n === RD.cur);
  focusNote(L[i < 0 ? (dir > 0 ? 0 : L.length - 1) : (i + dir + L.length) % L.length].n);
}

/* ---------------- the note's card ---------------- */
function openNoteCard(n) {
  if (typeof closeCard === "function") closeCard();   // one card at a time
  closeHistCard();
  if (!RD.card) {
    const e = el("div", "sugg note");
    e.addEventListener("mousedown", ev => { if (ev.target.closest("button, a")) ev.preventDefault(); });
    e.addEventListener("click", ev => {
      const a = ev.target.closest("[data-a]"), c = RD.card; if (!a || !c) return;
      ({ prev: () => stepNote(-1), next: () => stepNote(1), close: closeNoteCard,
         del: async () => { await postJSON("/read/unnote", { id: READER, n: c.n }).catch(() => {}); closeNoteCard(); loadReading(); } })[a.dataset.a]();
    });
    RD.card = { el: e };
  }
  RD.card.n = n;
  placeNoteCard();
}
function closeNoteCard() { if (RD.card) { RD.card.el.remove(); RD.card = null; } }
function placeNoteCard() {   // under the note's lines; at the top of its page when its words are not found
  const c = RD.card; if (!c) return;
  const nt = RD.notes.find(x => x.n === c.n); if (!nt || !readingShown()) return closeNoteCard();
  const ls = placeable() ? noteLines(nt) : [], s = PV.scale;
  let pg, x0, y0, y1;
  if (ls.length) { pg = ls[0].page; const on = ls.filter(m => m.page === pg); x0 = Math.min(...on.map(m => m.x0)); y0 = Math.min(...on.map(m => m.y0)); y1 = Math.max(...on.map(m => m.y1)); }
  else { pg = nt.page || currentPage(); x0 = 30; y0 = y1 = 24; }
  const p = PV.pages[pg - 1]; if (!p) return c.el.remove();
  const L = noteOrder(), i = L.indexOf(nt);
  c.el.innerHTML = `<div class="sh"><span class="ndot"></span><b>Assistant</b><span class="grow">page ${pg}${ls.length ? "" : " · these words were not found on the page"}</span>
    ${L.length > 1 ? `<span class="pos">${i + 1}/${L.length}</span><button class="ib" data-a="prev" title="Previous note ([)">${icon("up")}</button><button class="ib" data-a="next" title="Next note (])">${icon("down")}</button>` : ""}
    <button class="ib" data-a="close" title="Close (Esc)">${icon("x")}</button></div>
    <div class="nb">${esc(nt.note || "(no note)")}</div>
    <div class="sf">${ls.length ? "" : `<span class="q">“${esc(clipText(nt.quote, 160))}”</span>`}<span class="grow"></span><a data-a="del" title="Remove this note">Remove</a></div>`;
  if (c.el.parentNode !== p.box) p.box.appendChild(c.el);
  c.el.style.width = CARD_W + "px";   // before measuring its height
  // keep it inside the page and inside the part of the pane in view (zoomed in, the page is wider than the pane)
  const vl = viewer.scrollLeft - p.box.offsetLeft, lo = Math.max(4, vl + 4);
  const hi = Math.min(p.w * s, vl + viewer.clientWidth - 16) - CARD_W - 4;
  const left = Math.max(lo, Math.min(x0 * s - 12, hi)), hgt = c.el.offsetHeight;
  let top = y1 * s + 8;
  if (top + hgt > p.h * s + 6 && y0 * s - hgt - 8 > 0) top = y0 * s - hgt - 8;
  Object.assign(c.el.style, { left: left + "px", top: top + "px", width: CARD_W + "px" });
}

/* ---------------- the sidebar: the PDFs (each opens in its own tab), and in the reader its notes ---------------- */
// A removal asks in place: the first click turns the button into "Remove …?", and a second click within 4 s does it.
// Not confirm(): some browsers (an agent app's browser pane) turn native dialogs off and answer them with Cancel.
const isArmed = key => !!RD.arm && RD.arm.key === key;
function armed(key) {
  clearTimeout(RD.armT);
  if (isArmed(key)) { RD.arm = null; return true; }
  RD.arm = { key };
  RD.armT = setTimeout(() => { RD.arm = null; renderReading(); }, 4000);
  renderReading();
  return false;
}
function renderReading() {
  const v = $("#v-reading"); if (!v || v.hidden) return;
  let html = `<div class="vh"><span class="vl">PDFS</span><span class="act"><button class="ib" data-a="pick" title="Open a PDF">${icon("plus")}</button>
    <button class="ib" data-a="fold" title="Hide the sidebar (⌘B); the top-left button brings it back">${icon("fold")}</button></span></div>`;
  if (!RD.docs.length) html += `<div class="empty">Read a downloaded paper with your assistant, in a tab of its own: drop its PDF here, click +, or give its path in chat.
    Select a passage to ask about it; your assistant can mark passages with a note.</div>`;
  for (const d of RD.docs) {
    const here = d.id === READER;
    html += `<div class="item rdoc ${here ? "on" : ""}" data-doc="${d.id}" title="${here ? "This PDF" : "Read it in this tab"}">${icon("book")}<div class="body">
      <div class="t">${esc(d.name)}</div><div class="m">${d.notes ? plural(d.notes, "note") : "no notes"} · opened ${ago(d.added)}</div></div>
      <span class="acts ${isArmed("rm:" + d.id) ? "armed" : ""}">${here ? "" : isArmed("rm:" + d.id)
        ? `<button class="btn small danger" data-rm="${d.id}" title="Click again to remove it and its notes">Remove?</button>`
        : `<button class="ib" data-rm="${d.id}" title="Remove it and its notes">${icon("trash")}</button>`}</span></div>`;
  }
  if (RD.notes.length) {
    html += `<div class="vh"><span class="vl">READING NOTES</span><span class="act">${isArmed("clear")
      ? `<button class="btn small danger" data-a="clear" title="Click again to remove them">Remove ${plural(RD.notes.length, "note")}?</button>`
      : `<button class="btn small" data-a="clear" title="Remove all notes on this PDF">Remove all</button>`}</span></div>`;
    for (const nt of noteOrder()) {
      const lost = placeable() && !noteLines(nt).length;
      html += `<div class="item rnote ${RD.cur === nt.n ? "on" : ""}" data-n="${nt.n}"><span class="ndot"></span><div class="body">
        <div class="t">${esc(nt.note || "(no note)")}</div><div class="m">${nt.page || (placeable() && noteLines(nt)[0] || {}).page ? `p. ${nt.page || noteLines(nt)[0].page} · ` : ""}${lost ? "words not found · " : ""}“${esc(clipText(nt.quote, 70))}”</div></div></div>`;
    }
  }
  html += `<input type="file" id="rdfile" accept="application/pdf,.pdf" hidden>`;
  v.innerHTML = html;
  $("#rdfile").onchange = e => uploadPdf(e.target.files[0]);
}
$("#v-reading").addEventListener("click", async e => {
  const a = e.target.closest("[data-a]"), rm = e.target.closest("[data-rm]"), doc = e.target.closest("[data-doc]"), n = e.target.closest("[data-n]");
  if (a && a.dataset.a === "pick") return $("#rdfile").click();
  if (a && a.dataset.a === "fold") return toggleSide();
  if (a && a.dataset.a === "clear") {
    if (!armed("clear")) return;
    await postJSON("/read/unnote", { id: READER, all: true }).catch(() => {});
    closeNoteCard();
    return loadReading();
  }
  if (rm) {
    const d = RD.docs.find(x => x.id === rm.dataset.rm);
    if (!d || !armed("rm:" + d.id)) return;
    await postJSON("/read/remove", { id: d.id }).catch(() => {});
    return loadReading();
  }
  if (doc) { if (doc.dataset.doc !== READER) openReader(doc.dataset.doc); return; }
  if (n) focusNote(+n.dataset.n);
});
