// Startup: restore the layout, load every source, then poll the server. The reader starts on its own (reading.js).
(async () => {
  watchCode();
  if (READER) return startReader();
  if (store.get("side", false) !== true) document.body.classList.add("noside");   // the sidebar starts hidden: ⌘B or the top-left button
  const view = store.get("view", "files");
  showView(document.querySelector(`.stabs [data-view="${view}"]`) ? view : "files");   // a view this version no longer has opens Files
  toggleChanges(store.get("showchg", true));
  setShare(shareOn);
  const m = await (await api("/main")).json();
  mainFile = m.main; $("#title").innerHTML = `${esc(m.name)}<small>${esc(m.main)}</small>`; document.title = m.name + (m.kind === "md" ? " — Markdown" : " — paper");
  if (m.kind === "md") await mdStart();   // a Markdown file: its rendered preview takes the PDF's place (markdown.js)
  const st = await (await api("/status")).json();
  sources = st.sources; treeKeys = Object.keys(sources).sort().join("|");
  await Promise.all(Object.keys(sources).map(load));   // sources are small: load them all so switching is instant
  const saved = store.get("tabs", []).filter(p => files.has(p));
  tabs = saved.length ? saved : [mainFile];
  const act = store.get("active", null);
  startSpell();
  await openFile(act && tabs.includes(act) ? act : tabs[0]);
  setSpell(SP.on);
  restoreHunks();
  renderTree();
  poll();
})();

// After a pairpage update, `open` replaces this page's server with one running the new code (same port).
// Reload into the new code then, once nothing is unsaved and you have stopped typing for a moment.
let codeId = null, lastInput = 0;
addEventListener("keydown", () => lastInput = Date.now(), true);
async function watchCode() {
  try {
    const code = (await (await api("/main")).json()).code;
    if (codeId == null) codeId = code;
    else if (code && code !== codeId && Date.now() - lastInput > 3000 &&
             (READER || ![...files.values()].some(isDirty))) return location.reload();
  } catch {}
  setTimeout(watchCode, 2000);
}
