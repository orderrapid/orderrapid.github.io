// Orders → Medicine bounce: a customer asked for a medicine and the store did not have it.
// Admin / Manager upload the bounce list; Admin, Manager and Purchase Team give each line a reason
// and the medicine type. Every choice is saved at once (with name and time).
import { sb, check, state, warehouseName, isRole } from '../db.js';
import { esc, $, $$, fmtDate, fmtDateTime, fmtNum, toast, downloadExcel, readExcel, confirmBox } from '../ui.js';
import { historyLink } from './history.js';

export const REASONS = [
  ['first_enquiry', 'First Time Enquiry'], ['our_mistake', 'Our Mistake'], ['stock_out', 'Sudden Stock out'],
  ['slow', 'Very Slow Moving Item'], ['jit', 'JIT'], ['available', 'Already available'], ['others', 'Others'],
  ['short', 'Short in market'], ['monopoly', 'Monopolic Item'],
];
export const TYPES = [['non_medicine', 'Non Medicine'], ['acute', 'Acute'], ['chronic', 'Chronic']];
const RN = Object.fromEntries(REASONS), TN = Object.fromEntries(TYPES);
const SHOW = 500;

const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => iso(new Date());
const daysAgo = (n) => iso(new Date(Date.now() - n * 86400000));

const F = { from: '', to: '', wh: '', st: 'open', reason: '', type: '', by: '', upload: '', q: '' };
let data = null;

export async function drawBounce(view) {
  if (!F.from) { F.from = daysAgo(6); F.to = today(); }
  view.innerHTML = '<div class="loading">Loading…</div>';
  try {
    data = await sb.rpc('bounce_list', { p_from: F.from, p_to: F.to, p_warehouse_id: null }).then(check);
  } catch (e) {
    view.innerHTML = `<div class="note error">${esc(e.message)}${/bounce_list/.test(e.message) ? ' — Admin needs to run SQL file 31 first.' : ''}</div>`;
    return;
  }
  paint(view);
}

const lineType = (r) => r.type || null;
const isOpen = (r) => !r.reason || !r.type;

