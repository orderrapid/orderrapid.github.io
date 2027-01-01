// Stock bills (Admin / Manager / Purchase): regular orders from order to put away, checked against the Rio purchase file (GRN).
import { esc, $, $$, toast, fmtNum, downloadExcel } from '../js/ui.js';
import { ops, areaName, call, opt, hm, dur, minsSince, target, fileUrl, farText, isBoss } from './lib.js';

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
  if (b.draft_at && !b.approved_at) out.push([minsSince(b.draft_at) > 60 ? 'bad' : 'warn', `On draft ${dur(minsSince(b.draft_at))} — ${b.draft_reason || ''}`]);
  if (b.loc_m > 500) out.push(['bad', farText(b.loc_m)]);
  if (b.grn_at && b.upload_start && b.upload_end && (Date.parse(b.grn_at) < Date.parse(b.upload_start) - 120000 || Date.parse(b.grn_at) > Date.parse(b.upload_end) + 120000)) out.push(['bad', 'GRN outside upload time']);
  if (b.grn_lines && b.med_count && Number(b.grn_lines) !== Number(b.med_count)) out.push(['bad', `${b.med_count} meds typed, Rio ${b.grn_lines}`]);
  if (b.grn_amount && b.amount && Math.abs(Number(b.grn_amount) - Number(b.amount)) > Math.max(1, Number(b.amount) * 0.01)) out.push(['bad', `₹${fmtNum(Math.round(b.amount))} typed, Rio ₹${fmtNum(Math.round(b.grn_amount))}`]);
  if (b.upload_end && !b.put_away_at && minsSince(b.upload_end) > target('sputaway')) out.push(['warn', 'Put away late']);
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
  const noOrder = (b) => b.kind === 'stock' && !(b.orders || []).length;   // received, but nobody placed the order in the app
  const TILES = [
    ['all', 'Bills received', bills.length],
    ['noorder', 'Without an app order', bills.filter(noOrder).length, 'warn'],
    ['nt', 'Not tapped (in Rio only)', nt.length, 'bad'],
    ['after', 'Tapped after GRN', bills.filter((b) => b._chk.some((c) => c[1] === 'Tapped after GRN')).length, 'bad'],
    ['grn', 'GRN pending', bills.filter((b) => !b.grn_at && minsSince(b.received_at) > target('grn')).length, 'bad'],
    ['draft', 'Waiting approval (draft)', bills.filter((b) => b.draft_at && !b.approved_at).length, 'bad'],
    ['put', 'Put away pending', bills.filter((b) => !b.put_away_at).length],
    ['rio', 'Rio mismatch', bills.filter((b) => b._chk.some((c) => /typed|outside/.test(c[1]))).length, 'bad'],
  ];
  const judged = orders.filter((o) => o._ot && o._ot !== 'waiting');
  const ontimePct = judged.length ? Math.round((judged.filter((o) => o._ot === 'on time').length / judged.length) * 100) : null;
  let shown = bills;
  if (F.tile === 'noorder') shown = bills.filter(noOrder);
  if (F.tile === 'after') shown = bills.filter((b) => b._chk.some((c) => c[1] === 'Tapped after GRN'));
  if (F.tile === 'grn') shown = bills.filter((b) => !b.grn_at && minsSince(b.received_at) > target('grn'));
  if (F.tile === 'draft') shown = bills.filter((b) => b.draft_at && !b.approved_at);
  if (F.tile === 'put') shown = bills.filter((b) => !b.put_away_at);
  if (F.tile === 'rio') shown = bills.filter((b) => b._chk.some((c) => /typed|outside/.test(c[1])));

  const waiting = r.bills.filter((b) => b.draft_at && !b.approved_at).sort((a, b) => Date.parse(a.draft_at) - Date.parse(b.draft_at));
  const appr = new Map();
  r.bills.filter((b) => b.approved_at).forEach((b) => { const k = b.approval_from === 'ho' ? 'Head office' : (b.approved_by || '—'); if (!appr.has(k)) appr.set(k, []); appr.get(k).push(mins(b.draft_at, b.approved_at)); });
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
    <div class="tiles">${TILES.map(([k, l, n, c]) => `<button class="tile ${(F.tile || 'all') === k ? 'on' : ''} ${c === 'bad' && n ? 'bad' : c === 'warn' && n ? 'warn' : ''}" data-tile="${k}"><b>${fmtNum(n)}</b><span>${l}${k === 'noorder' && bills.length ? ` (${Math.round((n / bills.length) * 100)}%)` : ''}</span></button>`).join('')}
      <div class="tile"><b>${ontimePct == null ? '—' : ontimePct + '%'}</b><span>Delivered on time (${judged.length} judged)</span></div></div>
    ${waiting.length ? `<div class="ocard xcheck"><div class="ohead"><b>📝 Bills on draft — waiting for approval (${waiting.length})</b><span class="muted small">approve in Rio, then tap Approved here</span></div>
      ${waiting.map((b) => `<div class="oline"><div class="oname"><b>${esc(b.dist || '')} ${esc(b.bill_no)}</b> <span class="muted small">${esc(areaName(b.warehouse_id))} · ${esc(b.draft_by || '')} · ${hm(b.draft_at)}</span>
          <div class="small"><b>${esc(b.draft_reason || '')}</b>: ${esc(b.draft_note || '')}</div></div>
        <div class="oact"><span class="chip">${b.approval_from === 'ho' ? 'Head office' : 'Manager'}</span><span class="chip ${minsSince(b.draft_at) > 60 ? 'bad' : ''}">waiting ${dur(minsSince(b.draft_at))}</span>
          ${isBoss() && b.approval_from !== 'ho' ? `<button class="btn small primary" data-apv="${b.id}">✔ Approved</button>` : ''}
          <button class="btn small" data-hoa="${b.id}">Head office approved</button></div></div>`).join('')}</div>` : ''}
    <div class="tfilters">
      <label class="field"><span>From</span><input type="date" id="tf" value="${F.from}"></label>
      <label class="field"><span>To</span><input type="date" id="tt" value="${F.to}"></label>
      <label class="field"><span>Area</span><select id="ta"><option value="">All</option>${ops.warehouses.map((w) => opt(w.id, w.name, F.area)).join('')}</select></label>
      <label class="field grow"><span>Search</span><input id="tq" placeholder="Distributor, bill no, PO no, AR no" value="${esc(F.q)}"></label>
    </div>
    ${F.tile === 'nt' ? '' : `<div class="scroll"><table class="tbl compact ttab"><thead><tr><th>Area</th><th>Distributor</th><th>Bill no</th><th>Type</th><th>Ordered</th><th>Promised</th>
      <th>Received (tap)</th><th>Meds · ₹ · by</th><th>Bill upload</th><th>GRN in Rio</th><th>Put away</th><th>Check</th></tr></thead><tbody>
      ${shown.map((b) => `<tr data-b="${b.id}"><td>${esc(areaName(b.warehouse_id))}</td><td>${esc(b.dist || '')}</td><td><b>${esc(b.bill_no)}</b></td>
        <td>${b.kind === 'arr' ? `<span class="chip small">${esc(b.arr_no || 'Arrangement')}</span>` : noOrder(b) ? 'Stock <span class="chip warn small">No app order</span>' : 'Stock'}${(b.orders || []).some((o) => o.extra) ? ' <span class="chip warn small">+extra</span>' : ''}</td>
        <td>${dt(b.ordered_at)}</td><td>${b.due ? `<span class="${Date.parse(b.received_at) > Date.parse(b.due) ? 'bad-text' : ''}">${dt(b.due)}</span>` : '—'}</td>
        <td>${dt(b.received_at)} <span class="muted small">${esc(b.received_by || '')}</span></td>
        <td class="small">${b.med_count ?? '—'} · ${b.amount ? `₹${fmtNum(Math.round(b.amount))}` : '—'}<div class="muted">${esc(b.delivery_by || b.brought_by || '')}</div></td>
        <td class="small">${b.upload_start ? `${dt(b.upload_start)}–${b.upload_end ? hm(b.upload_end) : '<span class="warn-text">running</span>'} <span class="muted">${esc(b.upload_by || '')}</span>${b.upload_min != null ? `<div class="muted">work ${D(b.upload_min)}${b.draft_at ? ` · draft wait ${D(mins(b.draft_at, b.approved_at || new Date().toISOString()))}` : ''}</div>` : ''}` : '<span class="warn-text">not started</span>'}</td>
        <td>${b.grn_at ? dt(b.grn_at) : '<span class="muted">—</span>'}</td>
        <td class="small">${b.put_away_at ? `${b.putaway_start ? `${dt(b.putaway_start)}–` : ''}${hm(b.put_away_at)} <span class="muted">${esc(b.put_away_by || '')}</span>` : b.putaway_start ? '<span class="warn-text">running</span>' : '<span class="warn-text">pending</span>'}</td>
        <td>${b._chk.length ? b._chk.map(([c, t]) => `<span class="chip ${c} small">${esc(t)}</span>`).join(' ') : '<span class="chip ok small">OK</span>'}</td></tr>`).join('') || '<tr><td colspan="12" class="empty">No bills received for these dates.</td></tr>'}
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
    ${appr.size ? `<h3 class="sub">Draft approvals</h3><table class="tbl compact"><tr><th>Approved by</th><th class="num">Bills</th><th class="num">Avg wait (draft → approved)</th><th class="num">Longest</th></tr>
      ${[...appr.entries()].map(([n, ms]) => `<tr><td>${esc(n)}</td><td class="num">${ms.length}</td><td class="num">${D(avg(ms))}</td><td class="num">${D(Math.max(...ms))}</td></tr>`).join('')}</table>` : ''}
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
  $$('[data-apv]', el).forEach((x) => (x.onclick = async () => { try { await call('stock_approve', { p_bill: Number(x.dataset.apv) }); toast('Approved — the warehouse can finish the upload'); drawStockBills(el); } catch (e) { toast(e.message, 'error'); } }));
  $$('[data-hoa]', el).forEach((x) => (x.onclick = () => {
    const w = document.createElement('div'); w.className = 'modal-wrap';
    w.innerHTML = `<div class="modal"><h3>Approved by head office</h3><label class="field"><span>Who at head office approved?</span><input id="hon" autocomplete="off"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div></div>`;
    document.body.appendChild(w); setTimeout(() => w.querySelector('#hon')?.focus(), 50);
    w.onclick = async (e) => {
      const k = e.target.closest('[data-x]')?.dataset.x;
      if (e.target === w || k === 'no') return w.remove();
      if (k !== 'yes') return;
      const n = w.querySelector('#hon').value.trim(); if (!n) return toast('Write who approved', 'error');
      try { await call('stock_approve', { p_bill: Number(x.dataset.hoa), p_source: 'ho', p_ho_name: n }); w.remove(); toast('Recorded — head office approved'); drawStockBills(el); } catch (err) { toast(err.message, 'error'); }
    };
  }));
  $$('tr[data-b]', el).forEach((tr) => (tr.onclick = () => billDetail(r.bills.find((b) => String(b.id) === tr.dataset.b))));
  $('#xl', el).onclick = () => {
    const t = (v) => (v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
    downloadExcel(`stock-bills-${F.from}${F.to !== F.from ? `-to-${F.to}` : ''}.xlsx`, {
      Bills: [['Area', 'Distributor', 'Bill no', 'Type', 'PO / AR', 'Ordered', 'Promised', 'Received', 'Received by', 'Medicines', 'Amount', 'Delivery by', 'Upload start', 'Upload end', 'Upload by', 'Upload (min)',
          'Upload work (min)', 'Draft reason', 'Draft items', 'Draft at', 'Approval from', 'Approved by', 'Recorded by', 'Approved at', 'GRN in Rio', 'Rio medicines', 'Rio amount', 'Put away start', 'Put away end', 'Put away by', 'Put away (min)', 'Cartons', 'Check'],
        ...bills.map((b) => [areaName(b.warehouse_id), b.dist || '', b.bill_no, b.kind === 'arr' ? 'Arrangement' : noOrder(b) ? 'Stock — no app order' : 'Stock', [b.arr_no, ...(b.orders || []).map((o) => o.no)].filter(Boolean).join(', '),
          t(b.ordered_at), t(b.due), t(b.received_at), b.received_by || '', b.med_count ?? '', b.amount ?? '', b.delivery_by || b.brought_by || '',
          t(b.upload_start), t(b.upload_end), b.upload_by || '', b.upload_end ? Math.round(mins(b.upload_start, b.upload_end)) : '',
          b.upload_min ?? '', b.draft_reason || '', b.draft_note || '', t(b.draft_at), b.approval_from === 'ho' ? 'Head office' : b.approval_from === 'manager' ? 'Manager' : '', b.approved_by || '', b.approval_recorded_by || '', t(b.approved_at),
          t(b.grn_at), b.grn_lines ?? '', b.grn_amount == null ? '' : Math.round(b.grn_amount), t(b.putaway_start), t(b.put_away_at), b.put_away_by || '',
          b.putaway_start && b.put_away_at ? Math.round(mins(b.putaway_start, b.put_away_at)) : '', b.cartons || '', b._chk.map((c) => c[1]).join(', ') || 'OK'])],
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
  const ev = [['Ordered', b.ordered_at], ['Promised by', b.due], ['Received (photo)', b.received_at, b.received_by], ['Bill upload started', b.upload_start, b.upload_by], ['Put on draft', b.draft_at, b.draft_by ? `${b.draft_by} — ${b.draft_reason || ''}: ${b.draft_note || ''}` : ''], ['Approved', b.approved_at, `${b.approved_by || ''}${b.approval_from === 'ho' && b.approval_recorded_by ? ` (recorded by ${b.approval_recorded_by})` : ''}`],
    ['Bill upload ended', b.upload_end, b.upload_by],
    ['GRN in Rio', b.grn_at], ['Put away started', b.putaway_start, b.put_away_by], ['Put away ended', b.put_away_at, b.put_away_by]]
    .filter((e) => e[1]).sort((x, y) => Date.parse(x[1]) - Date.parse(y[1]));
  w.innerHTML = `<div class="modal wide"><h3>${esc(b.dist || '')} · Bill ${esc(b.bill_no)}</h3>
    <p class="muted small">${esc(areaName(b.warehouse_id))}${b.arr_no ? ` · ${esc(b.arr_no)}` : ''}${b.brought_by ? ` · brought by ${esc(b.brought_by)}` : ''}${b.cartons ? ` · ${b.cartons} carton(s)` : ''} · typed: ${b.med_count ?? '?'} medicine(s), ₹${fmtNum(Math.round(b.amount || 0))}${b.delivery_by ? `, ${esc(b.delivery_by)}` : ''}${b.grn_lines ? ` · Rio: ${b.grn_lines} line(s), ₹${fmtNum(Math.round(b.grn_amount || 0))}` : ''}</p>
    <div class="journey">${ev.map((e, i) => `<div class="jstep"><span class="jt">${dt(e[1])}</span><span class="jd"><b>${esc(e[0])}</b>${e[2] ? ` — ${esc(e[2])}` : ''}</span><span class="jg muted small">${i ? `+${dur(mins(ev[i - 1][1], e[1]))}` : ''}</span></div>`).join('')}</div>
    ${(b.orders || []).length ? `<p class="small">Orders on this bill: ${b.orders.map((o) => `${esc(o.no)} (${o.lines} med${o.extra ? ', extra for minimum' : ''}${o.eta ? `, ${o.eta === 'same' ? 'same day' : 'next day'}` : ''})`).join(', ')}</p>` : ''}
    ${b._chk?.length ? `<p>${b._chk.map(([c, t]) => `<span class="chip ${c}">${esc(t)}</span>`).join(' ')}</p>` : ''}
    <div id="bph" class="muted small">${b.photo ? 'Loading bill photo…' : 'No photo'}</div>
    <div class="modal-actions"><button class="btn" data-x="no">Close</button></div></div>`;
  document.body.appendChild(w);
  w.onclick = (e) => { if (e.target === w || e.target.closest('[data-x]')) w.remove(); };
  if (b.photo) { const u = await fileUrl(b.photo); const ph = w.querySelector('#bph'); if (ph) ph.innerHTML = u ? `<img src="${u}" alt="Bill photo" style="max-width:100%;max-height:60vh;border-radius:8px">` : 'Photo not found (kept 30 days)'; }
}
