// Markdown: with a .md file for main there is no PDF and nothing to build. The preview pane shows the open file rendered,
// as you type. Each block remembers its source lines, so a selection there reaches the agent with its lines, a double-click
// jumps to the source, and the agent's edits are marked where they are, with the same card to accept or reject them.
const MD = { on: false, it: null, path: null, text: null, heads: [], sel: null, tops: new Map(), t: null, selT: null, follow: false };
const mdview = $("#mdview"), mdbody = $("#mdbody");
const MD_LIBS = ["codemirror/5.65.16/mode/xml/xml.min.js", "codemirror/5.65.16/mode/markdown/markdown.min.js", "codemirror/5.65.16/mode/yaml/yaml.min.js",
  "codemirror/5.65.16/mode/yaml-frontmatter/yaml-frontmatter.min.js", "markdown-it/14.1.0/markdown-it.min.js", "dompurify/3.5.1/purify.min.js"]
  .map(p => "https://cdnjs.cloudflare.com/ajax/libs/" + p);
// how the source is coloured: Markdown, with the YAML front matter a file may start with
const MD_MODE = { name: "markdown", taskLists: true, strikethrough: true };
const mdMode = () => CodeMirror.modes.yaml && CodeMirror.modes["yaml-frontmatter"] ? { name: "yaml-frontmatter", base: MD_MODE } : MD_MODE;
// what raw HTML in a file may not bring into this page: styles and forms of its own, and names that would shadow the page's
const MD_CLEAN = { FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "option", "dialog"], SANITIZE_NAMED_PROPS: true, RETURN_DOM_FRAGMENT: true };
const MD_ALNUM = /[\p{L}\p{N}]/u;
const loadScript = src => new Promise(res => { const s = document.createElement("script"); s.src = src; s.onload = () => res(true); s.onerror = () => res(false); document.head.appendChild(s); });

// called once at startup, before the sources load, when the editor's main file is Markdown
async function mdStart() {
  MD.on = true; document.body.classList.add("md");
  await Promise.all(MD_LIBS.map(loadScript));   // only a Markdown editor loads these
  if (window.markdownit) MD.it = markdownit({ html: !!window.DOMPurify, linkify: true });   // raw HTML only with the sanitizer
  if ($("#v-history") && !$("#v-history").hidden) showView("files");   // History reads LaTeX and shows changes on a PDF
  $("#tchg").title = "Show suggested edits in the preview (H)";
}

