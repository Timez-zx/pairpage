// Run in an Overleaf project tab. Gives the agent pairpageOverleaf.selection(), .text()
// and .suggest(), and puts Accept / Reject buttons on its suggestion comments, which
// apply the change in the page without the agent. Running it again changes nothing.
(() => {
  if (window.pairpageOverleaf) return window.pairpageOverleaf.status();
  const ARROW = '\n→ ', KEY = 'pairpage:overleaf:';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const view = () => overleaf.unstable.store.get('editor.view');
  const docId = () => overleaf.unstable.store.get('editor.open_doc_id');

  // Comment ranges are decorations of class ol-cm-change-c, keyed by thread id.
  function threads() {
    const out = [], v = view();
    for (const p of v.plugins || []) {
      const rs = p.value && p.value.decorations;
      if (!rs || typeof rs.iter !== 'function') continue;
      for (const c = rs.iter(); c.value; c.next()) {
        const s = c.value.spec || {};
        if (String(s.class || '').includes('ol-cm-change-c') && s.id) out.push({ id: s.id, from: c.from, to: c.to });
      }
      if (out.length) break;
    }
    return out;
  }

  async function suggest(quote, replacement, why, model) {
    const v = view(), text = v.state.doc.toString(), at = text.indexOf(quote);
    if (at < 0) return { ok: false, error: 'quote not found in ' + overleaf.unstable.store.get('editor.open_doc_name') };
    if (text.indexOf(quote, at + 1) >= 0) return { ok: false, error: 'quote occurs more than once; quote more words' };
    v.dispatch({ selection: { anchor: at, head: at + quote.length }, scrollIntoView: true });
    v.focus();
    await sleep(300);
    const add = document.querySelector('button[aria-label="Add comment"]');
    if (!add) return { ok: false, error: 'no Add comment button' };
    add.click();
    let host;
    for (let i = 0; i < 20 && !host; i++) {
      await sleep(100);
      host = document.querySelector('form.review-panel-entry-content .review-panel-add-comment-editor');
    }
    if (!host) return { ok: false, error: 'comment box did not open' };
    const box = host.shadowRoot.querySelector('.cm-content').cmView.view;
    box.dispatch({ changes: { from: 0, to: box.state.doc.length, insert: `${model}: ${why}${ARROW}${replacement}` } });
    await sleep(100);
    [...host.closest('form').querySelectorAll('button')].find((b) => b.type === 'submit').click();
    let id = null;
    for (let i = 0; i < 30 && !id; i++) {
      await sleep(100);
      const t = threads().find((t) => t.from === at);
      if (t) id = t.id;
    }
    if (!id) return { ok: false, error: 'the comment did not appear' };
    localStorage.setItem(KEY + id, JSON.stringify({ doc: docId(), quote, replacement }));
    // The comment shows at once but reaches the server a few seconds later; a reload
    // before then loses it. Wait until the server has both its message and its range.
    return { ok: true, thread: id, saved: await saved(id) };
  }

  async function saved(id) {
    const base = location.pathname.replace(/\/$/, '');
    for (let i = 0; i < 50; i++) {
      await sleep(300);
      try {
        const msgs = await (await fetch(base + '/threads')).json();
        if (!(msgs[id] && msgs[id].messages.length)) continue;
        const docs = await (await fetch(base + '/ranges')).json();
        if (docs.some((d) => ((d.ranges || {}).comments || []).some((c) => c.op.t === id))) return true;
      } catch (e) { /* retry */ }
    }
    return false;
  }

  function entryThread(entry) {
    const pos = Number(entry.dataset.pos);
    return threads().find((t) => t.from === pos);
  }

  function resolve(entry) {
    const b = [...entry.querySelectorAll('button')].find((b) => b.textContent.includes('Resolve'));
    if (b) b.click();
  }

  function accept(entry) {
    const t = entryThread(entry), saved = t && JSON.parse(localStorage.getItem(KEY + t.id) || 'null');
    if (!t || !saved) return;
    const v = view(), now = v.state.sliceDoc(t.from, t.to);
    if (now !== saved.quote && !confirm('This text changed since the suggestion. Replace it anyway?')) return;
    resolve(entry);
    v.dispatch({ changes: { from: t.from, to: t.to, insert: saved.replacement } });
    localStorage.removeItem(KEY + t.id);
  }

  function reject(entry) {
    const t = entryThread(entry);
    resolve(entry);
    if (t) localStorage.removeItem(KEY + t.id);
  }

  function button(label, primary, act) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className = 'btn btn-sm ' + (primary ? 'btn-primary' : 'btn-secondary');
    b.style.marginRight = '6px';
    b.addEventListener('click', (e) => { e.stopPropagation(); act(b.closest('.review-panel-entry')); });
    return b;
  }

  function decorate() {
    for (const entry of document.querySelectorAll('.review-panel-entry-comment')) {
      if (entry.querySelector('.pairpage-actions')) continue;
      const t = entryThread(entry);
      if (!t || !localStorage.getItem(KEY + t.id)) continue;
      const bar = document.createElement('div');
      bar.className = 'pairpage-actions';
      bar.style.margin = '6px 0 2px';
      bar.append(button('Accept', true, accept), button('Reject', false, reject));
      const body = entry.querySelector('.review-panel-comment');
      (body || entry).append(bar);
    }
  }

  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; decorate(); });
  }).observe(document.body, { childList: true, subtree: true });

  // What the user selected: in the source when the editor has focus or the PDF has no
  // selection, otherwise in the PDF preview (pdf.js text layers in this document).
  function selection() {
    const v = view(), file = overleaf.unstable.store.get('editor.open_doc_name');
    const m = v.state.selection.main, doc = v.state.doc;
    const source = m.empty ? null : {
      file, line: doc.lineAt(m.from).number, endLine: doc.lineAt(m.to).number, text: doc.sliceString(m.from, m.to),
    };
    const s = window.getSelection(), node = s && s.rangeCount && s.anchorNode;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const page = el && el.closest('.pdf-viewer [data-page-number]');
    const pdf = page && String(s).trim() ? { page: Number(page.dataset.pageNumber), text: String(s) } : null;
    const inEditor = document.activeElement && document.activeElement.closest('.cm-editor');
    if (pdf && !inEditor) return { where: 'pdf', file, ...pdf };
    if (source) return { where: 'source', ...source };
    return { where: null, file, text: '' };
  }

  const text = () => ({ file: overleaf.unstable.store.get('editor.open_doc_name'), text: view().state.doc.toString() });
  const status = () => ({ ok: true, doc: overleaf.unstable.store.get('editor.open_doc_name'), pending: threads().filter((t) => localStorage.getItem(KEY + t.id)).length });
  window.pairpageOverleaf = { suggest, selection, text, threads, status };
  decorate();
  return status();
})()
