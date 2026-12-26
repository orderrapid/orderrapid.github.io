// Orders → Sheet summary: what happened to every line of Admin's order sheet(s) of a day —
// ordered or not, to which distributor, by whom, how, arrived / bounced. Everyone can see it.
import { sb, check, state, warehouseName } from '../db.js';
import { esc, $, $$, fmtDate, fmtDateTime, fmtNum, toast, downloadExcel } from '../ui.js';
import { historyLink } from './history.js';

const METHOD = { call: 'Call', pharmarack: 'Pharmarack', excel: 'Excel sheet shared', software: 'Distributor software', other: 'Other' };
const TAGS = { urgent: 'Urgent', regular: 'Regular', rare: 'Rare', dup: 'Check Duplicate' };
// status of a line, in the order shown in the Status filter
const ST = [
  ['ordered', 'Ordered (all)'], ['pending', 'Not ordered yet'], ['removed', 'Removed / replaced'],
  ['otherdist', 'Sent to another distributor'], ['qtychg', 'Qty changed'],
  ['waiting', 'Ordered, not arrived yet'], ['arrived', 'Arrived'], ['part', 'Part arrived'], ['bounced', 'Bounced'], ['cancelled', 'Order cancelled'],
];
const SHOW = 400;

const F = { day: '', wh: '', upload: '', st: '', ad: '', od: '', by: '', m: '', tag: '', q: '' };   // filters (kept while the page is open)
let data = null, dists = new Map();

const num = (v) => (v === null || v === undefined ? null : Number(v));
const istDay = (ts) => new Date(new Date(ts).getTime() + 330 * 60000).toISOString().slice(0, 10);
// time only when it is on the sheets' day, else date and time
const hm = (ts) => (!ts ? '' : istDay(ts) === F.day ? new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : fmtDateTime(ts));

// work out each line's state once
function shape(l) {
  const qty = num(l.qty), oq = num(l.o_qty), arr = num(l.arrived) || 0;
  const done = !!l.done_at, removed = !done && !!l.removed_at;
  const r = { ...l, qty, oq, arr, done, removed, pending: !done && !removed };
  r.otherdist = done && l.dist != null && l.o_dist != null && String(l.dist) !== String(l.o_dist);
  r.qtychg = done && oq != null && qty != null && oq !== qty;
  r.cancelled = done && l.cancelled;
  r.arrived = done && !r.cancelled && oq != null && arr >= oq && arr > 0;
  r.part = done && !r.cancelled && arr > 0 && oq != null && arr < oq;
  r.bounce = done && !r.cancelled && !!l.bounced;
  r.waiting = done && !r.cancelled && !r.arrived && !l.recv_at;
  r.status = removed ? (l.replaced ? 'Replaced by a newer sheet' : 'Removed by Admin')
    : !done ? 'Not ordered yet'
    : r.cancelled ? 'Order cancelled'
    : r.arrived ? `Arrived ${fmtNum(arr)}`
    : r.bounce ? `Bounced — ${fmtNum(arr)} of ${fmtNum(oq)} came`
    : r.part ? `Part arrived ${fmtNum(arr)} of ${fmtNum(oq)}`
    : 'Ordered, waiting';
  r.cls = removed ? '' : !done ? 'warn' : r.cancelled ? 'failed' : r.arrived ? 'done' : (r.bounce ? 'failed' : (r.part ? 'warn' : 'running'));
  return r;
}
const is = (r, s) => ({ ordered: r.done, pending: r.pending, removed: r.removed, otherdist: r.otherdist, qtychg: r.qtychg,
  waiting: r.waiting, arrived: r.arrived, part: r.part, bounced: r.bounce, cancelled: r.cancelled }[s]);

export async function drawSheetSummary(view) {
  view.innerHTML = '<div class="loading">Loading…</div>';
  try {
    const [d, ds] = await Promise.all([
      sb.rpc('admin_sheet_summary', { p_day: F.day || null }).then(check),
      sb.from('distributors').select('id, name').then(check),
    ]);
    data = d; dists = new Map(ds.map((x) => [String(x.id), x.name]));
  } catch (e) {
    view.innerHTML = `<div class="note error">${esc(e.message)}${/admin_sheet_summary/.test(e.message) ? ' — Admin needs to run SQL file 30 first.' : ''}</div>`;
    return;
  }
  if (!data.day) { view.innerHTML = '<p class="muted">No Admin order sheet has been uploaded yet. Admin uploads it on the Order Sheet tab (Upload order sheet).</p>'; return; }
  F.day = data.day;
  data.rows = data.lines.map(shape);
  paint(view);
}

