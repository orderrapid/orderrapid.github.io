// Stock bills (Admin / Manager / Purchase): regular orders from order to put away, checked against the Rio purchase file (GRN).
import { esc, $, $$, toast, fmtNum, downloadExcel } from '../js/ui.js';
import { ops, areaName, call, opt, hm, dur, minsSince, target, fileUrl, farText } from './lib.js';

const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const F = { from: '', to: '', area: '', tile: '', q: '' };
const mins = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 60000 : null);
const avg = (xs) => { const v = xs.filter((x) => x != null && x >= 0); return v.length ? v.reduce((t, x) => t + x, 0) / v.length : null; };
const D = (m) => (m == null ? '—' : dur(m));
const dt = (ts) => (ts ? hm(ts) : '');

// check of one received bill against Rio
export function billCheck(b) {
  const out = [];
  if (b.grn_at && Date.parse(b.grn_at) < Date.parse(b.received_at) - 2 * 60000) out.push(['bad', 'Tapped after GRN']);
  if (!b.grn_at) out.push(minsSince(b.received_at) > target('grn') ? ['bad', `GRN pending ${dur(minsSince(b.received_at))}`] : ['', 'Waiting for GRN']);
  if (b.photo_age > 300) out.push(['bad', 'Old photo']);
  if (b.loc_m > 500) out.push(['bad', farText(b.loc_m)]);
  if (b.kind === 'stock' && !b.put_away_at && b.grn_at && minsSince(b.grn_at) > target('sputaway')) out.push(['warn', 'Put away late']);
  return out;
}
// was the order delivered by the promised time?
export function onTime(o) {
  if (o.cancelled || !o.due) return null;
  if (o.came) return Date.parse(o.came) <= Date.parse(o.due) ? 'on time' : 'late';
  return Date.now() > Date.parse(o.due) ? 'late (not came)' : 'waiting';
}

