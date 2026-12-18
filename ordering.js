// Reports → Ordering: how orders were placed, and Admin's suggested distributor vs the one ordered from
import { sb, check, warehouseName } from './db.js';
import { esc, $, fmtDateTime, fmtNum, downloadExcel, todayISO } from './ui.js';
import { METHODS } from './pages/orders.js';

const R = { from: null, to: null };
const isoDaysAgo = (n) => { const d = new Date(Date.now() + 330 * 60000 - n * 86400000); return d.toISOString().slice(0, 10); };
const label = (m) => (METHODS.find(([v]) => v === m) || [, m === 'not recorded' ? 'Not recorded' : m])[1];
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');

export async function drawOrdering(view, wh) {
  R.from = R.from || isoDaysAgo(30); R.to = R.to || todayISO();
  view.innerHTML = `<div class="filters">
      <label class="small">From <input type="date" id="of" value="${R.from}"></label>
      <label class="small">To <input type="date" id="ot" value="${R.to}"></label>
      <button class="btn ghost small" id="odl">Download Excel</button></div>
    <div id="oout"><div class="loading">Loading…</div></div>`;
  $('#of', view).onchange = (e) => { R.from = e.target.value || isoDaysAgo(30); drawOrdering(view, wh); };
  $('#ot', view).onchange = (e) => { R.to = e.target.value || todayISO(); drawOrdering(view, wh); };
  const args = { p_warehouse_id: Number(wh), p_from: R.from, p_to: R.to };
  let m, s;
  try { [m, s] = await Promise.all([sb.rpc('report_order_methods', args).then(check), sb.rpc('report_suggested_given', args).then(check)]); }
  catch (e) { $('#oout', view).innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
  const totalOrders = m.methods.reduce((a, x) => a + x.orders, 0);
  const people = [...new Set(m.people.map((p) => p.name))];
  const keys = [...new Set(m.people.map((p) => p.m))];
  $('#oout', view).innerHTML = `
    <h3>How orders were placed — ${esc(warehouseName(wh))}</h3>
    ${m.methods.length ? `<div class="scroll"><table class="tbl"><tr><th>Placed by</th><th class="num">Orders</th><th class="num">Share</th><th class="num">Medicines</th><th class="num">Arrived</th><th class="num">Avg. time to arrive</th></tr>
      ${m.methods.map((x) => `<tr><td><b>${esc(label(x.m))}</b></td><td class="num">${fmtNum(x.orders)}</td><td class="num">${pct(x.orders, totalOrders)}</td>
        <td class="num">${fmtNum(x.medicines)}</td><td class="num">${fmtNum(x.arrived)}</td><td class="num">${x.hours != null ? `${fmtNum(x.hours, 1)} h` : '—'}</td></tr>`).join('')}</table></div>
      <h3>By person</h3>
      <div class="scroll"><table class="tbl"><tr><th>Person</th>${keys.map((k) => `<th class="num">${esc(label(k))}</th>`).join('')}<th class="num">Total orders</th></tr>
        ${people.map((n) => { const row = m.people.filter((p) => p.name === n); return `<tr><td>${esc(n)}</td>${keys.map((k) => `<td class="num">${fmtNum(row.find((p) => p.m === k)?.orders || 0)}</td>`).join('')}
          <td class="num"><b>${fmtNum(row.reduce((a, p) => a + p.orders, 0))}</b></td></tr>`; }).join('')}</table></div>
      <p class="muted small">"Not recorded" = orders placed before this was asked. Time to arrive = from placing the order to the first medicine in the purchase upload.</p>`
      : '<p class="muted">No orders in these dates.</p>'}
    <h3>Admin's suggested distributor vs the one ordered from</h3>
    ${s.total ? `<div class="kv"><div><span>Medicines with a suggestion</span><b>${fmtNum(s.total)}</b></div>
        <div><span>Ordered from the suggested distributor</span><b>${fmtNum(s.followed)}</b> <span class="small muted">${pct(s.followed, s.total)}</span></div>
        <div><span>Changed</span><b>${fmtNum(s.total - s.followed)}</b></div></div>
      <div class="scroll"><table class="tbl"><tr><th>Person</th><th class="num">Medicines</th><th class="num">As suggested</th><th class="num">Changed</th></tr>
        ${s.people.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${fmtNum(p.lines)}</td><td class="num">${fmtNum(p.followed)} <span class="small muted">${pct(p.followed, p.lines)}</span></td><td class="num">${fmtNum(p.lines - p.followed)}</td></tr>`).join('')}</table></div>
      ${s.changed.length ? `<h4>Changed</h4><div class="scroll"><table class="tbl"><tr><th>Medicine</th><th>Suggested</th><th>Ordered from</th><th>PO No.</th><th>By</th><th>When</th></tr>
        ${s.changed.slice(0, 300).map((c) => `<tr><td>${esc(c.name)} <span class="muted">${esc(c.pack || '')}</span></td><td>${esc(c.sugg || '')}</td><td><b>${esc(c.given || '')}</b></td>
          <td>${esc(c.no || '')}</td><td>${esc(c.by || '')}</td><td class="nowrap">${fmtDateTime(c.at)}</td></tr>`).join('')}</table></div>` : ''}`
      : '<p class="muted">No medicines from an Admin order sheet with a suggested distributor were ordered in these dates.</p>'}`;
  $('#odl', view).onclick = () => downloadExcel(`Ordering ${warehouseName(wh)} ${R.from} to ${R.to}.xlsx`, {
    'How placed': m.methods.map((x) => ({ 'Placed by': label(x.m), Orders: x.orders, Medicines: x.medicines, Arrived: x.arrived, 'Avg hours to arrive': x.hours ?? '' })),
    'By person': m.people.map((p) => ({ Person: p.name, 'Placed by': label(p.m), Orders: p.orders, Medicines: p.medicines })),
    'Suggested vs given': s.people.map((p) => ({ Person: p.name, Medicines: p.lines, 'As suggested': p.followed, Changed: p.lines - p.followed })),
    Changed: s.changed.map((c) => ({ Medicine: c.name, Pack: c.pack, Qty: Number(c.qty), Suggested: c.sugg, 'Ordered from': c.given, 'PO No.': c.no, By: c.by, When: fmtDateTime(c.at) })),
  });
}