function paint(view) {
  const dn = (id) => (id == null ? '' : dists.get(String(id)) || '—');
  const all = data.rows;
  const ups = data.uploads;
  // filters other than Status → the boxes count within these
  const base = all.filter((r) => (!F.wh || String(r.warehouse_id) === F.wh) && (!F.upload || String(r.upload_id) === F.upload)
    && (!F.ad || (F.ad === 'none' ? r.dist == null : String(r.dist) === F.ad))
    && (!F.od || String(r.o_dist) === F.od) && (!F.by || r.done_by === F.by) && (!F.m || r.method === F.m)
    && (!F.tag || (F.tag === 'none' ? !r.tag : r.tag === F.tag))
    && (!F.q || `${r.name} ${r.pack}`.toLowerCase().includes(F.q.toLowerCase())));
  const list = base.filter((r) => !F.st || is(r, F.st));
  const cnt = (s, rows = base) => rows.filter((r) => is(r, s)).length;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const uniq = (f) => [...new Set(all.map(f).filter((x) => x != null && x !== ''))];
  const whs = uniq((r) => r.warehouse_id), adists = uniq((r) => r.dist), odists = uniq((r) => r.o_dist), people = uniq((r) => r.done_by).sort();
  const byName = (a, b) => dn(a).localeCompare(dn(b));
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const box = (s, label, cls = '') => `<button class="stat-btn stat ${cls} ${F.st === s ? 'on' : ''}" data-st="${s}"><span class="label">${label}</span>
    <span class="value">${fmtNum(cnt(s))}${s === 'ordered' && base.length ? ` · ${pct(cnt(s), base.length)}%` : ''}</span></button>`;

  // by warehouse / person / distributor (within the filters, all statuses)
  const group = (key) => { const m = new Map(); base.forEach((r) => { const k = key(r); if (k == null || k === '') return; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }); return m; };
  const gWh = group((r) => r.warehouse_id);
  const gBy = group((r) => (r.done ? r.done_by || '(name not saved)' : null));
  const distKeys = [...new Set([...base.map((r) => r.dist), ...base.filter((r) => r.done).map((r) => r.o_dist)].filter((x) => x != null).map(String))].sort(byName);

  view.innerHTML = `
    <p class="muted small">Every line of Admin's order sheet(s) uploaded on the chosen day, and what happened to it. Arrived / bounced comes from the purchase uploads.
      Click a box, a name or a number to see those medicines.</p>
    <div class="filters" id="ssf">
      <label class="small">Sheets of <select data-f="day">${data.days.map((d) => opt(d, fmtDate(d), F.day)).join('')}</select></label>
      <label class="small">Sheet <select data-f="upload"><option value="">All sheets that day (${ups.length})</option>
        ${ups.map((u) => opt(u.id, `${u.sheet_no ? `${u.sheet_no} · ` : ''}${warehouseName(u.warehouse_id)} · ${hm(u.at)} · ${u.file || ''} (${fmtNum(u.rows)})`, F.upload)).join('')}</select></label>
      <label class="small">Warehouse <select data-f="wh"><option value="">All</option>${whs.map((w) => opt(w, warehouseName(w), F.wh)).join('')}</select></label>
      <label class="small">Status <select data-f="st"><option value="">All</option>${ST.map(([v, l]) => opt(v, l, F.st)).join('')}</select></label>
      <label class="small">Admin's distributor <select data-f="ad"><option value="">All</option>${adists.sort(byName).map((x) => opt(x, dn(x), F.ad)).join('')}
        ${all.some((r) => r.dist == null) ? opt('none', '(none given)', F.ad) : ''}</select></label>
      <label class="small">Ordered to <select data-f="od"><option value="">All</option>${odists.sort(byName).map((x) => opt(x, dn(x), F.od)).join('')}</select></label>
      <label class="small">Placed by <select data-f="by"><option value="">Everyone</option>${people.map((p) => opt(p, p, F.by)).join('')}</select></label>
      <label class="small">How placed <select data-f="m"><option value="">All</option>${Object.entries(METHOD).map(([v, l]) => opt(v, l, F.m)).join('')}</select></label>
      <label class="small">Tag <select data-f="tag"><option value="">All</option>${Object.entries(TAGS).map(([v, l]) => opt(v, l, F.tag)).join('')}${opt('none', '(no tag)', F.tag)}</select></label>
      <input data-f="q" placeholder="Search medicine" value="${esc(F.q)}" style="min-width:180px">
      ${Object.entries(F).some(([k, v]) => k !== 'day' && v) ? '<button class="btn ghost small" id="ssclr">Clear filters</button>' : ''}
      <button class="btn ghost small" id="ssdl">Download Excel</button>
    </div>
    <div class="stat-grid">
      <div class="stat"><span class="label">Lines in sheet</span><span class="value">${fmtNum(base.length)}</span></div>
      ${box('ordered', 'Ordered', 'good')}${box('pending', 'Not ordered yet', 'warn')}${box('removed', 'Removed / replaced')}
      ${box('otherdist', 'Sent to another distributor')}${box('qtychg', 'Qty changed')}
      ${box('waiting', 'Waiting to arrive')}${box('arrived', 'Arrived', 'good')}${box('part', 'Part arrived', 'warn')}${box('bounced', 'Bounced', 'bad')}
    </div>
    <div class="grid2">
      <div><h3>By warehouse</h3>
        <div class="scroll"><table class="tbl compact"><tr><th>Warehouse</th><th class="num">Lines</th><th class="num">Ordered</th><th class="num">Not yet</th><th style="width:110px">Done</th><th>Last order</th></tr>
        ${[...gWh].sort((a, b) => warehouseName(a[0]).localeCompare(warehouseName(b[0]))).map(([w, rs]) => {
          const o = cnt('ordered', rs), last = rs.filter((r) => r.done).map((r) => r.done_at).sort().pop();
          return `<tr><td><a href="#" data-set="wh" data-v="${w}">${esc(warehouseName(w))}</a></td><td class="num">${fmtNum(rs.length)}</td>
            <td class="num">${fmtNum(o)}</td><td class="num"><a href="#" data-set="wh" data-v="${w}" data-st2="pending">${fmtNum(cnt('pending', rs))}</a></td>
            <td><div class="bar" style="margin:0"><i style="width:${pct(o, rs.length)}%"></i></div><span class="small muted">${pct(o, rs.length)}%</span></td>
            <td>${last ? hm(last) : ''}</td></tr>`; }).join('') || '<tr><td colspan="6" class="muted">Nothing</td></tr>'}</table></div>
        <h3>By team member</h3>
        <div class="scroll"><table class="tbl compact"><tr><th>Placed by</th><th class="num">Medicines</th><th class="num">Orders</th><th class="num">Other distributor</th><th>From – to</th></tr>
        ${[...gBy].sort((a, b) => b[1].length - a[1].length).map(([p, rs]) => {
          const ts = rs.map((r) => r.done_at).sort();
          return `<tr><td><a href="#" data-set="by" data-v="${esc(p)}">${esc(p)}</a></td><td class="num">${fmtNum(rs.length)}</td>
            <td class="num">${fmtNum(new Set(rs.map((r) => r.order_id).filter(Boolean)).size)}</td><td class="num">${fmtNum(cnt('otherdist', rs))}</td>
            <td>${hm(ts[0])}${ts.length > 1 && hm(ts[0]) !== hm(ts[ts.length - 1]) ? ` – ${hm(ts[ts.length - 1])}` : ''}</td></tr>`; }).join('') || '<tr><td colspan="5" class="muted">Nothing ordered yet</td></tr>'}</table></div>
      </div>
      <div><h3>By distributor</h3>
        <div class="scroll"><table class="tbl compact"><tr><th>Distributor</th><th class="num" title="Lines where Admin suggested this distributor">Admin said</th>
          <th class="num" title="Ordered to this distributor">Given</th><th class="num" title="Admin said this one, ordered to another">Moved away</th>
          <th class="num" title="Admin said this one, not ordered yet">Not yet</th><th class="num">Arrived</th><th class="num">Bounced</th></tr>
        ${distKeys.map((d) => {
          const said = base.filter((r) => String(r.dist) === d), given = base.filter((r) => r.done && String(r.o_dist) === d);
          return `<tr><td>${esc(dn(d))}</td>
            <td class="num"><a href="#" data-set="ad" data-v="${d}">${fmtNum(said.length)}</a></td>
            <td class="num"><a href="#" data-set="od" data-v="${d}">${fmtNum(given.length)}</a></td>
            <td class="num">${cnt('otherdist', said) ? `<a href="#" data-set="ad" data-v="${d}" data-st2="otherdist">${fmtNum(cnt('otherdist', said))}</a>` : '0'}</td>
            <td class="num">${cnt('pending', said) ? `<a href="#" data-set="ad" data-v="${d}" data-st2="pending">${fmtNum(cnt('pending', said))}</a>` : '0'}</td>
            <td class="num">${fmtNum(cnt('arrived', given))}</td><td class="num">${fmtNum(cnt('bounced', given))}</td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">Nothing</td></tr>'}</table></div>
      </div>
    </div>
    <h3>Medicines <span class="muted small">(${fmtNum(list.length)}${list.length > SHOW ? `, first ${SHOW} shown — the Excel has all` : ''})</span></h3>
    <div class="scroll"><table class="tbl compact"><tr><th>Medicine</th><th>Pack</th><th>Warehouse</th><th class="num">Admin qty</th><th>Admin's distributor</th><th>Tag</th>
      <th>Status</th><th class="num">Ordered</th><th>Ordered to</th><th>By</th><th>When</th><th>PO No.</th><th>How placed</th></tr>
      ${list.slice(0, SHOW).map((r) => `<tr>
        <td>${historyLink(r.item_id, r.name, r.warehouse_id).replace('<a ', '<a target="_blank" ')}${r.note ? `<div class="small muted">${esc(r.note)}</div>` : ''}</td>
        <td>${esc(r.pack)}</td><td>${esc(warehouseName(r.warehouse_id))}</td><td class="num">${fmtNum(r.qty)}</td><td>${esc(dn(r.dist))}</td>
        <td>${r.tag ? `<span class="pill tag-${r.tag}">${TAGS[r.tag] || esc(r.tag)}</span>` : ''}</td>
        <td><span class="pill ${r.cls}">${esc(r.status)}</span>${r.otherdist ? ' <span class="pill warn">other distributor</span>' : ''}${r.qtychg ? ` <span class="pill warn">qty ${fmtNum(r.qty)} → ${fmtNum(r.oq)}</span>` : ''}
          ${r.bounce && r.other_dist ? `<div class="small muted">bought from ${esc(dn(r.other_dist))}</div>` : ''}</td>
        <td class="num">${r.done ? fmtNum(r.oq) : ''}</td><td>${r.done ? esc(dn(r.o_dist)) : ''}</td><td>${esc(r.done_by || '')}</td>
        <td>${r.done ? hm(r.done_at) : r.removed ? `<span class="small muted">removed ${hm(r.removed_at)}</span>` : ''}</td>
        <td>${esc(r.order_no || '')}</td><td>${r.method ? esc(METHOD[r.method] || r.method) : ''}</td></tr>`).join('')
        || '<tr><td colspan="13" class="muted">No medicines match these filters.</td></tr>'}</table></div>`;

  // filters
  $$('#ssf select', view).forEach((s) => (s.onchange = () => {
    const k = s.dataset.f; F[k] = s.value;
    if (k === 'day') { Object.keys(F).forEach((x) => x !== 'day' && x !== 'q' && (F[x] = '')); drawSheetSummary(view); return; }
    paint(view);
  }));
  const q = $('#ssf [data-f="q"]', view);
  q.oninput = () => { F.q = q.value; clearTimeout(q._t); q._t = setTimeout(() => { paint(view); const n = $('#ssf [data-f="q"]', view); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 300); };
  if ($('#ssclr', view)) $('#ssclr', view).onclick = () => { Object.keys(F).forEach((k) => k !== 'day' && (F[k] = '')); paint(view); };
  $$('.stat-btn', view).forEach((b) => (b.onclick = () => { F.st = F.st === b.dataset.st ? '' : b.dataset.st; paint(view); }));
  $$('a[data-set]', view).forEach((a) => (a.onclick = (e) => {
    e.preventDefault(); F[a.dataset.set] = a.dataset.v; F.st = a.dataset.st2 || '';
    paint(view); $('#ssf', view).scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $('#ssdl', view).onclick = () => {
    if (!list.length) return toast('Nothing to download', 'error');
    downloadExcel(`Sheet summary ${F.day}.xlsx`, { 'Sheet summary': list.map((r) => ({
      Medicine: r.name, Pack: r.pack, Warehouse: warehouseName(r.warehouse_id), 'Admin qty': r.qty, "Admin's distributor": dn(r.dist),
      Tag: TAGS[r.tag] || r.tag || '', 'Admin note': r.note || '', Status: r.status,
      'Other distributor': r.otherdist ? 'Yes' : '', 'Qty changed': r.qtychg ? 'Yes' : '',
      'Ordered qty': r.done ? r.oq : '', 'Ordered to': r.done ? dn(r.o_dist) : '', 'Placed by': r.done_by || '',
      'Placed at': r.done ? fmtDateTime(r.done_at) : '', 'PO No.': r.order_no || '', 'How placed': r.method ? METHOD[r.method] || r.method : '',
      Arrived: r.done ? r.arr : '', 'Sheet uploaded': fmtDateTime(ups.find((u) => u.id === r.upload_id)?.at || ''), 'Sheet no': ups.find((u) => u.id === r.upload_id)?.sheet_no || '' })) });
  };
}
