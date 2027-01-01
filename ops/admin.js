// Upload (Rio list), Score (performance), Proofs (Admin / Manager), Settings (Admin).
import { esc, $, $$, toast, fmtNum, readExcel, fmtDate, downloadExcel } from '../js/ui.js';
import { sb, check } from '../js/db.js';
import { ops, role, isOffice, isBoss, areaName, call, opt, STEP_NAME, hm, fileUrl, target, dur } from './lib.js';

// ---------------- upload ----------------
let upArea = '';
const RIO_COLS = ['Scheduled Date & Time', 'Created Date & Time', 'Order #', 'Customer Name', 'Customer Phone', 'Item Name', 'Pack Size', 'Qty', 'Distributor Name', 'Rx', 'Unit Price', 'Line Total'];
export async function drawUpload(el) {
  const fixed = role() === 'store' && !isOffice() ? String(ops.me.area || '') : '';
  const area = fixed || upArea || '';
  const ups = await sb.from('ops_uploads').select('*').order('created_at', { ascending: false }).limit(15).then(check);
  el.innerHTML = `<div class="ohdr"><h2>Upload Rio list</h2></div>
    <div class="card">
      <p class="small">In Rio, download <b>Distributor Items</b> for one area and drop it here. Upload as often as you like — lines already in the app are only updated, never doubled.
        Lines created before go-live (${fmtDate(ops.settings.go_live)}) are skipped.</p>
      <details class="fmt" ${ups.some((u) => u.by_name === ops.me.name) ? '' : 'open'}><summary><b>Which file?</b> — format and sample</summary>
        <ol class="small">
          <li>In <b>Rio</b>, open <b>Distributor Items</b> (arrangement orders) for <b>one area</b> and press <b>Download / Export</b> (Excel).</li>
          <li>Do not change the file — upload it as it is. One file per area; upload again any time (2–3 times a day).</li>
        </ol>
        <p class="small">The first row must have these columns (sheet "Distributor Items"):</p>
        <div class="scroll"><table class="tbl compact"><tr>${RIO_COLS.map((c) => `<th>${c}</th>`).join('')}</tr>
          <tr>${['2026-12-16, 8:53 pm', '2026-12-16, 6:10 pm', '224252', 'Kartik', '98xxxxxx10', 'Concor AM 5 Tablet', '10 Tablet', '1', 'ABC Pharma', 'Yes', '106', '106'].map((v) => `<td class="small">${v}</td>`).join('')}</tr></table></div>
        <p class="small muted">Scheduled Date & Time can be "Unscheduled". Order #, Item Name and Qty must not be empty.</p>
        <button class="btn small" id="usample">⬇ Download sample file</button>
      </details>
      <label class="field"><span>Area</span><select id="ua" ${fixed ? 'disabled' : ''}><option value="">Choose the area…</option>${ops.warehouses.map((w) => opt(w.id, w.name, area)).join('')}</select></label>
      <label class="drop"><input type="file" id="uf" accept=".xlsx,.xls,.csv" hidden><b>Choose the Rio file</b><span class="muted small">distributor-items-…xlsx</span></label>
      <div id="uw"></div>
    </div>
    <h3 class="sub">Last uploads</h3>
    <div class="scroll"><table class="tbl compact"><tr><th>When</th><th>Area</th><th class="num">Lines</th><th class="num">New</th><th class="num">Gone</th><th class="num">Old skipped</th><th>By</th></tr>
      ${ups.map((u) => `<tr><td>${hm(u.created_at)}</td><td>${esc(areaName(u.warehouse_id))}</td><td class="num">${fmtNum(u.rows)}</td><td class="num">${fmtNum(u.new_lines)}</td>
        <td class="num">${fmtNum(u.gone_lines)}</td><td class="num">${fmtNum(u.skipped_old)}</td><td class="small">${esc(u.by_name || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No uploads yet</td></tr>'}</table></div>`;
  $('#ua', el).onchange = (e) => { upArea = e.target.value; };
  $('#usample', el).onclick = () => downloadExcel('rio-distributor-items-SAMPLE.xlsx', { 'Distributor Items': [RIO_COLS,
    ['2026-12-16, 8:53 pm', '2026-12-16, 6:10 pm', '224252', 'Kartik', '9800000010', 'Concor AM 5 Tablet', '10 Tablet', 1, 'ABC Pharma', 'Yes', 106, 106],
    ['Unscheduled', '2026-12-16, 6:15 pm', '224300', 'Hem Gupta', '9800000011', 'Ublcar Tablet', '10 Tablet', 2, 'ABC Pharma', 'No', 392, 784]] });
  $('#uf', el).onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const wh = fixed || $('#ua', el).value;
    const w = $('#uw', el);
    if (!wh) { toast('Choose the area first', 'error'); e.target.value = ''; return; }
    w.innerHTML = '<div class="loading">Reading…</div>';
    try {
      const p = await readExcel(f, 'rioarr');
      if (!p.rows.length) throw new Error('No order lines found. Is this the Rio "Distributor Items" file? Open "Which file?" above for the format.');
      w.innerHTML = `<p><b>${fmtNum(p.rows.length)}</b> medicines in <b>${fmtNum(p.orders)}</b> orders for <b>${esc(areaName(wh))}</b>.</p>
        <button class="btn primary wide" id="ugo">Upload to ${esc(areaName(wh))}</button>`;
      $('#ugo', el).onclick = async () => {
        $('#ugo', el).disabled = true;
        try {
          const r = await call('ops_import', { p_warehouse_id: Number(wh), p_file: f.name, p_rows: p.rows });
          w.innerHTML = `<div class="note ok"><b>${r.new}</b> new medicine(s) added · ${r.lines - r.new} already in the app (updated)
            ${r.gone ? ` · <b>${r.gone}</b> no longer in Rio's list${r.closed ? ` (${r.closed} closed as billed)` : ''}` : ''}${r.back ? ` · ${r.back} came back` : ''}
            ${r.old ? ` · ${r.old} old line(s) skipped` : ''}</div>`;
          toast('Uploaded');
          setTimeout(() => drawUpload(el), 2500);
        } catch (err) { toast(err.message, 'error'); $('#ugo', el).disabled = false; }
      };
    } catch (err) { w.innerHTML = `<div class="note error">${esc(err.message)}</div>`; }
    e.target.value = '';
  };
}

// ---------------- score / performance ----------------
const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const P = { from: '', to: '', area: '' };
export async function drawPerf(el) {
  if (!P.from) { P.from = iso(new Date()); P.to = P.from; }
  const args = { p_from: P.from, p_to: P.to, p_warehouse_id: P.area ? Number(P.area) : null };
  const [rows, ord] = await Promise.all([call('ops_performance', args), call('ops_order_perf', args).catch(() => [])]);
  const people = new Map();
  rows.forEach((r) => {
    if (!people.has(r.person)) people.set(r.person, { person: r.person, done: 0, on: 0, timed: 0, steps: [] });
    const p = people.get(r.person);
    p.done += r.done; p.on += r.on_time; p.timed += r.timed; p.steps.push(r);
  });
  const list = [...people.values()].sort((a, b) => b.done - a.done);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  el.innerHTML = `<div class="ohdr"><h2>${isBoss() ? 'Team performance' : 'My score'}</h2>
      <input type="date" id="pf" value="${P.from}"> <input type="date" id="pt" value="${P.to}">
      <select id="pa"><option value="">All areas</option>${ops.warehouses.map((w) => opt(w.id, w.name, P.area)).join('')}</select></div>
    <div class="row wrap small"><button class="btn ghost small" data-r="0">Today</button><button class="btn ghost small" data-r="1">Yesterday</button><button class="btn ghost small" data-r="7">Last 7 days</button><button class="btn ghost small" data-r="30">Last 30 days</button></div>
    ${list.length ? `<div class="scroll"><table class="tbl compact"><tr><th>#</th><th>Person</th><th class="num">Steps done</th><th class="num">On time</th><th>Per step: done · average time · on time</th></tr>
      ${list.map((p, i) => { const on = pct(p.on, p.timed); return `<tr><td>${i + 1}</td><td><b>${esc(p.person || '—')}</b></td><td class="num">${fmtNum(p.done)}</td>
        <td class="num"><span class="chip ${on === null ? '' : on >= 90 ? 'ok' : on >= 70 ? 'warn' : 'bad'}">${on === null ? '—' : on + '%'}</span></td>
        <td class="small">${p.steps.sort((a, b) => b.done - a.done).map((s) => `${esc(STEP_NAME[s.step] || s.step)}: <b>${s.done}</b> · ${s.avg_min === null ? '—' : dur(s.avg_min)} · ${pct(s.on_time, s.timed) ?? '—'}%`).join('<br>')}</td></tr>`; }).join('')}
      </table></div>
      <p class="muted small">On time = done within the target (Settings): place order ${target('order')} min, tell customer ${target('inform')} min,
        pickup ${dur(target('pickup'))}, warehouse check ${target('arrival')} min, call ${target('call')} min, hand over ${target('dispatch')} min.</p>`
      : '<p class="empty">No steps done in these dates.</p>'}
    ${ord.length ? `<h3 class="sub">Distributor orders placed (start = distributor chosen → placed)</h3>
      <div class="scroll"><table class="tbl compact"><tr><th>Person</th><th class="num">Orders</th><th class="num">Medicines</th><th class="num">Average time</th><th class="num">Longest</th></tr>
      ${ord.sort((a, b) => b.orders - a.orders).map((o) => `<tr><td><b>${esc(o.person || '')}</b></td><td class="num">${fmtNum(o.orders)}</td><td class="num">${fmtNum(o.medicines)}</td>
        <td class="num">${o.avg_min == null ? '—' : dur(o.avg_min)}</td><td class="num">${o.max_min == null ? '—' : dur(o.max_min)}</td></tr>`).join('')}</table></div>` : ''}`;
  $('#pf', el).onchange = (e) => { P.from = e.target.value; drawPerf(el); };
  $('#pt', el).onchange = (e) => { P.to = e.target.value; drawPerf(el); };
  $('#pa', el).onchange = (e) => { P.area = e.target.value; drawPerf(el); };
  $$('[data-r]', el).forEach((b) => (b.onclick = () => {
    const n = Number(b.dataset.r), t = new Date();
    if (n === 1) { const y = new Date(Date.now() - 86400000); P.from = P.to = iso(y); }
    else { P.to = iso(t); P.from = iso(new Date(Date.now() - Math.max(n - 1, 0) * 86400000)); }
    drawPerf(el);
  }));
}

// ---------------- proofs (Admin / Manager) ----------------
export async function drawProofs(el) {
  const rows = await call('ops_proofs', { p_days: 15 });
  el.innerHTML = `<div class="ohdr"><h2>Short proofs (last 15 days)</h2></div>
    ${rows.length ? '' : '<p class="empty">No short medicines told to customers in the last 15 days.</p>'}
    <div class="proofs">${rows.map((r, i) => `<div class="ocard">
      <div class="ohead"><div><b>${esc(r.customer || '')}</b> <span class="muted small">#${esc(r.order_no)} · ${esc(areaName(r.warehouse_id))} · ${esc(r.phone || '')}</span></div>
        ${r.status === 'rejected' ? '<span class="chip bad">Rejected</span>' : ''}</div>
      <p class="small">${esc((r.items || []).join(', '))}<br>${r.method === 'call' ? 'Called' : 'WhatsApp'} by ${esc(r.by || '')} · ${hm(r.informed_at)} · reply: ${esc({ send_remaining: 'send the rest', cancel: 'cancel', no_reply: 'no reply' }[r.reply] || '')}</p>
      <div class="pimg" data-i="${i}">${r.deleted ? '<span class="muted small">Deleted after 15 days</span>' : '<span class="muted small">Loading picture…</span>'}</div>
      ${r.status === 'rejected' ? `<p class="small bad-text">${esc(r.note || '')}</p>` : `<div class="ofoot"><button class="btn small danger-o" data-rej="${i}">Reject</button></div>`}
    </div>`).join('')}</div>`;
  rows.forEach(async (r, i) => {
    if (r.deleted || !r.proof) return;
    const u = await fileUrl(r.proof);
    const box = $(`.pimg[data-i="${i}"]`, el);
    if (box) box.innerHTML = u ? `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="proof"></a>` : '<span class="muted small">Picture not found</span>';
  });
  $$('[data-rej]', el).forEach((b) => (b.onclick = async () => {
    const r = rows[Number(b.dataset.rej)];
    const note = prompt('Why is this proof not OK? (the person will see this)');
    if (note === null) return;
    try { await call('ops_reject_proof', { p_ids: r.ids, p_note: note }); toast('Rejected — it goes back to that person'); drawProofs(el); }
    catch (e) { toast(e.message, 'error'); }
  }));
}

// ---------------- settings (Admin) ----------------
const TKEYS = [['order', 'Place order (after it comes in)'], ['inform', 'Tell customer about a short'],
  ['reach', 'Delivery boy reaches distributor (after order)'], ['wait', 'Waiting at distributor (reached → picked up)'],
  ['pickup', 'Picked up (after order, total)'], ['crosscheck', 'Purchase cross-check (after pickup)'],
  ['carry', 'Carry to warehouse (after pickup)'], ['receive', 'Warehouse receives bill (after hand-over)'],
  ['arrival', 'Distributor-direct bill received (after order)'], ['bill', 'Bill entered in Rio (after received)'],
  ['putaway', 'Put away (after Rio entry)'], ['call', 'Call customer (after ready)'],
  ['grn', 'Stock bill: GRN in Rio (after received)'], ['sputaway', 'Stock bill: put away (after GRN)'], ['eta_hour', '"Same day" means received by this hour (0–23, e.g. 21 = 9 pm)'],
  ['pilot_wait', 'Delivery boy waiting for more orders (max, then asked to go to warehouse)'], ['carry_max', 'Delivery boy carrying medicines (max, then red for office)'],
  ['billcheck', 'Bill check by purchase before the delivery boy leaves (max wait)'],
  ['take_wait', 'New pickup not taken by any delivery boy (then red for office)']];
export async function drawSettings(el) {
  const s = ops.settings, t = s.targets || {}, ph = s.store_phone || {};
  el.innerHTML = `<div class="ohdr"><h2>Settings</h2></div>
    <div class="card"><h3>Target times (minutes)</h3>
      <div class="grid2">${TKEYS.map(([k, l]) => `<label class="field"><span>${l}</span><input type="number" min="1" data-t="${k}" value="${t[k] ?? ({ pilot_wait: 20, carry_max: 120, billcheck: 10, take_wait: 15 }[k] ?? '')}"></label>`).join('')}</div>
      <button class="btn primary" id="st">Save targets</button></div>
    <div class="card"><h3>Go-live date</h3><p class="muted small">Rio lines created before this date are not imported.</p>
      <input type="date" id="gl" value="${esc(s.go_live || '')}"> <button class="btn" id="sg">Save</button></div>
    <div class="card"><h3>WhatsApp message for a short medicine</h3>
      <p class="muted small">Fill-ins: {customer} {store} {medicines} {phone}. Do not promise a time.</p>
      <label class="field"><span>When other medicines of the order ARE available</span><textarea id="w1" rows="4">${esc(s.wa_some || '')}</textarea></label>
      <label class="field"><span>When nothing else in the order is available</span><textarea id="w2" rows="4">${esc(s.wa_all || '')}</textarea></label>
      <button class="btn primary" id="sw">Save messages</button></div>
    <div class="card"><h3>Store phone number per area</h3><p class="muted small">Goes into {phone} in the message.</p>
      <div class="grid2">${ops.warehouses.map((w) => `<label class="field"><span>${esc(w.name)}</span><input data-ph="${w.id}" value="${esc(ph[w.id] || '')}"></label>`).join('')}</div>
      <button class="btn primary" id="sp">Save numbers</button></div>
    <div class="card"><h3>Other tasks (work bar list)</h3><p class="muted small">One per line. Everyone can pick these from "Other task" in the work bar; "Other (write it)" is always there too.</p>
      <textarea id="ot" rows="6">${esc((s.other_tasks || []).join('\n'))}</textarea><button class="btn primary" id="so">Save list</button></div>
    <div class="card" id="locs"><h3>Locations — distributors &amp; warehouses</h3><p class="muted small">Loading…</p></div>
    <div class="card"><h3>Team</h3><p class="small">Give people the <b>Pilot</b> or <b>Store team</b> role, and their area, in the purchase app → <a href="../#/users">Users</a>.</p></div>`;
  const save = async (key, value) => {
    try { await call('ops_save_setting', { p_key: key, p_value: value }); ops.settings[key] = value; toast('Saved'); }
    catch (e) { toast(e.message, 'error'); }
  };
  $('#st', el).onclick = () => save('targets', { ...t, ...Object.fromEntries($$('[data-t]', el).map((i) => [i.dataset.t, i.dataset.t === 'eta_hour' ? Math.min(23, Math.max(0, Math.round(Number(i.value) || 21))) : Number(i.value) || 60])) });
  $('#sg', el).onclick = () => $('#gl', el).value && save('go_live', $('#gl', el).value);
  $('#sw', el).onclick = () => save('wa_some', $('#w1', el).value).then(() => save('wa_all', $('#w2', el).value));
  $('#so', el).onclick = () => save('other_tasks', [...new Set($('#ot', el).value.split('\n').map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== 'other'))]);
  $('#sp', el).onclick = () => save('store_phone', Object.fromEntries($$('[data-ph]', el).map((i) => [i.dataset.ph, i.value.trim()])));
  drawLocations($('#locs', el), save);
}

// "28.6273, 77.3725" or a Google Maps link → [lat, lng]
export function parseLatLng(t) {
  const x = String(t || '').trim(); if (!x) return null;
  const m = x.match(/@(-?\d+\.\d+),\s*(-?\d+\.\d+)/) || x.match(/[?&](?:q|query|ll|destination)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i)
    || x.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || x.match(/^(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{2,3}\.\d+)$/);
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}
async function drawLocations(box, save) {
  let d;
  try { d = await call('ops_locations'); } catch (e) { box.innerHTML = `<h3>Locations</h3><p class="note error">${esc(e.message)}${/ops_locations/.test(e.message) ? ' — run SQL file 42 first.' : ''}</p>`; return; }
  const st = (x) => (x.ok ? '<span class="chip ok small">✔ set</span>' : x.lat != null ? '<span class="chip warn small">⚠ not checked</span>' : '<span class="chip bad small">not set</span>');
  const row = (k, x) => `<tr><td>${esc(x.name)}${x.used ? ` <span class="muted small">${x.used} pickup(s)</span>` : ''}</td>
    <td><input class="ll" data-k="${k}" data-id="${x.id}" placeholder="28.6273, 77.3725 or Google Maps link" value="${x.lat != null ? `${x.lat}, ${x.lng}` : ''}"></td>
    <td>${st(x)}</td><td class="nowrap"><button class="btn small" data-sv="${k}:${x.id}">${x.ok ? 'Save' : x.lat != null ? '✔ Confirm' : 'Save'}</button>${x.lat != null ? ` <a class="small" target="_blank" rel="noopener" href="https://maps.google.com/?q=${x.lat},${x.lng}">map</a>` : ''}</td></tr>`;
  const notSet = d.distributors.filter((x) => !x.ok).length + d.warehouses.filter((x) => !x.ok).length;
  box.innerHTML = `<h3>Locations — distributors &amp; warehouses</h3>
    <p class="muted small">When <b>Location required</b> is on, the delivery boy's "Reached", "Picked up" and "Handed to warehouse" must be within the allowed range of these spots. Type latitude, longitude — or paste a Google Maps link. ⚠ "not checked" = learnt from an earlier tap; check the map and confirm. Distributors without a spot are allowed but marked "spot not set".</p>
    <div class="row"><label class="field inline"><input type="checkbox" id="greq" ${ops.settings.geo_required === true ? 'checked' : ''}>
      <span><b>Location required</b> for delivery boys (off: taps are never blocked; the location is still saved when the phone gives it)</span></label></div>
    <div class="row"><label class="field inline"><span>Allowed range (m)</span><input type="number" id="gr" min="50" max="2000" step="10" value="${d.radius}" style="width:90px"></label><button class="btn" id="grs">Save range</button>
      ${notSet ? `<span class="chip warn">${notSet} not set / not checked</span>` : '<span class="chip ok">All set</span>'}</div>
    <div class="scroll"><table class="tbl compact"><tr><th>Warehouse</th><th>Latitude, longitude</th><th></th><th></th></tr>${d.warehouses.map((x) => row('wh', x)).join('')}
      <tr><th>Distributor</th><th></th><th></th><th></th></tr>${d.distributors.map((x) => row('dist', x)).join('') || '<tr><td colspan="4" class="muted">No distributor used for pickups yet</td></tr>'}</table></div>`;
  $('#greq', box).onchange = async (e) => { await save('geo_required', e.target.checked); };
  $('#grs', box).onclick = async () => { const r = Math.round(Number($('#gr', box).value)); if (!(r >= 50 && r <= 2000)) return toast('Range must be 50 to 2000 m', 'error'); await save('geo_radius', r); };
  $$('[data-sv]', box).forEach((b) => (b.onclick = async () => {
    const [k, id] = b.dataset.sv.split(':'), inp = $(`.ll[data-k="${k}"][data-id="${id}"]`, box), v = parseLatLng(inp.value);
    if (v === undefined) return toast('Could not read that. Type like 28.6273, 77.3725 or paste a Google Maps link', 'error');
    try { await call('ops_set_location', { p_kind: k, p_id: Number(id), p_lat: v ? v[0] : null, p_lng: v ? v[1] : null }); toast(v ? 'Location saved' : 'Location removed'); drawLocations(box, save); }
    catch (e) { toast(e.message, 'error'); }
  }));
}
