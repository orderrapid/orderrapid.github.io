// Tracker (Admin / Manager / Purchase): one row per medicine, its full journey from order to customer call.
import { esc, $, $$, toast, fmtNum, downloadExcel } from '../js/ui.js';
import { ops, areaName, call, opt, hm, dur, minsSince, waitInfo, lateBy, target, CALL_RESULT, farText } from './lib.js';

const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const F = { from: '', to: '', area: '', dist: '', boy: '', by: '', status: new Set(), late: false, q: '', sort: '', dir: 1, tile: '' };
const PAGE = 300;
let showN = PAGE;
let rows = [], loadedKey = '';

export const STATUSES = ['To order', 'Short — tell customer', 'Short — no reply', 'Ordered — waiting delivery boy', 'At distributor', 'Cross-check pending',
  'Carrying to warehouse', 'Warehouse — not received', 'Bill entry pending', 'Put away pending', 'Waiting other medicines', 'Call customer',
  'Call customer — no answer', 'Done (customer confirmed)', 'Cancelled', 'Closed'];

export function trackStatus(r) {
  if (r.status === 'done') return r.call_result ? 'Done (customer confirmed)' : 'Closed';
  if (r.status === 'cancelled') return 'Cancelled';
  if (r.status === 'short') return r.informed_at && r.customer_reply === 'no_reply' ? 'Short — no reply' : 'Short — tell customer';
  if (r.status !== 'open') return 'Closed';
  if (r.stage <= 4) return 'To order';
  if (r.stage === 5) return r.reached_at ? 'At distributor' : 'Ordered — waiting delivery boy';
  if (r.stage === 6) {
    const w = waitInfo(r).label;
    if (w === 'Carrying to warehouse' && !r.crosscheck_at) return 'Cross-check pending';
    return w;
  }
  if (r.stage === 7) return 'Waiting other medicines';
  if (r.stage === 8) return (r.calls || []).some((c) => c.result === 'no_answer') ? 'Call customer — no answer' : 'Call customer';
  return 'Closed';
}
const lastCall = (r) => (r.calls || []).filter((c) => !r.called_at || Date.parse(c.at) <= Date.parse(r.called_at) + 1000).slice(-1)[0] || (r.calls || []).slice(-1)[0];
const delivBy = (r) => (r.delivery === 'direct' ? 'Distributor direct' : r.delivery === 'porter' ? `Porter: ${r.porter || ''}` : r.pilot_name || '');
// which column the line is waiting on right now
const WAIT_COL = { order: 'placed', reach: 'reach', wait: 'pick', pickup: 'pick', carry: 'wh', receive: 'wh', arrival: 'wh', bill: 'bill', putaway: 'put', call: 'call' };