/* ---------------- rendering ---------------- */
// The file as nodes. Every block carries its source lines (data-l to data-le: 1-based, both included).
function mdRender(text) {
  // built in a document of its own, where pictures do not load yet: their addresses are set right first
  const box = document.implementation.createHTMLDocument("").createElement("div");
  if (!MD.it) {
    box.innerHTML = `<p class="mdnote">The Markdown renderer did not load (it comes from cdnjs.cloudflare.com), so this is the source as it is.</p><pre data-l="1" data-le="${text.split("\n").length}">${esc(text)}</pre>`;
    return { box, heads: [] };
  }
  let front = "", body = text;
  const fm = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);   // YAML front matter, as site generators read it
  if (fm) {
    front = `<pre class="fm" data-l="1" data-le="${fm[0].replace(/\n$/, "").split("\n").length}">${esc(fm[1])}</pre>`;
    body = fm[0].replace(/[^\n]/g, "") + text.slice(fm[0].length);   // its lines stay, empty, so line numbers hold
  }
  const env = {}, tokens = MD.it.parse(body, env), heads = [];
  tokens.forEach((t, i) => {
    if (!t.map || t.nesting < 0) return;
    t.attrSet("data-l", String(t.map[0] + 1)); t.attrSet("data-le", String(Math.max(t.map[0] + 1, t.map[1])));
    if (t.type === "heading_open") heads.push({ level: +t.tag.slice(1), line: t.map[0] + 1,
      title: ((tokens[i + 1] || {}).children || []).filter(c => c.type === "text" || c.type === "code_inline").map(c => c.content).join("") });
  });
  const html = front + MD.it.renderer.render(tokens, MD.it.options, env);
  if (window.DOMPurify) box.appendChild(DOMPurify.sanitize(html, MD_CLEAN)); else box.innerHTML = html;   // without it markdown-it escaped the raw HTML
  for (const img of box.querySelectorAll("img[src]")) {   // pictures beside the file come from the folder, through the editor
    const src = img.getAttribute("src");
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) continue;
    const p = mdPath(src.replace(/[?#].*$/, ""));
    img.setAttribute("src", p ? "/file?f=" + enc(p) : "");
  }
  for (const li of box.querySelectorAll("li")) {   // - [ ] task lists
    const w = li.ownerDocument.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    let t = w.nextNode(); while (t && !t.textContent.trim()) t = w.nextNode();
    const m = t && /^\[([ xX])\]\s+/.exec(t.textContent);
    if (!m || t.parentNode.closest("li") !== li) continue;
    t.textContent = t.textContent.slice(m[0].length);
    const c = li.ownerDocument.createElement("span"); c.className = "task" + (m[1] === " " ? "" : " done");
    t.parentNode.insertBefore(c, t); li.classList.add("taskitem");
  }
  for (const n of box.childNodes) n.__k = n.nodeType === 1 ? n.outerHTML.replace(/ data-le?="\d+"/g, "") : "#" + n.textContent;
  return { box, heads };
}
// a relative link or picture of the open file, as a path from the folder's top; null when it points outside the folder
function mdPath(href) {
  let p; try { p = decodeURIComponent(href); } catch { p = href; }
  const parts = p.startsWith("/") ? [] : MD.path.split("/").slice(0, -1);
  for (const x of p.split("/")) { if (x === "..") { if (!parts.length) return null; parts.pop(); } else if (x && x !== ".") parts.push(x); }
  return parts.join("/");
}
// Put the new blocks in place of the old ones, leaving the blocks that did not change (their pictures stay loaded and
// the view does not jump); those only take their new line numbers.
function mdPatch(box) {
  const A = [...mdbody.childNodes], B = [...box.childNodes];
  let i = 0, ea = A.length, eb = B.length;
  while (i < ea && i < eb && A[i].__k === B[i].__k) i++;
  while (ea > i && eb > i && A[ea - 1].__k === B[eb - 1].__k) { ea--; eb--; }
  const lines = (a, b) => { a.dataset.l = b.dataset.l; a.dataset.le = b.dataset.le; };
  const keep = (a, b) => {
    if (a.nodeType !== 1) return;
    if (b.dataset.l) lines(a, b);
    const xa = a.querySelectorAll("[data-l]"), xb = b.querySelectorAll("[data-l]");
    if (xa.length === xb.length) xb.forEach((y, k) => lines(xa[k], y));
  };
  for (let k = 0; k < i; k++) keep(A[k], B[k]);
  for (let k = 0; ea + k < A.length; k++) keep(A[ea + k], B[eb + k]);
  for (let k = i; k < ea; k++) A[k].remove();
  for (let k = i; k < eb; k++) mdbody.insertBefore(B[k], A[ea] || null);
}
// (re)draw the preview for the file in the editor; cheap when nothing changed
function mdShow() {
  const f = MD.on && active && files.get(active); if (!f) return;
  const text = f.doc.getValue(), same = MD.path === active;
  if (same && MD.text === text) return;
  if (!same && MD.path) MD.tops.set(MD.path, mdview.scrollTop);
  MD.path = active; MD.text = text;
  const r = mdRender(text);
  MD.heads = r.heads;
  if (same) mdPatch(r.box);
  else {
    mdbody.replaceChildren(...r.box.childNodes);
    mdview.scrollTop = MD.tops.get(active) || 0; MD.sel = null;
    $("#mdname").textContent = active;
    outline = buildOutline(); renderOutline();   // the outline is the open file's
  }
  mdMarks(); placeCard();
}
ed.on("changes", (cm, chs) => {
  if (!MD.on) return;
  if (chs.some(c => /^(\+input|\+delete|paste|cut|undo|redo|\*compose)/.test(c.origin || ""))) MD.follow = true;   // your own typing
  clearTimeout(MD.t);
  MD.t = setTimeout(() => { mdShow(); if (MD.follow) { MD.follow = false; mdShowLine(ed.getCursor().line + 1, false, true); } }, 60);
});
new ResizeObserver(() => { if (MD.on) placeCard(); }).observe(mdbody);   // a picture loaded, the pane was resized

/* ---------------- blocks and source lines ---------------- */
const mdBlocks = () => [...mdbody.querySelectorAll("[data-l]")];
const mdLeaves = () => mdBlocks().filter(e => !e.querySelector("[data-l]"));
// what stands for a block where it is marked or shown: a table for its row, the frame of a code block for its code
const mdHold = e => e.closest("table") || (e.tagName === "CODE" && e.parentNode.tagName === "PRE" ? e.parentNode : e);
// the block a node is in; for a node outside every block (raw HTML), the last block before it
function mdBlockOf(node) {
  const e = node.nodeType === 1 ? node : node.parentElement, own = e && e.closest("[data-l]");
  if (own && mdbody.contains(own)) return own;
  let best = null;
  for (const x of mdBlocks()) { if (x.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) best = x; else break; }
  return best;
}
function mdScrollTo(e, part = 4) { mdview.scrollTop += e.getBoundingClientRect().top - mdview.getBoundingClientRect().top - mdview.clientHeight / part; }
// bring the block of a source line into view (⌘↩, the outline, a link to a heading); ifHidden: only when it is out of view
function mdShowLine(line, flash, ifHidden) {
  mdShow();
  const L = mdLeaves(), b = L.find(x => +x.dataset.l <= line && +x.dataset.le >= line) || L.filter(x => +x.dataset.l <= line).pop() || L[0];
  if (!b) return;
  const e = mdHold(b), r = e.getBoundingClientRect(), v = mdview.getBoundingClientRect();
  if (!ifHidden || r.bottom < v.top + 24 || r.top > v.bottom - 24) mdScrollTo(e, 3);
  if (flash) { e.classList.remove("mdflash"); void e.offsetWidth; e.classList.add("mdflash"); setTimeout(() => e.classList.remove("mdflash"), 1700); }
}
// Markup, spaces and punctuation differ between the source and what is rendered; letters and digits do not. So a place in
// the preview is found in the source by the letters and digits around it.
function mdKey(s) { let o = ""; for (let i = 0; i < s.length; i++) { const c = s[i].toLowerCase(); if (c.length === 1 && MD_ALNUM.test(c)) o += c; } return o; }
function mdSource(l, le) {   // the letters and digits of source lines l to le of the open file, and where each one is
  const doc = files.get(MD.path).doc, at = []; let s = "";
  for (let n = Math.max(1, l); n <= Math.min(le, doc.lineCount()); n++) {
    const t = doc.getLine(n - 1);
    for (let i = 0; i < t.length; i++) { const c = t[i].toLowerCase(); if (c.length === 1 && MD_ALNUM.test(c)) { s += c; at.push([n, i]); } }
  }
  return { s, at };
}
// where `needle` is in the source: the one of its occurrences that the rendered text has after `before`
function mdLocate(src, needle, before) {
  if (!needle) return -1;
  let k = 0, idx = -1;
  for (let i = before.indexOf(needle); i >= 0; i = before.indexOf(needle, i + 1)) k++;
  for (let j = 0; j <= k; j++) { const x = src.s.indexOf(needle, idx + 1); if (x < 0) break; idx = x; }
  return idx;
}
const mdTextTo = (block, node, offset) => { const r = document.createRange(); r.setStart(block, 0); r.setEnd(node, offset); return mdKey(r.toString()); };

/* ---------------- the selection, for the agent ---------------- */
document.addEventListener("selectionchange", () => { if (MD.on) { clearTimeout(MD.selT); MD.selT = setTimeout(mdSelRead, 150); } });
function mdSelRead() {
  const s = getSelection(), r = s.rangeCount && !s.isCollapsed ? s.getRangeAt(0) : null;
  const text = r && mdbody.contains(r.commonAncestorContainer) ? s.toString().trim() : "";
  const sel = text ? { text: text.slice(0, 3000), src: mdSelLines(r, text) } : null;
  if (JSON.stringify(sel) === JSON.stringify(MD.sel)) return;
  MD.sel = sel; scheduleShare(200);
}
function mdSelLines(r, text) {   // the source lines of a selection in the preview
  // an end of the selection can be given as "between two children of an element": the child it starts with, or ends with
  const at = (c, o, end) => c.nodeType === 1 && c.childNodes[end ? o - 1 : o] || c;
  const a = mdBlockOf(at(r.startContainer, r.startOffset)) || mdBlocks()[0], b = mdBlockOf(at(r.endContainer, r.endOffset, true)) || a;
  if (!a) return { file: MD.path, line: 1, toLine: 1 };
  // a selection that ends at the very start of a block (a triple click) does not reach into it
  const last = r.endOffset === 0 && b !== a ? Math.max(+a.dataset.le, +b.dataset.l - 1) : Math.max(+a.dataset.le, +b.dataset.le);
  let line = +a.dataset.l, toLine = last;
  const src = mdSource(line, Math.max(last, +b.dataset.le)), key = mdKey(text);
  const before = mdTextTo(a, r.startContainer, r.startOffset), upTo = mdTextTo(a, r.endContainer, r.endOffset);
  for (const k of [24, 12, 6, 3]) {
    const i = mdLocate(src, key.slice(0, k), before);
    if (i >= 0) { line = src.at[i][0]; break; }
  }
  for (const k of [24, 12, 6, 3]) {
    const needle = key.slice(-k), i = mdLocate(src, needle, upTo.slice(0, Math.max(0, upTo.length - needle.length)));
    if (i >= 0) { toLine = src.at[i + needle.length - 1][0]; break; }
  }
  return { file: MD.path, line, toLine: Math.max(line, toLine) };
}

/* ---------------- clicks: to the source, links, the bar of a suggested edit ---------------- */
mdview.addEventListener("dblclick", e => {
  if (e.target.closest(".sugg") || !mdbody.contains(e.target)) return;
  const b = mdBlockOf(e.target); if (!b) return;
  let line = +b.dataset.l, ch = 0;
  const c = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
  if (c && c.startContainer.nodeType === 3 && b.contains(c.startContainer)) {   // the word under the pointer, in the source
    const t = c.startContainer.textContent; let i = Math.min(c.startOffset, t.length);
    while (i > 0 && MD_ALNUM.test(t[i - 1])) i--;
    const rest = document.createRange(); rest.setStart(c.startContainer, i); rest.setEndAfter(b.lastChild || b);
    const before = mdTextTo(b, c.startContainer, i), after = mdKey(rest.toString().slice(0, 300)), src = mdSource(line, +b.dataset.le);
    for (const k of [16, 8, 4, 2]) {
      const idx = mdLocate(src, after.slice(0, k), before);
      if (idx >= 0) { [line, ch] = src.at[idx]; break; }
    }
  }
  openFile(MD.path, line, { ch });
});
const mdSlug = t => t.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
mdview.addEventListener("click", e => {
  if (e.target.closest(".sugg")) return;
  const bar = e.target.closest(".mdchg");   // the bar left of a changed block opens its card
  if (bar && e.clientX < bar.getBoundingClientRect().left) {
    const h = H.list.find(x => x.id === +bar.dataset.hk);
    if (h) focusHunk(h, { noFocus: true, noScroll: true });
    return;
  }
  const a = e.target.closest("a[href]"); if (!a || !mdbody.contains(a)) return;
  e.preventDefault();   // a link never takes this page away
  const href = a.getAttribute("href");
  if (href.startsWith("#")) {
    let want; try { want = decodeURIComponent(href.slice(1)); } catch { want = href.slice(1); }
    const h = MD.heads.find(x => mdSlug(x.title) === want.toLowerCase());
    return h ? mdShowLine(h.line, true) : toast("No such heading in this file");
  }
  if (/^(https?:)?\/\//i.test(href) || /^mailto:/i.test(href)) return void window.open(href, "_blank", "noopener");
  const p = /^[a-z][a-z0-9+.-]*:/i.test(href) ? null : mdPath(href.replace(/[?#].*$/, ""));
  if (p && sources[p] != null) openFile(p); else toast("Not a Markdown file of this folder");
});
mdview.addEventListener("mousedown", e => { if (H.card && !e.target.closest(".sugg, [data-hk]")) closeCard(); });   // a click elsewhere closes the edit card
mdview.addEventListener("mouseenter", () => overViewer = true);   // the keys of the preview pane: [ and ] step through the edits, H hides them
mdview.addEventListener("mouseleave", () => overViewer = false);

/* ---------------- the agent's edits on the preview ---------------- */
// review.js calls these where it works on the PDF: mdChanges for computePdfChanges, mdShowChange for showChangeOnPdf,
// mdPlaceCard for placeCard.
function mdMarks() {   // a bar beside each block an edit touched
  mdbody.querySelectorAll(".mdchg").forEach(e => { e.classList.remove("mdchg", "del", "gap", "after", "cur"); delete e.dataset.hk; });
  if (MD.path !== active) return;
  const L = mdLeaves(); if (!L.length) return;
  for (const h of hunksIn(active)) {
    const r = hunkRange(h); if (!r) continue;
    let hit = L.filter(e => +e.dataset.l <= r[1] && +e.dataset.le >= r[0] + 1), gap = [];
    if (h.kind === "del") {   // lines went between source lines r[0] and r[0] + 1: the block that lost them, else the gap a whole block left
      // a block lost them when they went from inside it, or from its end or start with no blank line between
      const text = n => (h.doc.getLine(n - 1) || "").trim(), holds = n => L.find(e => +e.dataset.l <= n && +e.dataset.le >= n);
      const lost = L.find(e => +e.dataset.l <= r[0] && +e.dataset.le > r[0]) || (text(r[0]) && h.old[0].trim() && holds(r[0]))
        || (text(r[0] + 1) && h.old[h.old.length - 1].trim() && holds(r[0] + 1));
      const next = lost ? null : L.find(e => +e.dataset.l > r[0]);
      hit = [lost || next || L[L.length - 1]]; gap = lost ? [] : next ? ["gap"] : ["gap", "after"];
    }
    if (!hit.length) hit = [L.filter(e => +e.dataset.l <= r[0] + 1).pop() || L[0]];   // lines no block shows (blank ones): the block above
    for (const e of new Set(hit.map(mdHold))) {
      if (e.dataset.hk) continue;   // another edit's already
      e.classList.add("mdchg", ...gap); e.classList.toggle("del", h.kind === "del"); e.classList.toggle("cur", !!H.card && H.card.h === h);
      e.dataset.hk = h.id;
    }
  }
}
function mdChanges() {
  mdShow(); mdMarks(); placeCard();
  const n = H.list.length, a = H.announce;
  $("#chglabel").textContent = n ? `${n} edit${n > 1 ? "s" : ""}` : "";
  if (!a || !H.list.includes(a)) return;
  H.announce = null;   // the agent's new edit: show it with its card, once what brought it in is done
  setTimeout(() => { if (H.list.includes(a)) a.path === active ? mdShowChange(a) : focusHunk(a, { noFocus: true }); }, 0);
}
function mdShowChange(h, noScroll) {
  mdShow();
  const e = mdbody.querySelector(`[data-hk="${h.id}"]`); if (!e) return;
  if (!noScroll) mdScrollTo(e);
  openCard(h);
  const c = H.card && H.card.el; if (!c || c.parentNode !== mdview) return;
  const v = mdview.getBoundingClientRect(), over = c.getBoundingClientRect().bottom + 12 - v.bottom;   // keep the card's buttons in view,
  if (over > 0) mdview.scrollTop += Math.max(0, Math.min(over, e.getBoundingClientRect().top - v.top - 12));   // and the change it is about
}
function mdPlaceCard(c, h, r) {   // under the last block of the change
  const es = MD.path === h.path ? [...mdbody.querySelectorAll(`[data-hk="${h.id}"]`)] : [];
  mdbody.querySelectorAll(".mdchg").forEach(e => e.classList.toggle("cur", es.includes(e)));
  if (!es.length) { c.el.remove(); return; }
  c.el.innerHTML = cardHTML(h, r);
  if (c.el.parentNode !== mdview) mdview.appendChild(c.el);
  c.el.style.width = CARD_W + "px";
  const v = mdview.getBoundingClientRect(), a = es[0].getBoundingClientRect(), b = es[es.length - 1].getBoundingClientRect();
  const left = Math.max(4, Math.min(a.left - v.left + mdview.scrollLeft - 4, mdview.clientWidth - CARD_W - 12));
  Object.assign(c.el.style, { left: left + "px", top: b.bottom - v.top + mdview.scrollTop + 8 + "px" });
}

/* ---------------- what the writing help reads differently in Markdown ---------------- */
function mdSkipLines() {   // lines the spell check leaves alone: front matter and fenced code
  const s = new Set(); let fence = null, front = false, n = 0;
  ed.eachLine(lh => {
    const t = lh.text, i = n++, m = /^ {0,3}(`{3,}|~{3,})/.exec(t);
    if (i === 0 && /^---\s*$/.test(t)) { front = true; s.add(i); }
    else if (front) { s.add(i); if (/^(---|\.\.\.)\s*$/.test(t)) front = false; }
    else if (fence) { s.add(i); if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !t.trim().replace(/^[`~]+/, "")) fence = null; }
    else if (m) { fence = m[1]; s.add(i); }
  });
  return s;
}
const mdOutline = () => MD.heads.map(h => ({ kind: "sec", level: h.level, title: h.title, star: true, plain: true, file: MD.path, line: h.line }));
