// Orders → Less than needed: orders placed for less qty than needed, and why
// (distributor had only that much → rest kept pending, or "we need only this").
import { sb, check, state, warehouseName } from '../db.js';
import { esc, $, fmtDateTime, fmtNum, downloadExcel, warehouseOptions } from '../ui.js';

const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const F = { from: iso(new Date(Date.now() - 29 * 864e5)), to: iso(new Date()), wh: '', why: 'dist_short' };
const WHY = { dist_short: 'Distributor had less', need_less: 'We need only this' };

export async function drawLessQty(view) {
  view.innerHTML = '<div class="loading">Loading…</div>';
  let rows;
  try { rows = await sb.rpc('order_short_report', { p_from: F.from, p_to: F.to, p_warehouse_id: F.wh ? Number(F.wh) : null }).then(check) || []; }
  catch (e) { view.innerHTML = `<div class="note error">${esc(e.message)}${/order_short_report/.test(e.message) ? ' — Admin needs to run SQL file 41 first.' : ''}</div>`; return; }
  const list = rows.filter((r) => !F.why || r.reason === F.why);
  const byDist = new Map();
  list.forEach((r) => { const k = r.dist || '—', x = byDist.get(k) || { n: 0, wanted: 0, got: 0 }; x.n++; x.wanted += Number(r.wanted) || 0; x.got += Number(r.qty) || 0; byDist.set(k, x); });
  view.innerHTML = `<p class="muted small">Orders placed for less than the needed qty. "Distributor had less" keeps the rest pending on the Order Sheet.</p>
    <div class="filters">
      <label>From <input type="date" id="lf" value="${F.from}"></label><label>To <input type="date" id="lt" value="${F.to}"></label>
      <label>Area <select id="lw"><option value="">All areas</option>${warehouseOptions(state.warehouses, F.wh)}</select></label>
      <label>Why <select id="ly"><option value="">All</option>${Object.entries(WHY).map(([v, l]) => `<option value="${v}" ${F.why === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="btn ghost" id="lx">Download Excel</button></div>
    <h3>By distributor</h3><div class="scroll"><table class="tbl compact"><tr><th>Distributor</th><th class="num">Times</th><th class="num">Needed</th><th class="num">Given</th><th class="num">Short</th></tr>
    ${[...byDist].sort((a, b) => b[1].n - a[1].n).map(([d, x]) => `<tr><td>${esc(d)}</td><td class="num">${fmtNum(x.n)}</td><td class="num">${fmtNum(x.wanted)}</td><td class="num">${fmtNum(x.got)}</td><td class="num"><b>${fmtNum(x.wanted - x.got)}</b></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Nothing in these dates</td></tr>'}</table></div>
    <h3>Lines (${fmtNum(list.length)})</h3><div class="scroll"><table class="tbl compact"><tr><th>When</th><th>Area</th><th>Medicine</th><th>Distributor</th><th class="num">Needed</th><th class="num">Ordered</th><th>Why</th><th>By</th><th>PO No.</th></tr>
    ${list.slice(0, 500).map((r) => `<tr><td>${fmtDateTime(r.placed_at)}</td><td>${esc(warehouseName(r.warehouse_id))}</td><td>${esc(r.item)} <span class="muted small">${esc(r.pack || '')}</span></td><td>${esc(r.dist || '')}</td>
      <td class="num">${fmtNum(r.wanted)}</td><td class="num">${fmtNum(r.qty)}</td><td>${WHY[r.reason] || ''}</td><td>${esc(r.by || '')}</td><td>${esc(r.order_no || '')}</td></tr>`).join('')}</table></div>`;
  const re = () => { F.from = $('#lf', view).value; F.to = $('#lt', view).value; F.wh = $('#lw', view).value; F.why = $('#ly', view).value; drawLessQty(view); };
  ['#lf', '#lt', '#lw', '#ly'].forEach((s) => { $(s, view).onchange = re; });
  $('#lx', view).onclick = () => downloadExcel(`Less than needed ${F.from} to ${F.to}.xlsx`, { Lines: [['Placed', 'Area', 'Medicine', 'Pack', 'Distributor', 'Needed', 'Ordered', 'Short', 'Why', 'By', 'PO No.', 'Sheet no'],
    ...list.map((r) => [fmtDateTime(r.placed_at), warehouseName(r.warehouse_id), r.item, r.pack, r.dist, Number(r.wanted), Number(r.qty), Number(r.wanted) - Number(r.qty), WHY[r.reason], r.by, r.order_no, r.sheet_no || ''])] });
}