// [key, header, value for sort/excel, html cell]
const COLS = [
  ['order', 'Order ID', (r) => r.order_no, (r) => `<b>${esc(r.order_no)}</b><div class="muted small">${esc(areaName(r.warehouse_id))}</div>`],
  ['cust', 'Customer', (r) => r.customer || '', (r) => esc(r.customer || '')],
  ['sched', 'Schedule', (r) => r.scheduled_at || '', (r) => (r.scheduled_at ? hm(r.scheduled_at) : '<span class="muted">—</span>')],
  ['med', 'Medicine', (r) => r.item_name, (r) => `${esc(r.item_name)}${r.split_from ? ' <span class="chip small">rest</span>' : ''}`],
  ['pack', 'Pack', (r) => r.pack || '', (r) => esc(r.pack || '')],
  ['qty', 'Qty', (r) => Number(r.qty) || 0, (r) => `${fmtNum(r.qty)}${r.pickup_short ? `<div class="chip warn small">got ${fmtNum(r.picked_qty)}</div>` : ''}`],
  ['placed', 'Order Placed Time', (r) => r.placed_at || '', (r) => hm(r.placed_at)],
  ['by', 'By', (r) => r.placed_by || '', (r) => esc(r.placed_by || '')],
  ['dist', 'Dist Name', (r) => r.dist_name || '', (r) => esc(r.dist_name || '')],
  ['deliv', 'Delivery By', delivBy, (r) => esc(delivBy(r))],
  ['pickby', 'Pick Up By', (r) => r.picked_by || '', (r) => esc(r.picked_by || '')],
  ['reach', 'Dist Reach Time', (r) => r.reached_at || '', (r) => `${hm(r.reached_at)}${farText(r.reached_dist_m) ? `<div class="bad-text small">${farText(r.reached_dist_m)}</div>` : ''}`],
  ['xc', 'Cross Check By', (r) => r.crosscheck_by || '', (r) => (r.crosscheck_by ? `${esc(r.crosscheck_by)}<div class="muted small">${hm(r.crosscheck_at)}</div>` : r.picked_at && r.status === 'open' ? `<span class="${minsSince(r.picked_at) > target('crosscheck') ? 'bad-text' : 'muted'} small">pending</span>` : '')],
  ['pick', 'Pick Up Time', (r) => r.picked_at || '', (r) => `${hm(r.picked_at)}${r.reached_at && r.picked_at ? `<div class="muted small">waited ${dur((Date.parse(r.picked_at) - Date.parse(r.reached_at)) / 60000)}</div>` : ''}`],
  ['wh', 'Warehouse Reach Time', (r) => r.wh_received_at || '', (r) => `${hm(r.wh_received_at)}${r.wh_photo_age_sec > 300 ? '<div class="bad-text small">⚠ old photo</div>' : ''}`],
  ['hto', 'Hand Over To', (r) => r.wh_received_by || '', (r) => esc(r.wh_received_by || '')],
  ['bill', 'Bill Upload Time', (r) => r.bill_entered_at || '', (r) => hm(r.bill_entered_at)],
  ['put', 'Put Away Time', (r) => r.put_away_at || '', (r) => hm(r.put_away_at)],
  ['callby', 'Customer Called By', (r) => lastCall(r)?.by || '', (r) => esc(lastCall(r)?.by || '')],
  ['call', 'Cust Call Time', (r) => lastCall(r)?.at || '', (r) => `${hm(lastCall(r)?.at)}${(r.calls || []).length > 1 ? `<div class="muted small">${r.calls.length} calls</div>` : ''}`],
  ['remark', 'Remark', (r) => lastCall(r)?.remark || '', (r) => esc(lastCall(r)?.remark || '')],
  ['conf', 'Customer Confirmed Time', (r) => (r.status === 'done' && r.called_at ? r.called_at : ''), (r) => (r.status === 'done' && r.called_at ? `${hm(r.called_at)}<div class="muted small">${esc(CALL_RESULT[r.call_result] || '')}</div>` : '')],
  ['status', 'Status', trackStatus, (r) => `<span class="chip ${r._late > 0 ? 'bad' : r._st.startsWith('Done') ? 'ok' : ''}">${esc(r._st)}</span>`],
];

async function load() {
  const key = `${F.from}|${F.to}`;
  if (key === loadedKey) return;
  rows = await call('ops_tracker', { p_from: F.from, p_to: F.to, p_warehouse_id: null });
  loadedKey = key;
}