function paint(view) {
  const canUpload = isRole('admin', 'manager');
  const canFill = isRole('admin', 'manager', 'purchase');
  const all = data.lines;
  const base = all.filter((r) => (!F.wh || String(r.warehouse_id) === F.wh) && (!F.upload || String(r.upload_id) === F.upload)
    && (!F.reason || r.reason === F.reason) && (!F.type || lineType(r) === F.type) && (!F.by || r.by === F.by)
    && (!F.q || `${r.name} ${r.pack} ${r.customer || ''}`.toLowerCase().includes(F.q.toLowerCase())));
  const list = base.filter((r) => !F.st || (F.st === 'open' ? isOpen(r) : !isOpen(r)));
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const uniq = (f) => [...new Set(all.map(f).filter((x) => x != null && x !== ''))];
  const count = (rows, f) => { const m = new Map(); rows.forEach((r) => { const k = f(r) ?? ''; m.set(k, (m.get(k) || 0) + 1); }); return m; };
  const qtySum = (rows) => rows.reduce((t, r) => t + (Number(r.qty) || 0), 0);
  const ups = data.uploads;
  const open = base.filter(isOpen).length;

  const table = (title, m, names, key) => `<div><h3>${title}</h3><div class="scroll"><table class="tbl compact">
    <tr><th>${title.replace('By ', '').replace(/^./, (c) => c.toUpperCase())}</th><th class="num">Lines</th><th class="num">%</th></tr>
    ${[...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<tr><td>${k === '' ? '<span class="muted">Not filled yet</span>'
      : key ? `<a href="#" data-set="${key}" data-v="${esc(k)}">${esc(names(k))}</a>` : esc(names(k))}</td>
      <td class="num">${fmtNum(n)}</td><td class="num">${base.length ? Math.round((n / base.length) * 100) : 0}%</td></tr>`).join('')
      || '<tr><td colspan="3" class="muted">Nothing</td></tr>'}</table></div></div>`;

  view.innerHTML = `
    <p class="muted small">Medicines a customer asked for that the store did not have. Admin or Manager uploads the list; give each line a <b>Reason</b> and the
      <b>Medicine type</b> — every choice saves at once. The type is remembered for the medicine, so the next list is filled in already (check it).
      Choosing "Short in market" also puts the medicine on the Short in market list.</p>
    ${canUpload ? `<div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
      <button class="btn primary" id="bupl">Upload bounce list</button>
      <a href="#" class="small" id="bsample">Download sample format</a></div>` : ''}
    <div class="filters" id="bf">
      <label class="small">From <input type="date" data-f="from" value="${F.from}"></label>
      <label class="small">To <input type="date" data-f="to" value="${F.to}"></label>
      <label class="small">Warehouse <select data-f="wh"><option value="">All</option>${state.warehouses.map((w) => opt(w.id, w.name, F.wh)).join('')}</select></label>
      <label class="small">List <select data-f="upload"><option value="">All lists (${ups.length})</option>
        ${ups.map((u) => opt(u.id, `${warehouseName(u.warehouse_id)} · ${fmtDate(u.date)} · ${u.file || ''} (${fmtNum(u.rows)})`, F.upload)).join('')}</select></label>
      <label class="small">Show <select data-f="st">${opt('open', 'Reason or type not filled', F.st)}${opt('done', 'Filled', F.st)}${opt('', 'All', F.st)}</select></label>
      <label class="small">Reason <select data-f="reason"><option value="">All</option>${REASONS.map(([v, l]) => opt(v, l, F.reason)).join('')}</select></label>
      <label class="small">Type <select data-f="type"><option value="">All</option>${TYPES.map(([v, l]) => opt(v, l, F.type)).join('')}</select></label>
      <label class="small">Filled by <select data-f="by"><option value="">Everyone</option>${uniq((r) => r.by).sort().map((p) => opt(p, p, F.by)).join('')}</select></label>
      <input data-f="q" placeholder="Search medicine or customer" value="${esc(F.q)}" style="min-width:200px">
      <button class="btn ghost small" id="bdl">Download Excel</button>
    </div>
    <div class="stat-grid">
      <button class="stat stat-btn ${F.st === '' ? 'on' : ''}" data-st=""><span class="label">Bounce lines</span><span class="value">${fmtNum(base.length)}</span></button>
      <button class="stat stat-btn warn ${F.st === 'open' ? 'on' : ''}" data-st="open"><span class="label">Not filled yet</span><span class="value">${fmtNum(open)}</span></button>
      <button class="stat stat-btn good ${F.st === 'done' ? 'on' : ''}" data-st="done"><span class="label">Filled</span><span class="value">${fmtNum(base.length - open)}${base.length ? ` · ${Math.round(((base.length - open) / base.length) * 100)}%` : ''}</span></button>
      <div class="stat"><span class="label">Medicines</span><span class="value">${fmtNum(new Set(base.map((r) => r.item_id)).size)}</span></div>
      <div class="stat"><span class="label">Qty asked</span><span class="value">${fmtNum(qtySum(base))}</span></div>
    </div>
    <h3>Bounce lines <span class="muted small">(${fmtNum(list.length)}${list.length > SHOW ? `, first ${SHOW} shown — the Excel has all` : ''})</span></h3>
    <div class="scroll"><table class="tbl compact" id="btab"><tr><th>Date</th><th>Warehouse</th><th>Medicine</th><th>Pack</th><th class="num">Qty</th><th>Customer</th>
      <th style="min-width:190px">Reason</th><th style="min-width:130px">Medicine type</th><th>Filled by</th></tr>
      ${list.slice(0, SHOW).map((r) => {
        const t = lineType(r) || '';
        const guess = !r.type && r.item_type;
        return `<tr data-id="${r.id}">
        <td>${fmtDate(r.date)}</td><td>${esc(warehouseName(r.warehouse_id))}</td>
        <td>${historyLink(r.item_id, r.name, r.warehouse_id).replace('<a ', '<a target="_blank" ')}${r.note ? `<div class="small muted">${esc(r.note)}</div>` : ''}</td>
        <td>${esc(r.pack)}</td><td class="num">${r.qty == null ? '' : fmtNum(r.qty)}</td><td class="small">${esc(r.customer || '')}</td>
        <td>${canFill ? `<select class="breason ${r.reason ? '' : 'empty'}"><option value="">Choose…</option>${REASONS.map(([v, l]) => opt(v, l, r.reason)).join('')}</select>
            <input class="bother" placeholder="Type the reason" value="${esc(r.other || '')}" style="${r.reason === 'others' ? '' : 'display:none;'}margin-top:4px;width:190px;max-width:100%;box-sizing:border-box">`
          : esc(r.reason ? RN[r.reason] + (r.reason === 'others' && r.other ? `: ${r.other}` : '') : '')}</td>
        <td>${canFill ? `<select class="btype ${t ? '' : 'empty'}"><option value="">Choose…</option>${TYPES.map(([v, l]) => opt(v, l, t || r.item_type)).join('')}</select>
            ${guess ? '<div class="small muted">from the medicine — choose to confirm</div>' : ''}` : esc(TN[t] || '')}</td>
        <td class="small">${r.by ? `${esc(r.by)}<div class="muted">${fmtDateTime(r.at)}</div>` : ''}</td></tr>`; }).join('')
        || `<tr><td colspan="9" class="muted">${F.st === 'open' && base.length ? 'All filled.' : 'No bounces in these dates. Change the dates or upload a list.'}</td></tr>`}</table></div>
    <div class="grid2" style="margin-top:14px">
      ${table('By reason', count(base, (r) => r.reason), (k) => RN[k] || k, 'reason')}
      ${table('By medicine type', count(base, (r) => lineType(r)), (k) => TN[k] || k, 'type')}
      ${table('By warehouse', count(base, (r) => String(r.warehouse_id)), (k) => warehouseName(k), 'wh')}
      ${table('By team member', count(base.filter((r) => r.by), (r) => r.by), (k) => k, 'by')}
    </div>
    ${ups.length ? `<h3>Lists uploaded in these dates</h3><div class="scroll"><table class="tbl compact"><tr><th>Bounce date</th><th>Warehouse</th><th>File</th>
      <th class="num">Lines</th><th class="num">Not filled</th><th>Uploaded by</th>${canUpload ? '<th></th>' : ''}</tr>
      ${ups.map((u) => `<tr><td>${fmtDate(u.date)}</td><td>${esc(warehouseName(u.warehouse_id))}</td><td>${esc(u.file || '')}</td><td class="num">${fmtNum(u.rows)}</td>
        <td class="num">${fmtNum(u.open)}</td><td class="small">${esc(u.by || '')} · ${fmtDateTime(u.at)}</td>
        ${canUpload ? `<td><button class="btn ghost small" data-del="${u.id}">Delete</button></td>` : ''}</tr>`).join('')}</table></div>` : ''}`;

  // ---- filters
  $$('#bf select', view).forEach((s) => (s.onchange = () => { F[s.dataset.f] = s.value; paint(view); }));
  $$('#bf input[type=date]', view).forEach((i) => (i.onchange = () => {
    if (!i.value) return; F[i.dataset.f] = i.value;
    if (F.from > F.to) { if (i.dataset.f === 'from') F.to = F.from; else F.from = F.to; }
    F.upload = ''; drawBounce(view);
  }));
  const q = $('#bf [data-f="q"]', view);
  q.oninput = () => { F.q = q.value; clearTimeout(q._t); q._t = setTimeout(() => { paint(view); const n = $('#bf [data-f="q"]', view); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 300); };
  $$('.stat-btn', view).forEach((b) => (b.onclick = () => { F.st = b.dataset.st; paint(view); }));
  $$('a[data-set]', view).forEach((a) => (a.onclick = (e) => { e.preventDefault(); F[a.dataset.set] = a.dataset.v; F.st = ''; paint(view); $('#bf', view).scrollIntoView({ behavior: 'smooth' }); }));

  // ---- fill in: each choice saves at once
  const save = async (tr, args) => {
    const r = all.find((x) => String(x.id) === tr.dataset.id);
    try {
      const res = await sb.rpc('set_bounce', { p_line_id: r.id, p_reason: null, p_other: null, p_type: null, ...args }).then(check);
      const me = state.profile?.full_name || state.profile?.email || '';
      const now = new Date().toISOString();
      if (args.p_reason !== undefined && args.p_reason !== null) {
        const nr = args.p_reason || null;
        const same = all.filter((x) => x.upload_id === r.upload_id && x.item_id === r.item_id && (x === r || !x.reason));
        same.forEach((x) => { x.reason = nr; x.other = nr === 'others' ? (args.p_other ?? x.other) : null; x.by = me; x.at = now; });
        if (res?.same) toast(`Same reason saved for this medicine's other ${res.same} line(s) in the list`);
        if (nr === 'short') toast(`${r.name} added to Short in market`);
      }
      if (args.p_type) {
        all.filter((x) => x.item_id === r.item_id).forEach((x) => { x.item_type = args.p_type; if (!x.type || x === r) x.type = args.p_type; });
        r.by = me; r.at = now;
      }
      tr.querySelector('td:last-child').innerHTML = `${esc(me)}<div class="muted">${fmtDateTime(now)}</div>`;
      tr.classList.add('saved'); setTimeout(() => tr.classList.remove('saved'), 900);
      return true;
    } catch (e) { toast(e.message, 'error'); return false; }
  };
  $$('#btab tr[data-id]', view).forEach((tr) => {
    const rs = $('.breason', tr), ot = $('.bother', tr), ty = $('.btype', tr);
    if (!rs) return;
    rs.onchange = async () => {
      rs.classList.toggle('empty', !rs.value);
      if (rs.value === 'others') { ot.style.display = ''; ot.focus(); if (!ot.value.trim()) return; }   // saved when the text is typed
      else ot.style.display = 'none';
      await save(tr, { p_reason: rs.value, p_other: rs.value === 'others' ? ot.value : null });
    };
    ot.onchange = async () => {
      if (rs.value !== 'others') return;
      if (!ot.value.trim()) { toast('Type the reason for "Others"', 'error'); return; }
      await save(tr, { p_reason: 'others', p_other: ot.value });
    };
    ty.onchange = async () => { ty.classList.toggle('empty', !ty.value); if (ty.value) await save(tr, { p_type: ty.value }); };
  });

  // ---- downloads, upload, delete
  $('#bdl', view).onclick = () => {
    if (!list.length) return toast('Nothing to download', 'error');
    downloadExcel(`Medicine bounce ${F.from} to ${F.to}.xlsx`, { Bounce: list.map((r) => ({
      Date: r.date, Warehouse: warehouseName(r.warehouse_id), Medicine: r.name, Pack: r.pack, Qty: r.qty ?? '', Customer: r.customer || '', Note: r.note || '',
      Reason: r.reason ? RN[r.reason] : '', 'Other reason': r.reason === 'others' ? r.other || '' : '', 'Medicine type': TN[lineType(r)] || '',
      'Filled by': r.by || '', 'Filled at': r.at ? fmtDateTime(r.at) : '' })) });
  };
  if ($('#bsample', view)) $('#bsample', view).onclick = (e) => { e.preventDefault(); downloadExcel('Bounce_list_sample.xlsx', { Bounce: [
    ['Medicine Name', 'Pack Size', 'Qty', 'Date', 'Customer', 'Note'],
    ['Dolo 650 Tablet', '15 Tablet', 2, today(), '98xxxxxx01', ''],
    ['Thyronorm 50mcg Tablet', '120 Tablet', 1, today(), 'Mr Sharma', 'regular customer'],
    ['Accu-Chek Active Strips', '50 Strip', 1, '', '', '']] }); };
  if ($('#bupl', view)) $('#bupl', view).onclick = () => uploadDialog(view);
  $$('[data-del]', view).forEach((b) => (b.onclick = async () => {
    const u = ups.find((x) => String(x.id) === b.dataset.del);
    if (!(await confirmBox({ title: 'Delete this bounce list?', danger: true, ok: 'Delete',
      html: `<p>${esc(warehouseName(u.warehouse_id))} · ${fmtDate(u.date)} · ${esc(u.file || '')} — ${fmtNum(u.rows)} lines, with the reasons already filled in.</p>` }))) return;
    try { await sb.rpc('delete_bounce_upload', { p_upload_id: u.id }).then(check); toast('Bounce list deleted'); drawBounce(view); }
    catch (e) { toast(e.message, 'error'); }
  }));
}