export async function drawStockBills(el) {
  if (!F.from) F.from = F.to = istDay();
  const r = await call('stock_report', { p_from: F.from, p_to: F.to, p_wh: F.area ? Number(F.area) : null });
  const q = F.q.toLowerCase();
  const bills = r.bills.filter((b) => !q || `${b.dist} ${b.bill_no} ${b.arr_no || ''} ${(b.orders || []).map((o) => o.no).join(' ')}`.toLowerCase().includes(q));
  bills.forEach((b) => { b._chk = billCheck(b); });
  const nt = r.not_tapped.filter((b) => !q || `${b.dist} ${b.bill_no}`.toLowerCase().includes(q));
  const orders = r.orders.filter((o) => !o.cancelled);
  orders.forEach((o) => { o._ot = onTime(o); });
  const TILES = [
    ['all', 'Bills received', bills.length],
    ['nt', 'Not tapped (in Rio only)', nt.length, 'bad'],
    ['after', 'Tapped after GRN', bills.filter((b) => b._chk.some((c) => c[1] === 'Tapped after GRN')).length, 'bad'],
    ['grn', 'GRN pending', bills.filter((b) => !b.grn_at && minsSince(b.received_at) > target('grn')).length, 'bad'],
    ['put', 'Put away pending', bills.filter((b) => b.kind === 'stock' && !b.put_away_at).length],
  ];
  const judged = orders.filter((o) => o._ot && o._ot !== 'waiting');
  const ontimePct = judged.length ? Math.round((judged.filter((o) => o._ot === 'on time').length / judged.length) * 100) : null;
  let shown = bills;
  if (F.tile === 'after') shown = bills.filter((b) => b._chk.some((c) => c[1] === 'Tapped after GRN'));
  if (F.tile === 'grn') shown = bills.filter((b) => !b.grn_at && minsSince(b.received_at) > target('grn'));
  if (F.tile === 'put') shown = bills.filter((b) => b.kind === 'stock' && !b.put_away_at);

  // distributor delivery vs promise
  const byDist = new Map();
  orders.forEach((o) => { const k = o.dist || '—'; if (!byDist.has(k)) byDist.set(k, []); byDist.get(k).push(o); });
  const distRows = [...byDist.entries()].map(([d, os]) => {
    const j = os.filter((o) => o._ot && o._ot !== 'waiting');
    return { d, n: os.length, same: os.filter((o) => o.eta === 'same').length, ok: j.filter((o) => o._ot === 'on time').length, late: j.filter((o) => o._ot !== 'on time').length,
      wait: os.filter((o) => o._ot === 'waiting').length, pct: j.length ? Math.round((j.filter((o) => o._ot === 'on time').length / j.length) * 100) : null,
      avgH: avg(os.filter((o) => o.came).map((o) => mins(o.placed, o.came))) };
  }).sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101) || b.n - a.n);
  // warehouse people
  const ppl = new Map();
  bills.forEach((b) => { const k = b.received_by || '—'; if (!ppl.has(k)) ppl.set(k, { n: 0, grn: [], put: [], old: 0 }); const p = ppl.get(k); p.n++;
    p.grn.push(b.grn_at ? mins(b.received_at, b.grn_at) : null); p.put.push(b.put_away_at && b.grn_at ? mins(b.grn_at, b.put_away_at) : null); if (b.photo_age > 300) p.old++; });
  // extra items for minimum order
  const ex = new Map();
  r.extras.forEach((x) => { const k = `${x.by || '—'}|${x.dist || '—'}`; if (!ex.has(k)) ex.set(k, { by: x.by, dist: x.dist, orders: 0, items: 0, qty: 0, names: [] });
    const e = ex.get(k); e.orders++; (x.items || []).forEach((i) => { e.items++; e.qty += Number(i.qty) || 0; e.names.push(`${i.name} ×${fmtNum(i.qty)}`); }); });

  el.innerHTML = `<div class="ohdr"><h2>Stock bills</h2><button class="btn ghost small" id="rf">Refresh</button><button class="btn small" id="xl">⬇ Download Excel</button></div>
    <div class="tiles">${TILES.map(([k, l, n, c]) => `<button class="tile ${(F.tile || 'all') === k ? 'on' : ''} ${c === 'bad' && n ? 'bad' : ''}" data-tile="${k}"><b>${fmtNum(n)}</b><span>${l}</span></button>`).join('')}
      <div class="tile"><b>${ontimePct == null ? '—' : ontimePct + '%'}</b><span>Delivered on time (${judged.length} judged)</span></div></div>
    <div class="tfilters">
      <label class="field"><span>From</span><input type="date" id="tf" value="${F.from}"></label>
      <label class="field"><span>To</span><input type="date" id="tt" value="${F.to}"></label>
      <label class="field"><span>Area</span><select id="ta"><option value="">All</option>${ops.warehouses.map((w) => opt(w.id, w.name, F.area)).join('')}</select></label>
      <label class="field grow"><span>Search</span><input id="tq" placeholder="Distributor, bill no, PO no, AR no" value="${esc(F.q)}"></label>
    </div>
    ${F.tile === 'nt' ? '' : `<div class="scroll"><table class="tbl compact ttab"><thead><tr><th>Area</th><th>Distributor</th><th>Bill no</th><th>Type</th><th>Ordered</th><th>Promised</th>
      <th>Received (tap)</th><th>GRN in Rio</th><th>Rio entry took</th><th>Put away</th><th>Check</th></tr></thead><tbody>
      ${shown.map((b) => `<tr data-b="${b.id}"><td>${esc(areaName(b.warehouse_id))}</td><td>${esc(b.dist || '')}</td><td><b>${esc(b.bill_no)}</b></td>
        <td>${b.kind === 'arr' ? `<span class="chip small">${esc(b.arr_no || 'Arrangement')}</span>` : 'Stock'}${(b.orders || []).some((o) => o.extra) ? ' <span class="chip warn small">+extra</span>' : ''}</td>
        <td>${dt(b.ordered_at)}</td><td>${b.due ? `<span class="${Date.parse(b.received_at) > Date.parse(b.due) ? 'bad-text' : ''}">${dt(b.due)}</span>` : '—'}</td>
        <td>${dt(b.received_at)} <span class="muted small">${esc(b.received_by || '')}</span></td><td>${b.grn_at ? dt(b.grn_at) : '<span class="muted">—</span>'}</td>
        <td>${b.grn_at ? `<span class="${mins(b.received_at, b.grn_at) > target('grn') ? 'bad-text' : ''}">${D(mins(b.received_at, b.grn_at))}</span>` : ''}</td>
        <td>${b.put_away_at ? `${dt(b.put_away_at)} <span class="muted small">${esc(b.put_away_by || '')}</span>` : b.kind === 'stock' ? '<span class="warn-text">pending</span>' : ''}</td>
        <td>${b._chk.length ? b._chk.map(([c, t]) => `<span class="chip ${c} small">${esc(t)}</span>`).join(' ') : '<span class="chip ok small">OK</span>'}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">No bills received for these dates.</td></tr>'}
      </tbody></table></div>`}
    <h3 class="sub">Not tapped — in the Rio purchase file but never received in the app (${nt.length})</h3>
    ${nt.length ? `<div class="scroll"><table class="tbl compact"><tr><th>Area</th><th>Distributor</th><th>Bill no</th><th>GRN</th><th class="num">Lines</th><th class="num">Amount</th></tr>
      ${nt.map((b) => `<tr><td>${esc(areaName(b.warehouse_id))}</td><td>${esc(b.dist || '')}</td><td>${esc(b.bill_no)}</td><td>${dt(b.grn_at)}</td><td class="num">${b.lines}</td><td class="num">₹${fmtNum(Math.round(b.amount || 0))}</td></tr>`).join('')}</table></div>`
      : '<p class="muted small">None. (Shown after the Rio purchase file is uploaded.)</p>'}
    <h3 class="sub">Distributors — delivered by the promised time?</h3>
    ${distRows.length ? `<div class="scroll"><table class="tbl compact"><tr><th>Distributor</th><th class="num">Orders</th><th class="num">Promised same day</th><th class="num">On time</th><th class="num">Late</th><th class="num">Not due yet</th><th class="num">On time %</th><th class="num">Avg delivery</th></tr>
      ${distRows.map((x) => `<tr><td>${esc(x.d)}</td><td class="num">${x.n}</td><td class="num">${x.same}</td><td class="num">${x.ok}</td><td class="num ${x.late ? 'bad-text' : ''}">${x.late}</td><td class="num">${x.wait}</td>
        <td class="num"><b class="${x.pct != null && x.pct < 80 ? 'bad-text' : ''}">${x.pct == null ? '—' : x.pct + '%'}</b></td><td class="num">${D(x.avgH)}</td></tr>`).join('')}</table></div>` : '<p class="muted small">No orders placed in these dates.</p>'}
    <h3 class="sub">Warehouse team</h3>
    ${ppl.size ? `<table class="tbl compact"><tr><th>Received by</th><th class="num">Bills</th><th class="num">Avg received → GRN</th><th class="num">Avg GRN → put away</th><th class="num">Old photos</th></tr>
      ${[...ppl.entries()].map(([n, p]) => `<tr><td>${esc(n)}</td><td class="num">${p.n}</td><td class="num">${D(avg(p.grn))}</td><td class="num">${D(avg(p.put))}</td><td class="num ${p.old ? 'bad-text' : ''}">${p.old}</td></tr>`).join('')}</table>` : '<p class="muted small">—</p>'}
    <h3 class="sub">Extra items added for distributor minimum (${r.extras.length} order(s))</h3>
    ${ex.size ? `<table class="tbl compact"><tr><th>Added by</th><th>Distributor</th><th class="num">Times</th><th class="num">Items</th><th class="num">Qty</th><th>What</th></tr>
      ${[...ex.values()].map((e) => `<tr><td>${esc(e.by || '')}</td><td>${esc(e.dist || '')}</td><td class="num">${e.orders}</td><td class="num">${e.items}</td><td class="num">${fmtNum(e.qty)}</td><td class="small">${esc(e.names.slice(0, 6).join(', '))}${e.names.length > 6 ? '…' : ''}</td></tr>`).join('')}</table>` : '<p class="muted small">None.</p>'}`;

  $('#rf', el).onclick = () => drawStockBills(el);
  $('#tf', el).onchange = (e) => { F.from = e.target.value || istDay(); if (F.to < F.from) F.to = F.from; drawStockBills(el); };
  $('#tt', el).onchange = (e) => { F.to = e.target.value || F.from; if (F.to < F.from) F.from = F.to; drawStockBills(el); };
  $('#ta', el).onchange = (e) => { F.area = e.target.value; drawStockBills(el); };
  const tq = $('#tq', el);
  tq.oninput = () => { clearTimeout(tq._t); tq._t = setTimeout(() => { F.q = tq.value; drawStockBills(el).then(() => { const n = $('#tq', el); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }); }, 350); };
  $$('[data-tile]', el).forEach((b) => (b.onclick = () => { F.tile = b.dataset.tile === 'all' ? '' : b.dataset.tile; drawStockBills(el); }));
  $$('tr[data-b]', el).forEach((tr) => (tr.onclick = () => billDetail(r.bills.find((b) => String(b.id) === tr.dataset.b))));
  $('#xl', el).onclick = () => {
    const t = (v) => (v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
    downloadExcel(`stock-bills-${F.from}${F.to !== F.from ? `-to-${F.to}` : ''}.xlsx`, {
      Bills: [['Area', 'Distributor', 'Bill no', 'Type', 'PO / AR', 'Ordered', 'Promised', 'Received', 'Received by', 'GRN in Rio', 'Rio entry (min)', 'Put away', 'Put away by', 'Cartons', 'Check'],
        ...bills.map((b) => [areaName(b.warehouse_id), b.dist || '', b.bill_no, b.kind === 'arr' ? 'Arrangement' : 'Stock', [b.arr_no, ...(b.orders || []).map((o) => o.no)].filter(Boolean).join(', '),
          t(b.ordered_at), t(b.due), t(b.received_at), b.received_by || '', t(b.grn_at), b.grn_at ? Math.round(mins(b.received_at, b.grn_at)) : '', t(b.put_away_at), b.put_away_by || '',
          b.cartons || '', b._chk.map((c) => c[1]).join(', ') || 'OK'])],
      'Not tapped': [['Area', 'Distributor', 'Bill no', 'GRN', 'Lines', 'Amount'], ...nt.map((b) => [areaName(b.warehouse_id), b.dist || '', b.bill_no, t(b.grn_at), b.lines, Math.round(b.amount || 0)])],
      Distributors: [['Distributor', 'Orders', 'Promised same day', 'On time', 'Late', 'Not due yet', 'On time %', 'Avg delivery (h)'],
        ...distRows.map((x) => [x.d, x.n, x.same, x.ok, x.late, x.wait, x.pct ?? '', x.avgH == null ? '' : Math.round(x.avgH / 6) / 10])],
      Orders: [['PO no', 'Area', 'Distributor', 'Placed', 'By', 'Expected', 'Promised by', 'Delivery', 'Came', 'Result', 'Extra for minimum'],
        ...orders.map((o) => [o.no, areaName(o.warehouse_id), o.dist || '', t(o.placed), o.by || '', o.eta === 'same' ? 'Same day' : o.eta === 'next' ? 'Next day' : '', t(o.due),
          o.delivery === 'pilot' ? 'Our delivery boy' : 'Distributor', t(o.came), o._ot || '', o.extra ? 'Yes' : ''])],
    });
  };
}

async function billDetail(b) {
  const w = document.createElement('div');
  w.className = 'modal-wrap';
  const ev = [['Ordered', b.ordered_at], ['Promised by', b.due], ['Received (photo)', b.received_at, b.received_by], ['GRN in Rio', b.grn_at], ['Put away', b.put_away_at, b.put_away_by]]
    .filter((e) => e[1]).sort((x, y) => Date.parse(x[1]) - Date.parse(y[1]));
  w.innerHTML = `<div class="modal wide"><h3>${esc(b.dist || '')} · Bill ${esc(b.bill_no)}</h3>
    <p class="muted small">${esc(areaName(b.warehouse_id))}${b.arr_no ? ` · ${esc(b.arr_no)}` : ''}${b.brought_by ? ` · brought by ${esc(b.brought_by)}` : ''}${b.cartons ? ` · ${b.cartons} carton(s)` : ''}${b.grn_lines ? ` · Rio: ${b.grn_lines} line(s), ₹${fmtNum(Math.round(b.grn_amount || 0))}` : ''}</p>
    <div class="journey">${ev.map((e, i) => `<div class="jstep"><span class="jt">${dt(e[1])}</span><span class="jd"><b>${esc(e[0])}</b>${e[2] ? ` — ${esc(e[2])}` : ''}</span><span class="jg muted small">${i ? `+${dur(mins(ev[i - 1][1], e[1]))}` : ''}</span></div>`).join('')}</div>
    ${(b.orders || []).length ? `<p class="small">Orders on this bill: ${b.orders.map((o) => `${esc(o.no)} (${o.lines} med${o.extra ? ', extra for minimum' : ''}${o.eta ? `, ${o.eta === 'same' ? 'same day' : 'next day'}` : ''})`).join(', ')}</p>` : ''}
    ${b._chk?.length ? `<p>${b._chk.map(([c, t]) => `<span class="chip ${c}">${esc(t)}</span>`).join(' ')}</p>` : ''}
    <div id="bph" class="muted small">${b.photo ? 'Loading bill photo…' : 'No photo'}</div>
    <div class="modal-actions"><button class="btn" data-x="no">Close</button></div></div>`;
  document.body.appendChild(w);
  w.onclick = (e) => { if (e.target === w || e.target.closest('[data-x]')) w.remove(); };
  if (b.photo) { const u = await fileUrl(b.photo); const ph = w.querySelector('#bph'); if (ph) ph.innerHTML = u ? `<img src="${u}" alt="Bill photo" style="max-width:100%;max-height:60vh;border-radius:8px">` : 'Photo not found (kept 30 days)'; }
}
