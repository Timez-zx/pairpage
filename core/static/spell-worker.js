// Spell checking off the main thread: Typo.js with the en_US Hunspell dictionary.
importScripts("https://cdn.jsdelivr.net/npm/typo-js@1.2.4/typo.js");
const DICT = "https://cdn.jsdelivr.net/npm/typo-js@1.2.4/dictionaries/en_US/en_US";
let typo = null;
const ready = Promise.all([fetch(DICT + ".aff").then(r => r.text()), fetch(DICT + ".dic").then(r => r.text())])
  .then(([aff, dic]) => { typo = new Typo("en_US", aff, dic); postMessage({ ready: true }); })
  .catch(e => postMessage({ error: String(e) }));
onmessage = async e => {
  await ready;
  if (!typo) return;
  const m = e.data;
  if (m.check) postMessage({ checked: m.check.map(w => [w, typo.check(w)]) });
  if (m.suggest) postMessage({ suggest: m.suggest, list: typo.suggest(m.suggest, 6) });
};
