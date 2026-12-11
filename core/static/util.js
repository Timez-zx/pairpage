// Shared helpers: DOM, storage, icons, toast, diff.
pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
const $ = s => document.querySelector(s);
const api = (p, o) => fetch(p, Object.assign({ cache: "no-store" }, o));
const postJSON = (p, body) => api(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const enc = encodeURIComponent;
const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const base = p => p.split("/").pop();
// The reader: this page at /read/<id> shows one PDF from elsewhere, read with the agent, with no paper beside it (reading.js)
const READER = (location.pathname.match(/^\/read\/([0-9a-f]{12})$/) || [])[1] || null;
const KEY = READER ? "pe:reader:" : "pe:";   // the reader keeps its own layout: sidebar, zoom, sharing
const store = {
  get(k, d) { try { const v = localStorage.getItem(KEY + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch {} },
};
const ICON = {
  tex: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  bib: '<path d="M5 19.5v-15A1.5 1.5 0 0 1 6.5 3H19v15H6.5a1.5 1.5 0 0 0 0 3H19"/><path d="M9 7h6"/>',
  code: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5m-9 5-2 2 2 2m4-4 2 2-2 2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  chev: '<path d="m9 6 6 6-6 6"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>', check: '<path d="M5 12.5 10 17l9-10"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16.2h.01"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  fig: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 16 5-5 4 4 3-3 6 6"/>',
  table: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M9 5v14"/>',
  hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', fold: '<path d="m11 6-6 6 6 6M19 6l-6 6 6 6"/>',
  book: '<path d="M3 5h6a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5H3zM21 5h-6a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5H21z"/>',
};
const icon = (n, cls = "") => `<svg class="i ${cls}" viewBox="0 0 24 24">${ICON[n]}</svg>`;
const fileIcon = p => /\.bib$/.test(p) ? "bib" : /\.(sty|cls)$/.test(p) ? "code" : "tex";
let toastT;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400); }
const nowISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 19); };   // local time, like the server's
const sameArr = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- diff (Myers, after trimming the common prefix and suffix) ----
// ops: ["=", i, j] | ["-", i] | ["+", j]
function diffOps(A, B, maxD = 4000) {
  const ops = [];
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) { ops.push(["=", s, s]); s++; }
  let ea = A.length, eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const mid = myers(A, B, s, ea - s, s, eb - s, maxD);
  if (mid) for (const o of mid) ops.push(o);
  else { for (let i = s; i < ea; i++) ops.push(["-", i]); for (let j = s; j < eb; j++) ops.push(["+", j]); }
  for (let k = 0; ea + k < A.length; k++) ops.push(["=", ea + k, eb + k]);
  return ops;
}
function myers(A, B, ao, n, bo, m, maxD) {
  if (!n && !m) return [];
  const max = n + m, off = max + 1, v = new Int32Array(2 * max + 3), trace = [];
  for (let d = 0; d <= Math.min(max, maxD); d++) {
    trace.push({ k0: -d - 1, arr: v.slice(off - d - 1, off + d + 2) });
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[ao + x] === B[bo + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, d, A, B, ao, n, bo, m);
    }
  }
  return null;
}
function backtrack(trace, D, A, B, ao, n, bo, m) {
  const get = (t, k) => t.arr[k - t.k0];
  let x = n, y = m; const out = [];
  for (let d = D; d > 0; d--) {
    const t = trace[d], k = x - y;
    const pk = (k === -d || (k !== d && get(t, k - 1) < get(t, k + 1))) ? k + 1 : k - 1;
    const px = get(t, pk), py = px - pk;
    while (x > px && y > py) { out.push(["=", ao + x - 1, bo + y - 1]); x--; y--; }
    if (x === px) out.push(["+", bo + y - 1]); else out.push(["-", ao + x - 1]);
    x = px; y = py;
  }
  while (x > 0 && y > 0) { out.push(["=", ao + x - 1, bo + y - 1]); x--; y--; }
  return out.reverse();
}
// line hunks: [{o0, o1, n0, n1}] half-open ranges in A and B
function hunksOf(A, B) {
  const hs = []; let cur = null, i = 0, j = 0;
  for (const op of diffOps(A, B)) {
    if (op[0] === "=") { if (cur) { hs.push(cur); cur = null; } i = op[1] + 1; j = op[2] + 1; }
    else {
      if (!cur) cur = { o0: i, o1: i, n0: j, n1: j };
      if (op[0] === "-") { i = op[1] + 1; cur.o1 = i; } else { j = op[1] + 1; cur.n1 = j; }
    }
  }
  if (cur) hs.push(cur);
  return hs;
}
const tokens = s => s.match(/\s+|\\[A-Za-z@]+|[A-Za-z0-9À-ɏ]+|[^\sA-Za-z0-9]/g) || [];
function wordDiffHTML(oldText, newText) {
  const a = tokens(oldText), b = tokens(newText); let h = "";
  for (const op of diffOps(a, b)) {
    if (op[0] === "=") h += esc(a[op[1]]);
    else if (op[0] === "-") h += `<del>${esc(a[op[1]])}</del>`;
    else h += `<ins>${esc(b[op[1]])}</ins>`;
  }
  return h.replace(/<\/del><del>/g, "").replace(/<\/ins><ins>/g, "");
}
