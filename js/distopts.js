// Where to buy a medicine: rank the distributors whose latest list has it.
// "% off" = discount + scheme together:  1 − (1 − disc%) × a / (a + b)   for a scheme a+b
import { todayISO } from './ui.js';

// Fast / Average / Slow (Regular or Irregular) = regular items. Rare, New, Not sold, blank = not regular.
export const isRegular = (type) => /^(fast|average|slow)/i.test(String(type || '').trim());
const isSlow = (type) => /^(slow|rare)/i.test(String(type || '').trim());

const day = (v) => (v ? String(v).slice(0, 10) : '');
export const pausedNow = (d) => !!d?.paused && (!d.paused_till || day(d.paused_till) > todayISO());
export const pauseLabel = (d) => `${d.paused_reason || 'paused'}${d.paused_till ? ` · back on ${new Date(`${day(d.paused_till)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}`;

export function schemeParts(s) {
  const m = String(s || '').match(/^(\d+(?:\.\d+)?)\+(\d+(?:\.\d+)?)$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

const r1 = (x) => Math.round(x * 10) / 10;

// d: distributor row; opt: { s: scheme, q: stock, hs: list has stock } ; ctx: { qty, closing, max, type }
export function offFor(d, scheme, ctx) {
  const disc = d.disc_pct === null || d.disc_pct === undefined || d.disc_pct === '' ? null : Number(d.disc_pct);
  const sp = schemeParts(scheme);
  let factor = 1, schemeNote = '', schemeUsed = false;
  if (sp) {
    const [a, b] = sp, q = Number(ctx.qty) || 0;
    if (q < a) schemeNote = `${scheme} needs ${a} — order is ${q}`;
    else {
      const free = Math.floor(q / a) * b;
      if (isSlow(ctx.type) && Number(ctx.max) > 0 && (Number(ctx.closing) || 0) + q + free > Number(ctx.max)) schemeNote = `${scheme} — free goods go over Max`;
      else { factor = a / (a + b); schemeUsed = true; }
    }
  }
  if (disc === null) return { off: schemeUsed ? r1((1 - factor) * 100) : null, atLeast: schemeUsed, disc, schemeUsed, schemeNote };
  return { off: r1((1 - (1 - disc / 100) * factor) * 100), atLeast: false, approx: !!d.disc_approx, disc, schemeUsed, schemeNote };
}

// opts: [{ d, q, s, hs, dt, auto }] from order_dist_options; distById: Map id → distributor row
// returns { list: ranked options, paused: [names], regHidden: n, noHave: [names] }
export function rankOptions(opts, distById, ctx, nohave = []) {
  const regular = isRegular(ctx.type);
  const out = [], paused = [], noHave = [];
  let regHidden = 0;
  for (const o of opts || []) {
    const d = distById.get(Number(o.d));
    if (!d) continue;
    if (pausedNow(d)) { paused.push(d); continue; }
    if (d.regular_only && !regular) { regHidden++; continue; }
    if (nohave.includes(Number(o.d))) { noHave.push(d.name); continue; }
    const e = offFor(d, o.s, ctx);
    out.push({ id: Number(o.d), name: d.name, priority: d.priority ?? 999, stock: o.hs ? Number(o.q) : null, onList: !o.hs,
      scheme: o.s || null, listDate: o.dt, auto: !!o.auto, ...e });
  }
  out.sort((a, b) => {
    const an = a.off !== null && !a.atLeast, bn = b.off !== null && !b.atLeast;
    if (an && bn) return Math.abs(a.off - b.off) > 1 ? b.off - a.off : (a.priority - b.priority) || (b.off - a.off);
    if (an !== bn) return an ? -1 : 1;
    return (a.priority - b.priority) || ((b.off ?? -1) - (a.off ?? -1)) || ((b.stock ?? 0) - (a.stock ?? 0));
  });
  return { list: out, paused, regHidden, noHave };
}

export function offText(o) {
  if (o.off === null) return 'discount varies — ask on call';
  return `${o.atLeast ? 'at least ' : o.approx ? 'about ' : ''}${o.off}% off`;
}

// the line under the name: how the % is made up (only when there is a scheme) and the stock
export function detailText(o) {
  const parts = [];
  if (o.scheme) parts.push(o.schemeUsed ? `${o.disc !== null && o.disc !== undefined ? `${o.approx ? '~' : ''}${o.disc}% + ` : ''}scheme ${o.scheme}` : o.schemeNote);
  parts.push(o.onList ? 'on their list' : `stock ${o.stock}`);
  if (o.auto) parts.push('matched by name');
  return parts.join(' · ');
}
