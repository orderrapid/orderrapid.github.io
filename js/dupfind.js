// Possible duplicates in an area's inventory: one medicine under two entries.
//  pack: same name, different pack        (Dolo 650 Tablet 10 Tablet / 15 Tablet)
//  name: name almost the same, same pack  (Tasiron Drops 30 ml / Tasiron Orange Drops 30 ml)
// Not a duplicate: other numbers (650 / 500), other form (drops / suspension), or extra short
// letters that make another medicine (SP, MD, CT, LX, Forte, Plus …). The team confirms each pair.
const FORM = { tablet: 'tab', tablets: 'tab', tab: 'tab', tabs: 'tab', capsule: 'cap', capsules: 'cap', cap: 'cap', caps: 'cap',
  drop: 'drops', drops: 'drops', syrup: 'syr', syp: 'syr', suspension: 'susp', susp: 'susp', cream: 'cream', gel: 'gel', ointment: 'oint',
  lotion: 'lotion', powder: 'pwd', sachet: 'sachet', injection: 'inj', spray: 'spray', solution: 'sol', soap: 'soap', shampoo: 'shampoo',
  oil: 'oil', inhaler: 'inh', respules: 'resp', strip: 'strip', strips: 'strip', kit: 'kit', chewable: 'chew', er: 'er', sr: 'sr' };
const VARIANT = new Set(['forte', 'plus', 'xl', 'sr', 'er', 'cr', 'mr', 'ds', 'dsr', 'am', 'lc', 'ls', 'kid', 'kids', 'junior', 'max', 'ultra',
  'gold', 'fort', 'trio', 'total', 'xr', 'new', 'advance', 'advanced', 'active', 'pro', 'neo', 'duo', 'sugarfree', 'sugar', 'free', 'baby',
  'adult', 'women', 'men', 'mini', 'lite', 'extra', 'strong', 'excella', 'fusion', 'stage', 'premium']);
const UNITS = /^(\d+(?:\.\d+)?)(mg|mcg|ml|gm|g|iu|kg|%)$/;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9.%]+/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s) => norm(s).split(' ').filter(Boolean).map((w) => { const m = w.match(UNITS); return m ? m[1] : w; });

function prep(r, i) {
  const w = tokens(r.n);
  const forms = [...new Set(w.filter((x) => FORM[x]).map((x) => FORM[x]))].sort().join(',');
  const words = w.filter((x) => !FORM[x]);
  const nums = [...new Set(words.filter((x) => /^\d/.test(x)))].sort().join(',');
  return { i, key: w.join(' '), forms, words, nums, brand: words.find((x) => !/^\d/.test(x)) || '', pack: norm(r.p) };
}

// rows: [{ n, p, q }]  →  { pairs: [{ i, j, k }] (row indexes), twice: [row index …] (same name + pack again) }
export function findDups(rows) {
  const P = rows.map(prep), byBrand = new Map(), seen = new Map(), twice = [];
  for (const x of P) {
    const k = `${x.key}|${x.pack}`;
    if (seen.has(k)) { twice.push(x.i); continue; }
    seen.set(k, x.i);
    if (!x.brand) continue;
    if (!byBrand.has(x.brand)) byBrand.set(x.brand, []);
    byBrand.get(x.brand).push(x);
  }
  const pairs = [];
  for (const L of byBrand.values()) {
    if (L.length < 2 || L.length > 400) continue;
    for (let a = 0; a < L.length; a++) for (let b = a + 1; b < L.length; b++) {
      const A = L[a], B = L[b];
      if (A.nums !== B.nums || A.forms !== B.forms) continue;
      if (A.key === B.key) { if (A.pack !== B.pack) pairs.push({ i: A.i, j: B.i, k: 'pack' }); continue; }
      if (A.pack !== B.pack) continue;
      const wa = new Set(A.words), wb = new Set(B.words);
      const [sm, bg] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
      if (![...sm].every((x) => bg.has(x)) || sm.size === bg.size) continue;
      const extra = [...bg].filter((x) => !sm.has(x));
      if (extra.some((e) => VARIANT.has(e) || /^\d/.test(e) || e.length <= 3)) continue;
      pairs.push({ i: A.i, j: B.i, k: 'name' });
    }
  }
  return { pairs, twice };
}