function uploadDialog(view) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  const wh0 = F.wh || state.warehouses[0]?.id;
  wrap.innerHTML = `<div class="modal wide"><h3>Upload bounce list</h3>
    <p class="muted small">Only <b>Medicine Name</b> is required. Also read if present: Pack Size, Qty, Date, Customer (name or mobile), Note.
      If a line has no Date, the bounce date below is used. If Pack Size is missing, the medicine with that name is used.</p>
    <div class="filters">
      <label class="small">Warehouse <select id="bwh">${state.warehouses.map((w) => `<option value="${w.id}" ${String(w.id) === String(wh0) ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>
      <label class="small">Bounce date <input type="date" id="bdate" value="${today()}" max="${today()}"></label>
    </div>
    <label class="drop"><input type="file" id="bfile" accept=".xlsx,.xls,.csv" hidden><b>Choose the Excel file</b></label>
    <div id="bwork"></div>
    <div class="modal-actions"><button type="button" class="btn ghost" data-a="no">Close</button></div></div>`;
  document.body.appendChild(wrap);
  $('[data-a="no"]', wrap).onclick = () => wrap.remove();
  $('#bfile', wrap).onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const work = $('#bwork', wrap);
    work.innerHTML = '<div class="progress-line">Reading…</div>';
    let parsed;
    try { parsed = await readExcel(file, 'bounce'); }
    catch (err) { work.innerHTML = `<div class="note error">${esc(err.message)}</div>`; return; }
    const names = { pack: 'Pack Size', qty: 'Qty', date: 'Date', cust: 'Customer', note: 'Note' };
    work.innerHTML = `<div class="kv"><div><span>Sheet</span><b>${esc(parsed.sheet)}</b></div><div><span>Lines</span><b>${fmtNum(parsed.rows.length)}</b></div>
        <div><span>Medicines</span><b>${fmtNum(new Set(parsed.rows.map((x) => `${x.n}|${x.p}`)).size)}</b></div></div>
      <p class="small">Other columns found: <b>${parsed.found.map((f) => names[f]).join(', ') || 'none'}</b>${parsed.found.includes('pack') ? '' : ' — no Pack Size column: medicines are matched by name'}</p>
      <div class="row"><button class="btn primary" id="bgo" ${parsed.rows.length ? '' : 'disabled'}>Upload ${fmtNum(parsed.rows.length)} lines</button></div>`;
    $('#bgo', wrap).onclick = async () => {
      $('#bgo', wrap).disabled = true;
      try {
        const wh = Number($('#bwh', wrap).value), d = $('#bdate', wrap).value;
        const r = await sb.rpc('import_bounces', { p_warehouse_id: wh, p_date: d, p_file: file.name, p_rows: parsed.rows }).then(check);
        wrap.remove();
        toast(`${r.lines} bounce line(s) added${r.new_items ? ` · ${r.new_items} new to the item master` : ''}`);
        if (d < F.from) F.from = d;
        if (d > F.to) F.to = d;
        F.wh = String(wh); F.upload = String(r.upload_id); F.st = 'open';
        drawBounce(view);
      } catch (err) { toast(err.message, 'error'); $('#bgo', wrap).disabled = false; }
    };
  };
}