export async function drawTracker(el, { fresh = true } = {}) {
  if (!F.from) F.from = F.to = istDay();
  if (fresh) loadedKey = '';
  await load();
  rows.forEach((r) => { r._st = trackStatus(r); r._late = ['open', 'short'].includes(r.status) ? lateBy(r) : 0; r._wait = waitInfo(r); });
  const uniq = (f) => [...new Set(rows.map(f).filter(Boolean))].sort();
  const q = F.q.toLowerCase();
  const base = rows.filter((r) => (!F.area || String(r.warehouse_id) === F.area) && (!F.dist || r.dist_name === F.dist)
    && (!F.boy || r.pilot_name === F.boy || r.picked_by === F.boy) && (!F.by || r.placed_by === F.by)
    && (!q || `${r.order_no} ${r.customer} ${r.phone} ${r.item_name} ${r.arr_no || ''}`.toLowerCase().includes(q)));
  const TILES = [
    ['all', 'Medicines', () => true],
    ['done', 'Done', (r) => r._st.startsWith('Done')],
    ['late', 'Late now', (r) => r._late > 0],
    ['xc', 'Cross-check pending', (r) => r._st === 'Cross-check pending' || (r.picked_at && !r.crosscheck_at && r.status === 'open')],
    ['short', 'Short', (r) => r.status === 'short' || (r.status === 'done' && r.check_result === 'short') || !!r.informed_at],
  ];
  const tileFn = TILES.find((t) => t[0] === F.tile)?.[2] || (() => true);
  let shown = base.filter((r) => tileFn(r) && (!F.status.size || F.status.has(r._st)) && (!F.late || r._late > 0));
  const col = COLS.find((c) => c[0] === F.sort);
  if (col) shown = shown.slice().sort((a, b) => { const x = col[2](a), y = col[2](b); if ((x === '') !== (y === '')) return x === '' ? 1 : -1; return (x > y ? 1 : x < y ? -1 : 0) * F.dir; });
  else shown = shown.slice().sort((a, b) => (b._late - a._late) || (Date.parse(a.first_seen) - Date.parse(b.first_seen)));
  const MAX = showN;

  el.innerHTML = `<div class="ohdr"><h2>Tracker</h2><button class="btn ghost small" id="rf">Refresh</button><button class="btn small" id="xl">⬇ Download Excel</button></div>
    <div class="tiles">${TILES.map(([k, l, f]) => `<button class="tile ${F.tile === k || (!F.tile && k === 'all') ? 'on' : ''} ${k === 'late' ? 'bad' : ''}" data-tile="${k}"><b>${fmtNum(base.filter(f).length)}</b><span>${l}</span></button>`).join('')}</div>
    <div class="tfilters">
      <label class="field"><span>From</span><input type="date" id="tf" value="${F.from}"></label>
      <label class="field"><span>To</span><input type="date" id="tt" value="${F.to}"></label>
      <label class="field"><span>Area</span><select id="ta"><option value="">All</option>${ops.warehouses.map((w) => opt(w.id, w.name, F.area)).join('')}</select></label>
      <label class="field"><span>Distributor</span><select id="td"><option value="">All</option>${uniq((r) => r.dist_name).map((x) => opt(x, x, F.dist)).join('')}</select></label>
      <label class="field"><span>Delivery boy</span><select id="tb"><option value="">All</option>${uniq((r) => r.pilot_name).map((x) => opt(x, x, F.boy)).join('')}</select></label>
      <label class="field"><span>Placed by</span><select id="tp"><option value="">All</option>${uniq((r) => r.placed_by).map((x) => opt(x, x, F.by)).join('')}</select></label>
      <div class="field"><span>Status</span><details class="msel"><summary>${F.status.size ? `${F.status.size} chosen` : 'All'}</summary>
        <div class="mlist">${STATUSES.map((s) => `<label><input type="checkbox" value="${esc(s)}" ${F.status.has(s) ? 'checked' : ''}> ${esc(s)} <span class="muted">${base.filter((r) => r._st === s).length}</span></label>`).join('')}
        <div class="row"><button class="btn ghost small" id="sclr">Clear</button><button class="btn primary small" id="sdone">Done</button></div></div></details></div>
      <label class="check"><input type="checkbox" id="tl" ${F.late ? 'checked' : ''}> Late only</label>
      <label class="field grow"><span>Search</span><input id="tq" placeholder="Order #, customer, phone, medicine, AR no" value="${esc(F.q)}"></label>
    </div>
    <p class="muted small" id="tcount">${fmtNum(shown.length)} medicine(s)${shown.length > MAX ? ` — showing ${MAX}; Excel has all` : ''} · tap a row for its full journey</p>
    <div class="scroll tscroll"><table class="tbl compact ttab"><thead><tr>${COLS.map(([k, h]) => `<th data-s="${k}" class="${F.sort === k ? 'sorted' : ''}">${h}${F.sort === k ? (F.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
      <tbody>${shown.slice(0, MAX).map((r, i) => {
        const wc = ['open', 'short'].includes(r.status) ? WAIT_COL[r._wait.key] : null;
        return `<tr data-i="${rows.indexOf(r)}" class="${r._late > 0 ? 'late' : ''}">${COLS.map(([k, , , h]) => {
          let cell = h(r);
          if (k === wc && r._wait.from && Date.parse(r._wait.from) <= Date.now()) cell = `<span class="${r._late > 0 ? 'wait bad' : 'wait'}">⏳ ${r._late > 0 ? `late ${dur(r._late)}` : dur(minsSince(r._wait.from))}</span>`;
          return `<td class="c-${k}">${cell}</td>`;
        }).join('')}</tr>`;
      }).join('') || `<tr><td colspan="${COLS.length}" class="empty">Nothing for these filters.</td></tr>`}</tbody></table></div>
    ${shown.length > MAX ? `<button class="btn wide" id="more">Show more (${fmtNum(shown.length - MAX)} left)</button>` : ''}`;

  const redraw = (more = false) => { if (!more) showN = PAGE; return drawTracker(el, { fresh: false }); };
  if ($('#more', el)) $('#more', el).onclick = () => { showN += PAGE * 2; redraw(true); };
  $('#rf', el).onclick = () => { showN = PAGE; drawTracker(el); };
  $('#tf', el).onchange = (e) => { F.from = e.target.value || istDay(); if (F.to < F.from) F.to = F.from; showN = PAGE; drawTracker(el); };
  $('#tt', el).onchange = (e) => { F.to = e.target.value || F.from; if (F.to < F.from) F.from = F.to; showN = PAGE; drawTracker(el); };
  [['#ta', 'area'], ['#td', 'dist'], ['#tb', 'boy'], ['#tp', 'by']].forEach(([id, k]) => ($(id, el).onchange = (e) => { F[k] = e.target.value; redraw(); }));
  $('#tl', el).onchange = (e) => { F.late = e.target.checked; redraw(); };
  $$('.msel input', el).forEach((c) => (c.onchange = () => { c.checked ? F.status.add(c.value) : F.status.delete(c.value); redraw().then(() => { const d = $('.msel', el); if (d) d.open = true; }); }));
  $('#sclr', el).onclick = (e) => { e.preventDefault(); F.status.clear(); redraw(); };
  $('#sdone', el).onclick = (e) => { e.preventDefault(); $('.msel', el).open = false; };
  // close the Status list on a click outside it or Esc
  document.removeEventListener('click', closeMsel, true); document.removeEventListener('keydown', closeMsel, true);
  document.addEventListener('click', closeMsel, true); document.addEventListener('keydown', closeMsel, true);
  const tq = $('#tq', el);
  tq.oninput = () => { clearTimeout(tq._t); tq._t = setTimeout(() => { F.q = tq.value; redraw().then(() => { const n = $('#tq', el); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }); }, 300); };
  $$('[data-tile]', el).forEach((b) => (b.onclick = () => { F.tile = b.dataset.tile === 'all' ? '' : b.dataset.tile; redraw(); }));
  $$('th[data-s]', el).forEach((th) => (th.onclick = () => { if (F.sort === th.dataset.s) F.dir = -F.dir; else { F.sort = th.dataset.s; F.dir = 1; } redraw(); }));
  $$('tbody tr[data-i]', el).forEach((tr) => (tr.onclick = () => journey(rows[Number(tr.dataset.i)])));
  $('#xl', el).onclick = () => {
    if (!shown.length) return toast('Nothing to download', 'error');
    const t = (v) => (v && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }) : v);
    const data = [['Area', ...COLS.map((c) => c[1]), 'Arrangement no', 'Phone', 'Waiting for', 'Late (min)', 'All calls']];
    shown.forEach((r) => data.push([areaName(r.warehouse_id), ...COLS.map((c) => t(c[2](r))), r.arr_no || '', r.phone || '',
      ['open', 'short'].includes(r.status) ? r._wait.label : '', Math.round(r._late) || '',
      (r.calls || []).map((c) => `${t(c.at)} ${CALL_RESULT[c.result] || c.result} ${c.by || ''}${c.remark ? ` — ${c.remark}` : ''}`).join(' | ')]));
    downloadExcel(`tracker-${F.from}${F.to !== F.from ? `-to-${F.to}` : ''}.xlsx`, { Tracker: data });
  };
}

function closeMsel(e) {
  const d = document.querySelector('.msel[open]');
  if (!d) return;
  if (e.type === 'keydown' ? e.key === 'Escape' : !d.contains(e.target)) d.open = false;
}

// full journey of one medicine
function journey(r) {
  const ev = [];
  const add = (at, what, who, extra = '') => at && ev.push({ at, what, who, extra });
  add(r.first_seen, 'Came in from Rio', '', r.scheduled_at ? `promised ${hm(r.scheduled_at)}` : '');
  if (r.informed_at) add(r.informed_at, 'Short — customer told', '', r.customer_reply ? `reply: ${r.customer_reply.replace('_', ' ')}` : '');
  add(r.placed_at, `Ordered to ${r.dist_name || ''}`, r.placed_by, `${r.arr_no || ''}${r.invoice_no ? ` · Inv ${r.invoice_no}` : ''} · ${delivBy(r)}`);
  if (r.pick_from && Date.parse(r.pick_from) > Date.parse(r.placed_at || 0)) add(r.pick_from, 'Morning pickup starts', '');
  (r.pk_log || []).filter((g) => !['picked', 'reached distributor', 'handed to warehouse', 'received at warehouse'].includes(g.action))
    .forEach((g) => add(g.at, `Pickup ${g.action}`, g.by, `${g.from ? `from ${g.from} ` : ''}${g.to ? `to ${g.to}` : ''}${g.note ? ` (${g.note})` : ''}`));
  add(r.reached_at, 'Reached distributor', r.reached_by, farText(r.reached_dist_m));
  add(r.picked_at, 'Picked up', r.picked_by, `${r.reached_at ? `waited ${dur((Date.parse(r.picked_at) - Date.parse(r.reached_at)) / 60000)}` : ''}${r.pickup_short ? ` · got ${fmtNum(r.picked_qty)} of ${fmtNum(Number(r.qty) + Number(r.pickup_short))}` : ''}${farText(r.picked_dist_m) ? ` · ${farText(r.picked_dist_m)}` : ''}`);
  add(r.crosscheck_at, 'Cross-checked', r.crosscheck_by);
  add(r.wh_handover_at, 'Handed to warehouse', r.wh_handover_by, farText(r.wh_handover_dist_m));
  add(r.wh_received_at, 'Bill received at warehouse (photo)', r.wh_received_by, r.wh_photo_age_sec > 300 ? `⚠ photo was ${dur(r.wh_photo_age_sec / 60)} old` : '');
  add(r.bill_entered_at, 'Bill entered in Rio', r.bill_entered_by, r.arrival_result === 'wrong' ? 'marked wrong — sent back' : '');
  add(r.put_away_at, 'Put away', r.put_away_by);
  add(r.ready_at, 'Order ready — call customer', '');
  (r.calls || []).forEach((c) => add(c.at, `Call: ${CALL_RESULT[c.result] || c.result}`, c.by, c.remark ? `“${c.remark}”` : ''));
  if (r.closed_at && !r.called_at) add(r.closed_at, `Closed: ${r.close_reason || ''}`, '');
  ev.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const w = document.createElement('div');
  w.className = 'modal-wrap';
  w.innerHTML = `<div class="modal wide"><h3>${esc(r.item_name)} ×${fmtNum(r.qty)}</h3>
    <p class="muted small">#${esc(r.order_no)} · ${esc(r.customer || '')} · ${esc(r.phone || '')} · ${esc(areaName(r.warehouse_id))} · <b>${esc(trackStatus(r))}</b></p>
    <div class="journey">${ev.map((e, i) => `<div class="jstep"><span class="jt">${hm(e.at)}</span><span class="jd"><b>${esc(e.what)}</b>${e.who ? ` — ${esc(e.who)}` : ''}${e.extra ? `<div class="muted small">${esc(e.extra)}</div>` : ''}</span>
      <span class="jg muted small">${i ? `+${dur((Date.parse(e.at) - Date.parse(ev[i - 1].at)) / 60000)}` : ''}</span></div>`).join('')}</div>
    ${['open', 'short'].includes(r.status) ? `<p class="small">Now waiting: <b>${esc(waitInfo(r).label)}</b>${r._late > 0 ? ` — <span class="bad-text">late ${dur(r._late)}</span>` : ''}</p>` : ''}
    <div class="modal-actions"><button class="btn" data-x="no">Close</button></div></div>`;
  document.body.appendChild(w);
  w.onclick = (e) => { if (e.target === w || e.target.closest('[data-x]')) w.remove(); };
}
