// Startup: restore the layout, load every source, then poll the server.
(async () => {
  const side = store.get("side", null);
  if (side === false || (side === null && innerWidth <= 1000)) document.body.classList.add("noside");
  showView(store.get("view", "files"));
  toggleChanges(store.get("showchg", true));
  setShare(shareOn);
  const m = await (await api("/main")).json();
  mainFile = m.main; $("#title").innerHTML = `${esc(m.name)}<small>${esc(m.main)}</small>`; document.title = m.name + " — paper";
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
