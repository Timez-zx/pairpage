// Readable text for the suggestion card: a small LaTeX-to-prose renderer. It expands the project's own macros, prints
// \cite and \ref the way the PDF numbers them (from the .aux file), keeps italics and bold, and drops layout commands.
// It covers what prose paragraphs use; anything it doesn't know falls back to its text.
const TX = { macros: new Map(), key: "", refs: { cites: {}, labels: {} } };
async function loadRefs() { try { TX.refs = await (await api("/refs")).json(); } catch (e) { /* keep the last ones */ } }

// the {...} group that starts at t[i] (balanced, \{ \} skipped): its text and where it ends
function texGroup(t, i) {
  if (t[i] !== "{") return null;
  for (let k = i + 1, d = 1; k < t.length; k++) {
    if (t[k] === "\\") { k++; continue; }
    if (t[k] === "{") d++;
    else if (t[k] === "}" && --d === 0) return { text: t.slice(i + 1, k), end: k + 1 };
  }
  return { text: t.slice(i + 1), end: t.length };
}
// \newcommand, \renewcommand, \providecommand and \def in the loaded .tex/.sty/.cls files, rescanned when they change
function scanMacros() {
  const srcs = [...files].filter(([p]) => /\.(tex|sty|cls)$/.test(p));
  const key = srcs.map(([p, f]) => p + f.doc.changeGeneration()).join("|");
  if (key === TX.key) return;
  TX.key = key; TX.macros = new Map();
  for (const [, f] of srcs) {
    const t = f.doc.getValue().replace(/(^|[^\\])%.*$/gm, "$1");
    const re = /\\(?:re|provide)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?\s*(?:\[(\d)\])?\s*(?:\[([^\]]*)\])?\s*(?=\{)/g;
    let m;
    while ((m = re.exec(t))) { const g = texGroup(t, re.lastIndex); if (g) TX.macros.set(m[1], { n: +(m[2] || 0), opt: m[3], body: g.text }); }
    const rd = /\\def\\([A-Za-z@]+)([^{\n]*)(?=\{)/g;
    while ((m = rd.exec(t))) { const g = texGroup(t, rd.lastIndex); if (g) TX.macros.set(m[1], { n: (m[2].match(/#\d/g) || []).length, delim: m[2].replace(/#\d/g, ""), body: g.text }); }
  }
}

const TX_SYM = { S: "§", P: "¶", ldots: "…", dots: "…", textendash: "–", textemdash: "—", LaTeX: "LaTeX", TeX: "TeX", copyright: "©",
  textregistered: "®", texttrademark: "™", textdegree: "°", textbar: "|", textbackslash: "\\", textasciitilde: "~", textunderscore: "_" };
const TX_MATH = { times: "×", cdot: "·", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", sim: "∼", pm: "±", infty: "∞",
  rightarrow: "→", to: "→", leftarrow: "←", Rightarrow: "⇒", alpha: "α", beta: "β", gamma: "γ", delta: "δ", Delta: "Δ", epsilon: "ε", varepsilon: "ε",
  theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ", sigma: "σ", Sigma: "Σ", tau: "τ", phi: "φ", omega: "ω", sum: "∑", prod: "∏", in: "∈",
  cdots: "⋯", ldots: "…", log: "log", max: "max", min: "min", lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉", mid: "|", cap: "∩", cup: "∪",
  subseteq: "⊆", forall: "∀", exists: "∃", prime: "′", circ: "∘", ll: "≪", gg: "≫", propto: "∝", sqrt: "√", quad: " ", qquad: " " };
const TX_BIN = new Set(["times", "cdot", "leq", "le", "geq", "ge", "neq", "ne", "approx", "sim", "pm", "rightarrow", "to", "leftarrow", "Rightarrow",
  "in", "cap", "cup", "subseteq", "ll", "gg", "propto", "mid"]);
const TX_UNIT = { nano: "n", micro: "µ", milli: "m", kilo: "k", mega: "M", giga: "G", tera: "T", second: "s", byte: "B", bit: "b", hertz: "Hz",
  meter: "m", metre: "m", gram: "g", watt: "W", joule: "J", volt: "V", percent: "%", minute: "min", hour: "h", per: "/", square: "²", cubic: "³" };
const TX_STYLE = { emph: "i", textit: "i", textsl: "i", textbf: "b", texttt: "tt", url: "tt", path: "tt", textsc: "sc", mathbf: "b", mathit: "i", boldsymbol: "b",
  mathrm: "", text: "", textrm: "", textsf: "", textup: "", textnormal: "", underline: "", mbox: "", hbox: "", makebox: "", fbox: "", mathcal: "", mathbb: "" };
const TX_DECL = { bfseries: "b", bf: "b", itshape: "i", it: "i", em: "i", slshape: "i", ttfamily: "tt", tt: "tt", scshape: "sc", sc: "sc" };
const TX_SKIP = new Set(["label", "vspace", "hspace", "includegraphics", "input", "include", "bibliography", "bibliographystyle", "setlength",
  "addtolength", "color", "ding", "phantom", "hphantom", "vphantom", "nocite", "hypersetup", "usepackage", "documentclass", "exclude", "pagestyle",
  "thispagestyle", "linespread", "fontsize"]);
const TX_DROP = new Set(["xspace", "noindent", "centering", "raggedright", "raggedleft", "par", "newline", "linebreak", "nolinebreak", "smallskip",
  "medskip", "bigskip", "newpage", "clearpage", "maketitle", "hfill", "vfill", "protect", "relax", "small", "footnotesize", "scriptsize", "tiny",
  "large", "Large", "LARGE", "normalsize", "selectfont", "displaystyle", "left", "right", "big", "Big", "bigl", "bigr", "toprule", "midrule",
  "bottomrule", "hline", "cline", "allowbreak", "frenchspacing", "unskip", "ignorespaces", "leavevmode", "null"]);
const TX_REFNAME = { section: "section", subsection: "subsection", subsubsection: "subsubsection", paragraph: "paragraph", chapter: "chapter",
  appendix: "Appendix", figure: "Figure", table: "Table", equation: "Equation", footnote: "footnote", item: "item", algorithm: "Algorithm",
  lstlisting: "Listing", theorem: "Theorem", lemma: "Lemma", definition: "Definition", page: "page" };

// LaTeX source -> runs of text, each with a style ("i", "b", "tt", "sc", "fn", "sup", "sub", or several, space-separated)
function texRuns(src) {
  scanMacros();
  const runs = [];
  const push = (t, s) => { if (!t) return; const l = runs[runs.length - 1]; if (l && l.s === s) l.t += t; else runs.push({ t, s }); };
  const add = (s, k) => (s ? s.split(" ").filter(x => x !== k).concat(k).join(" ") : k);
  const sorted = xs => xs.every(x => /^\d+$/.test(x)) ? [...xs].sort((a, b) => a - b) : xs;
  function refName(type) {
    const m = TX.macros.get(type + "autorefname");
    return m ? runsText(m.body) : TX_REFNAME[type] || "";
  }
  function runsText(s) { const out = []; walk(s, "", 0, out); return out.map(r => r.t).join(""); }
  // render t with base style; out: where to put runs (default: the result)
  function walk(t, style, depth, out = null) {
    const emit = out ? (x, s) => { const l = out[out.length - 1]; if (!x) return; if (l && l.s === s) l.t += x; else out.push({ t: x, s }); } : push;
    let i = 0, st = style, math = false, beforeMath = style;
    const stack = [];
    const args = (n, opt) => {   // n brace arguments after i (an optional [..] first if opt is defined)
      const a = [];
      while (t[i] === " ") i++;
      if (opt !== undefined) { if (t[i] === "[") { const e = t.indexOf("]", i); a.push(t.slice(i + 1, e < 0 ? t.length : e)); i = e < 0 ? t.length : e + 1; } else a.push(opt); n--; }
      for (let k = 0; k < n; k++) {
        while (t[i] === " " || t[i] === "\n") i++;
        const g = texGroup(t, i);
        if (g) { a.push(g.text); i = g.end; } else if (i < t.length) { a.push(t[i] === "\\" ? (t.slice(i).match(/^\\[A-Za-z@]+|^\\./) || [t[i]])[0] : t[i]); i += a[a.length - 1].length; }
      }
      return a;
    };
    const optArgs = () => { const o = []; while (t[i] === "[") { const e = t.indexOf("]", i); o.push(t.slice(i + 1, e < 0 ? t.length : e)); i = e < 0 ? t.length : e + 1; } return o; };
    const sub = (x, s) => { if (depth < 8) walk(x, s, depth + 1, out); };
    while (i < t.length) {
      const c = t[i];
      if (c === "%") { const e = t.indexOf("\n", i); i = e < 0 ? t.length : e + 1; while (t[i] === " ") i++; continue; }
      if (c === "{") { stack.push(st); i++; continue; }
      if (c === "}") { st = stack.length ? stack.pop() : style; i++; continue; }
      if (c === "$") {
        if (t[i + 1] === "$") i++;
        math = !math; i++;
        if (math) { beforeMath = st; st = add(st, "i"); } else st = beforeMath;
        continue;
      }
      if (c === "~") { emit(" ", st); i++; continue; }
      if (c === "\n") {
        let k = i + 1; while (t[k] === " " || t[k] === "\t") k++;
        if (t[k] === "\n") { emit("\n", st); i = k + 1; } else { emit(" ", st); i++; }
        continue;
      }
      if ((c === "^" || c === "_") && math) {
        i++; const g = texGroup(t, i);
        if (g) { sub(g.text, add(st, c === "^" ? "sup" : "sub")); i = g.end; } else { emit(t[i] || "", add(st, c === "^" ? "sup" : "sub")); i++; }
        continue;
      }
      if (c === "-" && !math) { if (t.startsWith("---", i)) { emit("—", st); i += 3; } else if (t.startsWith("--", i)) { emit("–", st); i += 2; } else { emit("-", st); i++; } continue; }
      if (c === "`") { if (t[i + 1] === "`") { emit("“", st); i += 2; } else { emit("‘", st); i++; } continue; }
      if (c === "'" && t[i + 1] === "'") { emit("”", st); i += 2; continue; }
      if (c !== "\\") { emit(c, st); i++; continue; }
      // a control symbol: \% \& \, \\ ...
      const sym = t[i + 1];
      if (sym === undefined) { i++; continue; }
      if (!/[A-Za-z@]/.test(sym)) {
        i += 2;
        if (sym === "\\") { if (t[i] === "*") i++; optArgs(); emit("\n", st); }
        else if (sym === "(" || sym === "[") { math = true; beforeMath = st; st = add(st, "i"); }
        else if (sym === ")" || sym === "]") { math = false; st = beforeMath; }
        else if (" ,;:".includes(sym)) emit(sym === "," ? " " : " ", st);
        else if ("!/-@".includes(sym)) { /* spacing hints */ }
        else emit(sym, st);
        continue;
      }
      const name = t.slice(i + 1).match(/^[A-Za-z@]+/)[0];
      i += name.length + 1;
      const star = t[i] === "*" ? (i++, true) : false;
      const spaces = i;
      while (t[i] === " " || t[i] === "\t") i++;   // TeX skips spaces after a control word
      if (t[i] === "\n" && t[i + 1] !== "\n") i++;
      const skipped = i > spaces;
      if (name in TX_STYLE) { const [x] = args(1); sub(x, TX_STYLE[name] ? add(st, TX_STYLE[name]) : st); continue; }
      if (name in TX_DECL) { st = add(st, TX_DECL[name]); continue; }
      if (name in TX_SYM) { emit(TX_SYM[name], st); if (name === "LaTeX" || name === "TeX") { if (t[i] === "{" && t[i + 1] === "}") i += 2; } continue; }
      if (math && name in TX_MATH) { emit(TX_BIN.has(name) ? " " + TX_MATH[name] + " " : TX_MATH[name], st); continue; }
      if (TX_DROP.has(name)) { if (name === "left" || name === "right" || /^big/i.test(name)) { if (t[i] === "\\") i += 2; else if (t[i]) i++; } continue; }
      if (TX_SKIP.has(name)) { optArgs(); args(1); continue; }
      if (/^(?:cite|citep|citet|citealp|parencite|textcite|autocite|Cite|citeauthor|citeyear)$/.test(name)) {
        const o = optArgs(), [keys] = args(1);
        const nums = sorted((keys || "").split(",").map(k => k.trim()).filter(Boolean).map(k => TX.refs.cites[k] || "?"));
        const note = o.length ? o[o.length - 1] : "";
        emit("[" + nums.join(", ") + (note ? ", " + note : "") + "]", st);
        continue;
      }
      if (/^(?:ref|autoref|cref|Cref|eqref|pageref|nameref|subref|vref)$/.test(name)) {
        const [keys] = args(1);
        const parts = (keys || "").split(",").map(k => k.trim()).filter(Boolean).map(k => {
          const l = TX.refs.labels[k]; if (!l) return "??";
          if (name === "pageref") return l.page;
          if (name === "eqref") return "(" + l.num + ")";
          if (name === "ref" || name === "subref" || name === "nameref") return l.num;
          let n = refName(l.type);
          if (name === "Cref" && n) n = n[0].toUpperCase() + n.slice(1);
          return n ? (/§$/.test(n) ? n + l.num : n + " " + l.num) : l.num;
        });
        emit(parts.join(", "), st);
        continue;
      }
      if (name === "footnote" || name === "footnotetext") { optArgs(); const [x] = args(1); emit(" (", add(st, "fn")); sub(x, add(st, "fn")); emit(")", add(st, "fn")); continue; }
      if (/^(?:(?:sub)*section|paragraph|subparagraph|chapter|caption|title)$/.test(name)) { optArgs(); const [x] = args(1); sub(x, name === "caption" ? st : add(st, "b")); if (name !== "caption" && name !== "paragraph") emit("\n", st); else emit(" ", st); continue; }
      if (name === "item") { const o = optArgs(); emit("\n• ", st); if (o.length) { sub(o[0], add(st, "b")); emit(" ", st); } continue; }
      if (name === "begin" || name === "end") { const [env] = args(1); if (name === "begin" && /^(tabular|tabularx|array)\*?$/.test(env || "")) { optArgs(); if (env.startsWith("tabularx")) args(1); args(1); } if (name === "begin") optArgs(); if (/^(itemize|enumerate|description|figure|table|abstract|quote|center)\*?$/.test(env || "")) emit("\n", st); continue; }
      if (name === "frac" || name === "tfrac" || name === "dfrac") { const [a, b] = args(2); sub(a, st); emit("/", st); sub(b, st); continue; }
      if (name === "SI" || name === "si" || name === "num" || name === "qty" || name === "unit") {
        optArgs();
        const [n, u] = name === "SI" || name === "qty" ? args(2) : name === "num" ? [args(1)[0], ""] : ["", args(1)[0]];
        if (n) emit(n.replace(/e(-?\d+)/, "×10^$1"), st);
        if (n && u) emit(" ", st);
        if (u) emit(u.replace(/\\([A-Za-z]+)/g, (_, k) => TX_UNIT[k] ?? "").replace(/[{}\s]/g, ""), st);
        continue;
      }
      if (name === "href") { const [, x] = args(2); sub(x, st); continue; }
      if (name === "ifthenelse") { const [, a] = args(3); sub(a, st); continue; }
      if (name === "textcolor" || name === "colorbox") { const [, x] = args(2); sub(x, st); continue; }
      // the project's own macros (after the commands above, which a class file may redefine in ways only TeX follows)
      const um = TX.macros.get(name);
      if (um && !/autorefname$/.test(name)) {
        if (um.delim && t.startsWith(um.delim, i)) i += um.delim.length;
        const a = um.n ? args(um.n, um.opt) : [];
        const body = um.body.replace(/#(\d)/g, (_, k) => a[k - 1] ?? "");
        sub(body, st);
        if (skipped && /\\xspace\b/.test(um.body) && i < t.length && !/^[.,;:!?)\]}'’\-\/]/.test(t[i])) emit(" ", st);
        continue;
      }
      if (math && /^[A-Za-z]+$/.test(name)) { emit(name, st); continue; }
      // anything else: its brace arguments that follow directly, as text (the last one, as in \textcolor{c}{x})
      optArgs();
      let last = null;
      while (t[i] === "{") { const g = texGroup(t, i); last = g.text; i = g.end; }
      if (last !== null) sub(last, st);
    }
  }
  walk(src, "", 0);
  // tidy the spacing: one space between words, none at the ends of lines
  for (const r of runs) r.t = r.t.replace(/[ \t]+/g, " ");
  runs.forEach((r, k) => { if (k && / $/.test(runs[k - 1].t)) r.t = r.t.replace(/^ /, ""); });
  const out = runs.filter(r => r.t);
  if (out.length) { out[0].t = out[0].t.replace(/^\s+/, ""); out[out.length - 1].t = out[out.length - 1].t.replace(/\s+$/, ""); }
  return out.map(r => ({ t: r.t.replace(/ ?\n ?/g, "\n").replace(/\n{2,}/g, "\n"), s: r.s })).filter(r => r.t);
}

// the old and new text as readable prose, each with the words that differ marked: [old HTML, new HTML]
function proseCompare(oldTex, newTex) {
  const toks = runs => runs.flatMap(r => tokens(r.t).map(t => ({ t, s: r.s })));
  const A = toks(texRuns(oldTex)), B = toks(texRuns(newTex));
  const ca = A.map(() => false), cb = B.map(() => false);
  for (const op of diffOps(A.map(x => x.t), B.map(x => x.t), 3000)) { if (op[0] === "-") ca[op[1]] = true; else if (op[0] === "+") cb[op[1]] = true; }
  return [proseHTML(A, ca, "del"), proseHTML(B, cb, "ins")];
}
function proseHTML(T, ch, tag) {
  // a space is marked only between two marked words, so a change reads as one stretch
  T.forEach((x, k) => { if (/^\s+$/.test(x.t)) ch[k] = !!(ch[k - 1] && ch[k + 1]); });
  let h = "";
  for (let i = 0; i < T.length;) {
    let j = i, s = "";
    while (j < T.length && T[j].s === T[i].s && ch[j] === ch[i]) s += T[j++].t;
    let x = esc(s).replace(/\n/g, "<br>");
    if (T[i].s) x = `<span class="${T[i].s}">${x}</span>`;
    h += ch[i] ? `<${tag}>${x}</${tag}>` : x;
    i = j;
  }
  return h;
}
