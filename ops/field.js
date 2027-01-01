// Phone screens: Pilot (reach → pick up → carry → hand to warehouse) and Store team (receive bill → Rio entry → put away → call customer).
// The board uses the same pieces for the office team.
import { esc, $, $$, toast, confirmBox, fmtNum } from '../js/ui.js';
import { sb, check } from '../js/db.js';
import { notifyOrders } from './notify.js';
import { ops, waLink, role, isOffice, areaName, distName, byOrder, waitInfo, lateBy, minsSince, dur, hm, promise, attention,
  telLink, call, opt, uploadImage, fileUrl, PROBLEMS, target, whStep, getLoc, CALL_RESULT, isBoss, myAreas } from './lib.js';
import { startTask, endTask, pauseForReceive, offerResume, loadMe, workState, lightStart, lightEnd } from './work.js';
import { billCheckBox } from './billcheck.js';

export async function loadBoard(wh, days = 0) {
  return sb.rpc('ops_board', { p_warehouse_id: wh ? Number(wh) : null, p_days: days }).then(check);
}

// ---------- small pieces ----------
export function timeChip(l) {
  const w = waitInfo(l);
  if (!w.from) return '';
  const late = lateBy(l);
  return `<span class="chip ${late > 0 ? 'bad' : w.key && minsSince(w.from) > target(w.key) * 0.75 ? 'warn' : ''}">${late > 0 ? `Late ${dur(late)}` : dur(minsSince(w.from))}</span>`;
}
export function orderHead(o, extra = '') {
  const l0 = o.lines[0];
  const pr = o.lines.map(promise).filter(Boolean).sort((a, b) => a.left - b.left)[0];
  const value = o.lines.reduce((t, l) => t + (Number(l.line_total) || 0), 0);
  return `<div class="ohead">
    <div><b>${esc(o.customer || 'Customer')}</b> <span class="muted small">#${esc(o.order_no)} · ${esc(areaName(o.warehouse_id))}${value ? ` · ₹${fmtNum(value)}` : ''}</span>
      ${o.lines.some((l) => l.rx) ? '<span class="chip info">Rx</span>' : ''}</div>
    ${pr ? `<div class="chip ${pr.cls}">${pr.text}</div>` : ''}${extra}</div>`;
}
export function lineRow(l, right = '') {
  const att = attention(l);
  return `<div class="oline" data-id="${l.id}">
    <div class="oname"><b>${esc(l.item_name)}</b> <span class="muted small">${esc(l.pack || '')}</span>
      ${att.map((a) => `<div class="chip bad small">${esc(a)}</div>`).join('')}</div>
    <div class="oqty">×${fmtNum(l.qty)}</div>
    <div class="oact">${right}</div>
    <button class="more" data-more="${l.id}" aria-label="More">⋯</button></div>`;
}

// ⋯ on a line: report a problem / close
export function wireMore(el, lines, reload) {
  $$('[data-more]', el).forEach((b) => (b.onclick = async () => {
    const l = lines.find((x) => String(x.id) === b.dataset.more);
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal"><h3>${esc(l.item_name)}</h3>
      <p class="muted small">#${esc(l.order_no)} · ${esc(l.customer || '')} · waiting: ${esc(waitInfo(l).label)}</p>
      <label class="field"><span>Report a problem</span><select id="pr"><option value="">Choose…</option>${PROBLEMS.map((p) => opt(p, p)).join('')}</select></label>
      <label class="field"><span>Note (optional)</span><input id="pn"></label>
      <div class="row wrap">
        ${l.problem && isOffice() ? '<button class="btn ghost small" data-x="clear">Clear problem</button>' : ''}
        ${isOffice() ? '<button class="btn ghost small" data-x="cancel">Close: customer cancelled</button><button class="btn ghost small" data-x="billed">Close: already billed</button>' : ''}
        ${l.status === 'short' && !l.informed_at && isOffice() ? '<button class="btn ghost small" data-x="unshort">Not short after all</button>' : ''}
      </div>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Close</button><button class="btn primary" data-x="save">Report problem</button></div></div>`;
    document.body.appendChild(wrap);
    wrap.onclick = async (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (e.target === wrap || x === 'no') return wrap.remove();
      if (!x) return;
      try {
        if (x === 'save') {
          const r = $('#pr', wrap).value;
          if (!r) return toast('Choose the problem', 'error');
          await call('ops_problem', { p_ids: [l.id], p_reason: r, p_note: $('#pn', wrap).value });
          toast('Problem reported');
        } else if (x === 'clear') await call('ops_clear_problem', { p_ids: [l.id] });
        else if (x === 'cancel') await call('ops_close', { p_ids: [l.id], p_reason: 'customer cancelled' });
        else if (x === 'billed') await call('ops_close', { p_ids: [l.id], p_reason: 'billed' });
        else if (x === 'unshort') await call('ops_undo_short', { p_ids: [l.id] });
        wrap.remove(); reload();
      } catch (err) { toast(err.message, 'error'); }
    };
  }));
}

// warehouse said "Not received" and nobody has handed it over again yet
export const notRecvNote = (l0) => (l0.o_notrecv_at && !l0.o_wh_handover_at && !l0.o_wh_received_at
  ? `<div class="chip bad small nrchip">❌ Warehouse (${esc(l0.o_notrecv_by || '')}) said NOT received ${hm(l0.o_notrecv_at)}${l0.o_notrecv_reason ? ` — ${esc(l0.o_notrecv_reason)}` : ''}${l0.o_notrecv_from ? ` · handed by ${esc(l0.o_notrecv_from)}` : ''}</div>` : '');

// ---------- store-team lists (also used on the board) ----------
// mode: recv | bill | put (stage 6, one card per distributor bill) · wait (7) · call (8) · done (closed today by the call)
const W_MODES = ['recv', 'bill', 'put'];
export const storeIn = (l, mode) => {
  if (W_MODES.includes(mode)) {
    if (l.status !== 'open' || l.stage !== 6) return false;
    const k = whStep(l).key;
    return mode === 'recv' ? k === 'recv' || k === 'carry' : k === mode;
  }
  if (mode === 'done') return ['done', 'cancelled'].includes(l.status) && !!l.called_at && new Date(l.called_at).toDateString() === new Date().toDateString();
  return l.status === 'open' && l.stage === { wait: 7, call: 8 }[mode];
};
const EMPTY = { recv: 'No bill to receive right now.', bill: 'No arrangement bill waiting for Rio entry.', put: 'No arrangement bill to put away.', wait: 'Nothing waiting.',
  call: 'No customer to call right now.', done: 'No customer confirmed today yet.' };
const wChip = (l) => { const w = whStep(l), m = minsSince(w.from), late = Math.max(0, m - target(w.t));
  return `<span class="chip ${late > 0 ? 'bad' : ''}">${late > 0 ? `Late ${dur(late)}` : dur(m)}</span>`; };
const callsHtml = (cs) => (cs || []).map((c) => `${hm(c.at)} · ${esc(CALL_RESULT[c.result] || c.result)} · ${esc(c.by || '')}${c.remark ? ` — “${esc(c.remark)}”` : ''}`).join('<br>');

export function storeList(el, lines, mode, reload) {
  const sel = lines.filter((l) => storeIn(l, mode));
  if (!sel.length) { el.innerHTML = `<p class="empty">${EMPTY[mode]}</p>`; return; }
  if (W_MODES.includes(mode)) return billList(el, sel, mode, lines, reload);
  const orders = byOrder(sel).sort((a, b) => Math.max(...b.lines.map(lateBy)) - Math.max(...a.lines.map(lateBy)));
  el.innerHTML = orders.map((o) => {
    const ids = o.lines.map((l) => l.id).join(','), l0 = o.lines[0];
    let foot = '';
    if (mode === 'call') foot = `<a class="btn primary wide" href="${telLink(o.phone)}" data-a="dial">📞 Call ${esc(o.phone || '')}</a>
      <div class="row wrap"><button class="btn" data-a="deliver" data-ids="${ids}">✔ Confirmed — deliver</button><button class="btn" data-a="collect" data-ids="${ids}">✔ Will collect</button>
      <button class="btn" data-a="no_answer" data-ids="${ids}">No answer</button><button class="btn" data-a="cancelled" data-ids="${ids}">Customer cancelled</button></div>
      ${(l0.calls || []).length ? `<p class="muted small">${callsHtml(l0.calls)}</p>` : ''}`;
    if (mode === 'wait') foot = `<p class="muted small">Waiting for: ${esc([...new Set(lines.filter((x) => x.order_no === o.order_no && x.warehouse_id === o.warehouse_id && x.stage < 7 && ['open', 'short'].includes(x.status)).map((x) => `${x.item_name} (${waitInfo(x).label})`))].join(', ') || '—')}</p>`;
    if (mode === 'done') foot = `<p class="muted small">${callsHtml(l0.calls)}</p>`;
    return `<div class="ocard">${orderHead(o, mode === 'done' ? `<span class="chip ${l0.status === 'done' ? 'ok' : 'bad'}">${esc(CALL_RESULT[l0.call_result] || l0.close_reason || '')}</span>` : timeChip(l0))}${o.lines.map((l) => lineRow(l)).join('')}<div class="ofoot">${foot}</div></div>`;
  }).join('');
  $$('[data-a]', el).forEach((b) => (b.onclick = (e) => {
    const a = b.dataset.a;
    if (a === 'dial') { const c = b.closest('.ocard'); lightStart('calls', (c?.querySelector('.ohead')?.innerText || '').split('\n')[0].slice(0, 60)); return; }   // the phone app opens; result buttons record it
    e.preventDefault();
    const ids = b.dataset.ids.split(',').map(Number);
    const need = a === 'no_answer' || a === 'cancelled';
    const w = modal(`<h3>${esc(CALL_RESULT[a])}</h3>
      <label class="field"><span>Remark — what the customer said${need ? ' (compulsory)' : ' (optional)'}</span>
        <textarea id="rk" rows="3" placeholder="${need ? (a === 'no_answer' ? 'e.g. phone switched off, call after 6 pm' : 'e.g. bought from another shop') : 'e.g. deliver after 6 pm, call before coming'}"></textarea></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div>`);
    $('#rk', w).focus();
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const rk = $('#rk', w).value.trim();
      if (need && !rk) return toast('Write the remark', 'error');
      try { await call('ops_call', { p_ids: ids, p_result: a, p_remark: rk }); w.remove();
        toast(a === 'no_answer' ? 'Saved — call again later' : a === 'cancelled' ? 'Order closed — customer cancelled' : 'Done — customer confirmed'); reload(); lightEnd('calls', 'called'); }
      catch (err) { toast(err.message, 'error'); }
    };
  }));
  wireMore(el, lines, reload);
}

// receive details, asked right after the photo: invoice no, no. of medicines, amount, delivery by (+ cartons for stock bills)
const byOpts = (pre) => ['Distributor', 'Porter', ...ops.pilots.map((p) => `Delivery boy: ${p.name}`)].map((x) => opt(x, x, pre)).join('');
function billNoBox(pre, cartons, o = {}) {
  return new Promise((res) => {
    const w = modal(`<h3>Bill details</h3>
      <label class="field"><span>Invoice no (as printed on the bill)</span><input id="bn" value="${esc(pre)}" autocomplete="off"></label>
      <div class="pgrid"><label class="field"><span>No. of medicines on the bill</span><input id="bm" type="number" min="1" step="1" inputmode="numeric" value="${o.meds || ''}"></label>
      <label class="field"><span>Bill amount (₹)</span><input id="ba" type="number" min="1" step="0.01" inputmode="decimal"></label></div>
      <label class="field"><span>Delivery by</span><select id="bd">${byOpts(o.by || 'Distributor')}${o.by && !/^(Distributor|Porter|Delivery boy: )/.test(o.by) ? opt(o.by, o.by, o.by) : ''}</select></label>
      ${cartons ? '<label class="field"><span>Cartons / bags (optional)</span><input id="bc" type="number" min="0" step="1" inputmode="numeric"></label>' : ''}
      <p class="muted small">Invoice no, medicines and amount are checked with the Rio purchase file (GRN).</p>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save — received now</button></div>`);
    setTimeout(() => $('#bn', w)?.focus(), 50);
    w.onclick = (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') { w.remove(); return res(null); }
      if (x !== 'yes') return;
      const bill = $('#bn', w).value.trim(), meds = Math.round(Number($('#bm', w).value) || 0), amount = Number($('#ba', w).value) || 0;
      if (!bill.replace(/[^A-Za-z0-9]/g, '')) return toast('Type the invoice no from the bill', 'error');
      if (!(meds > 0)) return toast('Type the no. of medicines on the bill', 'error');
      if (!(amount > 0)) return toast('Type the bill amount', 'error');
      const c = cartons ? Math.round(Number($('#bc', w).value) || 0) : null;
      w.remove(); res({ bill, meds, amount, by: $('#bd', w).value, cartons: c });
    };
  });
}

// Start / End / Resume of bill upload and put away (one bill = one task; see work.js)
let WB = [];
export async function loadBills(area) { try { WB = await call('work_bills', { p_wh: area ? Number(area) : null }); } catch { WB = []; } return WB; }
function taskBtns(b, kind) {
  if (!b) return '<p class="muted small">Bill not found — press Refresh.</p>';
  const w = b.work && b.work.kind === kind ? b.work : null, name = kind === 'upload' ? 'bill upload' : 'put away';
  if (kind === 'putaway' && !b.upload_end) return `<p class="muted small">🔒 Put away opens after the bill upload has ended${b.draft_at && !b.approved_at ? ' (bill is on draft, waiting approval)' : ''}.</p>`;
  if (kind === 'upload' && b.draft_at && !b.approved_at && !w) return `<p class="small warn-text">📝 On draft since ${hm(b.draft_at)} — waiting for ${b.approval_from === 'ho' ? 'head office' : 'manager'} approval (${esc(b.draft_reason || '')}: ${esc(b.draft_note || '')})</p>
    ${b.approval_from === 'ho' || isBoss() ? `<button class="btn wide" data-hoa="${b.id}">✔ Approved by head office</button>` : ''}`;
  if (!w && kind === 'upload' && b.approved_at) return `<p class="small ok-text">✔ Approved by ${esc(b.approved_by || '')} ${hm(b.approved_at)}</p><button class="btn primary wide" data-ts="upload" data-b="${b.id}">▶ Start finishing upload</button>`;
  if (!w) return `<button class="btn primary wide" data-ts="${kind}" data-b="${b.id}">▶ Start ${name}</button>`;
  if (!w.mine) return `<p class="muted small">${esc(w.name)} is doing the ${name} (since ${hm(w.started_at)}${w.status === 'paused' ? ', paused' : ''})</p>`;
  if (w.status === 'paused') return `<button class="btn primary wide" data-tr="${w.id}">▶ Resume ${name}</button>`;
  return `<div class="row"><span class="chip ok">${name} running · ${dur(minsSince(w.started_at))}</span><button class="btn primary" data-te="${w.id}" data-k="${kind}" data-b="${b.id}">✔ End ${name}</button></div>`;
}
function wireTasks(el, reload) {
  $$('[data-hoa]', el).forEach((x) => (x.onclick = () => {
    const w = modal(`<h3>Approved by head office</h3><label class="field"><span>Who at head office approved?</span><input id="hon" autocomplete="off"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div>`);
    setTimeout(() => $('#hon', w)?.focus(), 50);
    w.onclick = async (e) => {
      const k = e.target.closest('[data-x]')?.dataset.x;
      if (e.target === w || k === 'no') return w.remove();
      if (k !== 'yes') return;
      const n = $('#hon', w).value.trim(); if (!n) return toast('Write who approved', 'error');
      try { await call('stock_approve', { p_bill: Number(x.dataset.hoa), p_source: 'ho', p_ho_name: n }); w.remove(); toast('Approved — now finish the upload'); reload(); }
      catch (err) { toast(err.message, 'error'); }
    };
  }));
  $$('[data-ts]', el).forEach((x) => (x.onclick = async () => { x.disabled = true; await startTask(x.dataset.ts, Number(x.dataset.b)); reload(); }));
  $$('[data-tr]', el).forEach((x) => (x.onclick = async () => {
    try { await call('work_resume', { p_id: Number(x.dataset.tr) }); toast('Resumed'); }
    catch (e) { toast(e.message.replace(/^BUSY:\d+:/, 'Finish first: '), 'error'); }
    window.dispatchEvent(new Event('work-changed')); reload();
  }));
  $$('[data-te]', el).forEach((x) => (x.onclick = async () => { await endTask({ id: Number(x.dataset.te), kind: x.dataset.k, bill_id: Number(x.dataset.b) }); reload(); }));
}
// receiving pauses the running task; afterwards it offers to resume
async function receiveFlow(inp, ask, save, reload) {
  const f = inp.files[0]; if (!f) return;
  const started = inp._st || new Date();
  const age = Math.max(0, Math.round((Date.now() - (f.lastModified || Date.now())) / 1000));
  const paused = await pauseForReceive();
  const got = await ask();
  if (!got) { inp.value = ''; await offerResume(paused); return; }
  const lab = inp.closest('label'); lab.classList.add('busy'); lab.firstChild.textContent = 'Saving… ';
  try {
    const [path, loc] = await Promise.all([uploadImage(f, 'whbills'), getLoc(5000)]);
    await save(got, path, age, loc, started.toISOString());
    toast(age > 300 ? '⚠ Received — but the photo was not taken just now (it is marked)' : 'Received');
  } catch (e) { toast(e.message, 'error'); }
  await offerResume(paused);
  reload();
}

// regular stock bills delivered by the distributor: expected → receive (photo + bill no) → put away
// part: 'recv' (expected + other distributor) · 'bill' (upload) · 'put' (put away + done today) · undefined = all
export async function stockList(el, area, reload, part, arrLines = []) {
  const [d] = await Promise.all([call('stock_store', { p_wh: area ? Number(area) : null }), loadBills(area)]);
  const mine = WB.filter((b) => b.kind === 'stock');
  const up = mine.filter((b) => !b.upload_end), put = mine.filter((b) => b.upload_end && !b.put_away_at), done = mine.filter((b) => b.put_away_at);
  const office = isOffice();
  const showArea = isOffice() || myAreas().length > 1;
  const card = (b, kind) => `<div class="ocard kreg"><div class="ohead"><div><span class="chip kind reg">🔵 Regular</span> <b>${esc(b.dist || '')}</b>${showArea ? ` <span class="chip small">🏷 ${esc(areaName(b.warehouse_id))}</span>` : ''} <span class="muted small">Bill ${esc(b.bill_no)} · ${esc(areaName(b.warehouse_id))}</span></div>
      <span class="chip">${dur(minsSince(kind === 'upload' ? b.received_at : b.upload_end))}</span></div>
      <div class="muted small" style="padding:0 12px">Received ${hm(b.received_at)} by ${esc(b.received_by || '')} · ${b.med_count || '?'} medicine(s)${b.amount ? ` · ₹${fmtNum(Math.round(b.amount))}` : ''}${b.delivery_by ? ` · ${esc(b.delivery_by)}` : ''}${b.orders ? ` · PO ${esc(b.orders)}` : ''}
        ${kind === 'putaway' ? ` · uploaded ${hm(b.upload_end)} by ${esc(b.upload_by || '')}` : ''}${b.photo_age > 300 ? ' · <span class="bad-text">⚠ old photo</span>' : ''}</div>
      <div class="ofoot">${taskBtns(b, kind)}</div></div>`;
  const P = (k) => !part || part === k;
  el.innerHTML = `${P('bill') ? `${part ? '' : `<h3 class="sub">Bill upload in Rio (${up.length})</h3>`}${up.map((b) => card(b, 'upload')).join('') || '<p class="empty">No regular bill waiting for upload.</p>'}` : ''}
    ${P('put') ? `${part ? '' : `<h3 class="sub">Put away (${put.length})</h3>`}${put.map((b) => card(b, 'putaway')).join('') || '<p class="empty">No regular bill to put away.</p>'}` : ''}
    ${P('recv') ? `    <div class="ocard"><div class="ohead"><b>🧾 Bill without an app order (any distributor)</b><span class="muted small">not in the list? type the full name — it gets added</span></div>
      <div class="ofoot"><input id="sod" list="sodl" placeholder="Distributor name"><datalist id="sodl">${ops.distributors.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>
        ${isOffice() || !ops.me.area ? `<select id="sow">${ops.warehouses.map((w) => opt(w.id, w.name, area)).join('')}</select>` : myAreas().length > 1 && !area ? `<select id="sow"><option value="">Which area?</option>${myAreas().map((a) => opt(a, areaName(a), '')).join('')}</select>` : ''}
        <label class="btn wide cam">📷 Receive bill — take photo<input type="file" accept="image/*" capture="environment" data-srcv="other" hidden></label></div></div>
    <h3 class="sub">Expected from distributors (${d.expected.length})</h3>
    ${d.expected.map((x) => `<div class="ocard"><div class="ohead"><div><b>${esc(x.dist || '')}</b> <span class="muted small">${esc(areaName(x.warehouse_id))}</span></div>
        ${x.due ? `<span class="chip ${Date.parse(x.due) < Date.now() ? 'bad' : ''}">${Date.parse(x.due) < Date.now() ? 'Late' : 'Due'} ${hm(x.due)}</span>` : ''}</div>
      <div class="muted small" style="padding:0 12px">${x.orders} order(s) · ${fmtNum(x.meds)} medicines · ordered ${hm(x.first_at)} by ${esc(x.by || '')}</div>
      <div class="ofoot"><label class="btn primary wide cam">📷 Receive bill — take photo<input type="file" accept="image/*" capture="environment" data-srcv="${x.distributor_id}" data-wh="${x.warehouse_id}" hidden></label></div></div>`).join('') || '<p class="empty">No open order waiting for delivery.</p>'}
` : ''}
    ${P('put') ? `<h3 class="sub">Put away today (${done.length})</h3>
    ${done.length ? `<div class="scroll"><table class="tbl compact"><tr><th>Distributor</th><th>Bill</th><th>Received</th><th>Upload</th><th>Put away</th></tr>
      ${done.map((b) => `<tr><td>${esc(b.dist || '')}</td><td>${esc(b.bill_no)}</td><td>${hm(b.received_at)} ${esc(b.received_by || '')}</td><td>${hm(b.upload_start)}–${hm(b.upload_end)} ${esc(b.upload_by || '')}</td><td>${hm(b.putaway_start)}–${hm(b.put_away_at)}</td></tr>`).join('')}</table></div>` : '<p class="muted small">None yet.</p>'}` : ''}`;
  wireTasks(el, reload);
  $$('label.cam', el).forEach((l) => (l.onclick = () => { const i = l.querySelector('input'); if (i) i._st = new Date(); }));
  $$('[data-srcv]', el).forEach((inp) => (inp.onchange = async () => {
    let dist = inp.dataset.srcv, wh = inp.dataset.wh;
    if (dist === 'other') {
      const typed = ($('#sod', el).value || '').trim(), n = typed.toLowerCase();
      let dd = ops.distributors.find((x) => x.name.toLowerCase() === n);
      if (!typed) { inp.value = ''; return toast('Type the distributor name first', 'error'); }
      if (!dd) {   // not in the list: add it (Admin confirms or merges it later)
        if (!(await confirmBox({ title: 'New distributor?', ok: 'Yes, add it', cancel: 'No, let me choose',
          html: `<p><b>${esc(typed)}</b> is not in the distributor list.</p><p class="small">Check the spelling on the bill. It will be added and Admin will check it.</p>` }))) { inp.value = ''; return; }
        try { const id = await call('ops_add_distributor', { p_name: typed }); dd = ops.distributors.find((x) => x.id === id) || { id, name: typed }; if (!ops.distributors.some((x) => x.id === id)) ops.distributors.push(dd); }
        catch (e) { inp.value = ''; return toast(e.message, 'error'); }
      }
      dist = dd.id; wh = $('#sow', el) ? $('#sow', el).value : (area || ops.me.area);
    }
    if (!wh) { inp.value = ''; return toast('Choose the area', 'error'); }
    // same distributor also has an arrangement (customer) order to receive: make sure this bill is not for that
    const arr = [...new Set(arrLines.filter((l) => String(l.warehouse_id) === String(wh) && (String(l.distributor_id) === String(dist) || (l.dist_name || '').toLowerCase() === distName(dist).toLowerCase())).map((l) => l.arr_no))];
    if (arr.length && !(await confirmBox({ title: 'Which order is this bill for?', ok: 'Regular order', cancel: 'Arrangement bill',
      html: `<p><b>${esc(distName(dist))}</b> also has an <b>arrangement (customer) order</b> waiting: <b>${esc(arr.join(', '))}</b>.</p><p>Is this bill for the <b>regular</b> stock order?</p><p class="muted small">If it is the arrangement bill, receive it under 🟣 Arrangement Order so the medicines go to the customers.</p>` }))) { inp.value = ''; return; }
    const meds = d.expected.find((x) => String(x.distributor_id) === String(dist) && String(x.warehouse_id) === String(wh))?.meds;
    receiveFlow(inp, () => billNoBox('', true, { meds, by: 'Distributor' }),
      (g, path, age, loc, st) => call('stock_receive', { p_wh: Number(wh), p_dist: Number(dist), p_bill: g.bill, p_photo: path, p_age: age, p_loc: loc, p_cartons: g.cartons,
        p_meds: g.meds, p_amount: g.amount, p_by: g.by, p_started: st }), reload);
  }));
  return { put: put.length };
}

// warehouse: one card per distributor bill (= one placed order)
async function billList(el, sel, mode, lines, reload) {
  if (mode !== 'recv') await loadBills(isOffice() || myAreas().length > 1 ? null : ops.me.area);
  const pri = (l) => (whStep(l).key === 'carry' ? 2 : l.o_wh_handover_at ? 0 : 1);   // handed over first, still on the way last
  const bills = [...groupBy(sel, 'place_id').values()].sort((a, b) => pri(a[0]) - pri(b[0]) || (mode === 'recv' ? (Date.parse(firstSched(a) || '2999-01-01') - Date.parse(firstSched(b) || '2999-01-01')) : 0) || lateBy(b[0]) - lateBy(a[0]) || Date.parse(whStep(a[0]).from || 0) - Date.parse(whStep(b[0]).from || 0));
  el.innerHTML = bills.map((ls) => {
    const l0 = ls[0], st = whStep(l0);
    const from = l0.delivery === 'direct' ? '<span class="chip">Distributor direct</span>'
      : st.key === 'carry' && l0.pk_porter_at ? `🚚 Coming by porter <b>${esc(l0.porter || '')}</b> <a href="${telLink(l0.pk_porter_phone)}">${esc(l0.pk_porter_phone || '')}</a>${l0.pk_porter_booking ? ` · booking ${esc(l0.pk_porter_booking)}` : ''} · given by ${esc(l0.pk_porter_by || '')} ${hm(l0.pk_porter_at)}`
      : st.key === 'carry' ? `On the way with <b>${esc(l0.carrier_name || l0.pilot_name || l0.porter || '')}</b> (picked ${hm(l0.pk_picked_at)})`
      : `Brought by <b>${esc(l0.o_wh_handover_by || l0.carrier_name || l0.porter || '')}</b>${l0.pk_picked_by && l0.pk_picked_by !== (l0.o_wh_handover_by || l0.carrier_name) ? ` (picked by ${esc(l0.pk_picked_by)})` : ''}${l0.o_wh_handover_at ? ` · handed ${hm(l0.o_wh_handover_at)}` : ''}`;
    const got = (l) => (l.pickup_short ? ` <span class="chip warn small">got ${fmtNum(l.picked_qty)} of ${fmtNum(Number(l.qty) + Number(l.pickup_short))}</span>` : '');
    let foot = '';
    if (mode === 'recv') foot = `${notRecvNote(l0)}<label class="btn primary wide cam">📷 Receive — take photo of the bill<input type="file" accept="image/*" capture="environment" data-rcv="${l0.place_id}" hidden></label>${(l0.o_wh_handover_at || l0.pk_porter_at) && l0.delivery !== 'direct' ? `<button class="btn wide nrbtn" data-nr="${l0.place_id}">❌ Not received</button>` : ''}`;
    const wb = WB.find((b) => String(b.ops_order_id) === String(l0.place_id));
    if (mode === 'bill') foot = `<div class="muted small">Received ${hm(l0.o_wh_received_at)} by ${esc(l0.o_wh_received_by || '')}${wb ? ` · ${wb.med_count || '?'} medicine(s)${wb.amount ? ` · ₹${fmtNum(Math.round(wb.amount))}` : ''}` : ''} ${l0.o_wh_bill_path ? `· <a href="#" data-ph="${esc(l0.o_wh_bill_path)}">see bill photo</a>` : ''}</div>${taskBtns(wb, 'upload')}`;
    if (mode === 'put') foot = `<div class="muted small">Bill uploaded ${hm(l0.o_bill_entered_at)}</div>${taskBtns(wb, 'putaway')}`;
    return `<div class="ocard karr"><div class="ohead"><div><span class="chip kind arr">🟣 Arrangement</span> <b>${esc(l0.arr_no || '')}</b> <span class="muted small">${esc(l0.dist_name || '')}${l0.invoice_no ? ` · Inv ${esc(l0.invoice_no)}` : ''} · ${esc(areaName(l0.warehouse_id))}</span></div>${wChip(l0)}</div>
      <div class="muted small" style="padding:0 12px">${from}${schedTxt(ls)}${mode !== 'recv' ? ' · <b class="arr-text">customer order — keep separate</b>' : ''}</div>
      ${ls.map((l) => lineRow(l, `<span class="muted small">#${esc(l.order_no)} ${esc(l.customer || '')}</span>${got(l)}`)).join('')}
      <div class="ofoot">${foot}</div></div>`;
  }).join('');
  const byPlace = (id) => sel.filter((l) => String(l.place_id) === String(id));
  $$('[data-nr]', el).forEach((b) => (b.onclick = () => {
    const l0 = byPlace(b.dataset.nr)[0] || {};
    const w = modal(`<h3>❌ Not received — ${esc(l0.arr_no || '')}</h3>
      <p class="small">${l0.pk_porter_at && !l0.o_wh_handover_at ? `Given to porter ${esc(l0.porter || '')} at ${hm(l0.pk_porter_at)}.` : `${esc(l0.o_wh_handover_by || 'The delivery boy')} tapped "Handed to warehouse" at ${hm(l0.o_wh_handover_at)}.`} What happened?</p>
      ${['Nothing came', 'Bag came without bill', 'Wrong bag / other area', 'Other'].map((r, i) => `<label class="check"><input type="radio" name="nrr" value="${r}" ${i ? '' : 'checked'}> ${r}</label>`).join('')}
      <label class="field"><span>Note</span><input id="nrn" placeholder="e.g. he left the bag at the shop counter"></label>
      <p class="muted small">It goes back to the delivery boy, and the purchase team is told at once.</p>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save — not received</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const r = $('input[name=nrr]:checked', w)?.value, n = $('#nrn', w).value.trim();
      if (r === 'Other' && !n) return toast('Write what happened', 'error');
      try { await call('ops_wh_not_received', { p_order: Number(b.dataset.nr), p_reason: r, p_note: n }); w.remove(); toast('Saved — sent back to the delivery boy, purchase team told'); reload(); }
      catch (err) { toast(err.message, 'error'); }
    };
  }));
  $$('label.cam', el).forEach((l) => (l.onclick = () => { const i = l.querySelector('input'); if (i) i._st = new Date(); }));
  $$('[data-rcv]', el).forEach((inp) => (inp.onchange = () => {
    const ls = byPlace(inp.dataset.rcv), l0 = ls[0] || {};
    const by = l0.delivery === 'direct' ? 'Distributor' : l0.delivery === 'porter' ? 'Porter' : `Delivery boy: ${l0.o_wh_handover_by || l0.carrier_name || l0.pilot_name || ''}`;
    receiveFlow(inp, () => billNoBox(l0.invoice_no || '', false, { meds: ls.length, by }),
      (g, path, age, loc, st) => call('ops_wh_receive', { p_order: Number(inp.dataset.rcv), p_photo: path, p_age: age, p_loc: loc, p_bill: g.bill, p_meds: g.meds, p_amount: g.amount, p_by: g.by, p_started: st }), reload);
  }));
  $$('[data-ph]', el).forEach((a) => (a.onclick = async (e) => { e.preventDefault(); const u = await fileUrl(a.dataset.ph); if (u) window.open(u, '_blank'); else toast('Photo not found', 'error'); }));
  $$('[data-ok]', el).forEach((b) => (b.onclick = async () => {
    try { await call('ops_bill_entered', { p_order: Number(b.dataset.ok), p_wrong: [], p_note: '' }); toast('Bill entered — now put away'); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-wrong]', el).forEach((b) => (b.onclick = () => {
    const opts = byPlace(b.dataset.wrong);
    const w = modal(`<h3>Which medicine is short, wrong or missing?</h3>
      <p class="muted small">Tick it and write <b>how many came</b> (0 = none). Only the missing part goes back to the purchase team.</p>
      ${opts.map((l) => `<div class="oline wrongl"><label class="check"><input type="checkbox" value="${l.id}"> ${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')} · ordered ${fmtNum(l.qty)}</span></label>
        <label class="small gotq">Came <input type="number" min="0" max="${Number(l.qty) || ''}" step="1" class="gq" data-id="${l.id}" value="0" style="width:64px"> of ${fmtNum(l.qty)}</label></div>`).join('')}
      <label class="field"><span>What is wrong</span><input id="wn" placeholder="e.g. 1 strip short, not in the bag, 10 Tablet instead of 15, broken strip"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const bad = $$('input[type=checkbox]:checked', w).map((i) => Number(i.value));
      if (!bad.length) return toast('Tick the short / wrong medicine', 'error');
      if (!$('#wn', w).value.trim()) return toast('Write what is wrong', 'error');
      const got = {};
      for (const id of bad) {
        const q = Number($(`.gq[data-id="${id}"]`, w).value || 0), l = opts.find((o) => o.id === id);
        if (q < 0 || (l && Number(l.qty) && q >= Number(l.qty))) return toast(`${l?.item_name || 'Medicine'}: "came" must be less than ordered (${fmtNum(l?.qty)})`, 'error');
        got[id] = q;
      }
      try { await call('ops_bill_entered', { p_order: Number(b.dataset.wrong), p_wrong: bad, p_note: $('#wn', w).value, p_got: got }); w.remove(); toast('Saved — the missing part is back with the purchase team'); reload(); }
      catch (err) { toast(err.message, 'error'); }
    };
  }));
  wireTasks(el, reload);
  wireMore(el, lines, reload);
}

// delivery boy at the distributor: send the bill for check → wait → picked up
function billStep(l0, id) {
  if (!l0.o_billchk_at) return `<button class="btn primary" data-bs="${id}">📷 Send bill for check</button>`;
  if (!l0.o_check_result) {
    const m = minsSince(l0.o_billchk_at), left = Math.ceil(target('billcheck') - m);
    return `<div class="note warn small bcwait">⏳ <b>Waiting for purchase check…</b> (${dur(m)}) — please wait at the distributor${left > 0 ? ` · you can leave without check in ${left} min` : ''}</div>
      ${left <= 0 ? `<button class="btn" data-pkn="${id}">Leave without check</button>` : ''}<button class="btn ghost small" data-rfp="1">Refresh</button>`;
  }
  const g = l0.o_billchk_got || {};
  return `<div class="note ${l0.o_check_result === 'short' ? 'warn' : 'ok'} small">${l0.o_check_result === 'short' ? '⚠ <b>Take it — some medicines bounced</b>' : l0.o_check_result === 'ok' ? `✔ <b>Checked by ${esc(l0.o_crosscheck_by || 'purchase')} — you can leave</b>` : 'Not checked — leaving after the wait'}</div>
    <button class="btn primary" data-pkc="${id}">✔ Picked up — going on</button>`;
}

// ---------- pickups (one short line per arrangement no; tap to open) ----------
const openPk = new Set();
const GIVE_BACK = ['Not on duty', 'Urgent leave', 'Distributor closed', 'Other'];
const pkChip = (l0) => {
  if (l0.pick_from && Date.parse(l0.pick_from) > Date.now()) return `<span class="chip">Morning · from ${hm(l0.pick_from)}</span>`;
  const late = lateBy(l0), m = minsSince(l0.assigned_at);
  return `<span class="chip ${late > 0 ? 'bad' : m < 15 ? 'warn' : 'ok'}">${late > 0 ? `Late ${dur(late)}` : m < 15 ? 'New' : dur(m)}</span>`;
};
const groupBy = (ls, k) => { const m = new Map(); ls.forEach((l) => { if (!m.has(l[k])) m.set(l[k], []); m.get(l[k]).push(l); }); return m; };
const pilotOpts = (except) => ops.pilots.filter((p) => String(p.id) !== String(except || '')).map((p) => opt(p.id, p.name)).join('');

function modal(html) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(wrap);
  return wrap;
}

// "to pick up" list — office (all, with change / reassign) or one delivery boy (his own, with give back)
export function pickupList(el, lines, reload, { office = false } = {}) {
  const sel = lines.filter((l) => l.status === 'open' && l.stage === 5 && l.pickup_id && (office || String(l.pilot_id) === String(ops.me.id)));
  if (!sel.length) { el.innerHTML = `<p class="empty">${office ? 'No pickups waiting.' : 'Nothing to pick up right now.'}</p>`; return; }
  const groups = groupBy(sel, 'pickup_id');
  const nobody = (l0) => !l0.pilot_id && !l0.porter;
  const pk = [...groups.entries()].sort((a, b) => (nobody(b[1][0]) - nobody(a[1][0])) || (Date.parse(a[1][0].assigned_at) - Date.parse(b[1][0].assigned_at)));
  el.innerHTML = pk.map(([id, ls]) => {
    const l0 = ls[0], open = openPk.has(id), none = nobody(l0);
    const waiting = none && l0.pk_open_at && !l0.given_back_at;   // left open for the delivery boys
    const late = waiting && minsSince(l0.pk_open_at) >= target('take_wait');
    const who = waiting ? `<span class="chip ${late ? 'bad' : 'warn'}">Waiting for a delivery boy · ${dur(minsSince(l0.pk_open_at))}</span>`
      : none ? `<span class="chip bad">No delivery boy — reassign</span>` : esc(l0.pilot_name || (l0.porter ? `Porter: ${l0.porter}` : ''));
    return `<div class="pkrow ${lateBy(l0) > 0 || (none && (!waiting || late)) ? 'late' : ''} ${open ? 'open' : ''}">
      <div class="pkhead" data-tog="${id}"><b>${esc(l0.arr_no || `Pickup ${id}`)}</b>
        <span class="muted small">${esc(l0.dist_name || distName(l0.distributor_id) || '')} · ${ls.length} med${ls.length > 1 ? 's' : ''}${office ? ` · ${who}` : ''}</span>
        ${l0.o_reached_at ? `<span class="chip info">At distributor ${dur(minsSince(l0.o_reached_at))}</span>` : pkChip(l0)}<span class="caret">${open ? '▾' : '›'}</span></div>
      ${office && none && l0.given_back_at ? `<div class="muted small" style="padding:0 12px 8px">Given back by ${esc(l0.given_back_by || '')} ${hm(l0.given_back_at)}${l0.give_back_reason ? ` — ${esc(l0.give_back_reason)}` : ''}</div>` : ''}
      ${open ? `<div class="pkbody"><div class="muted small">${l0.invoice_no ? `Invoice <b>${esc(l0.invoice_no)}</b> · ` : ''}for ${esc(areaName(l0.warehouse_id))} · given ${hm(l0.assigned_at)}</div>
        ${ls.map((l) => lineRow(l, `<span class="muted small">#${esc(l.order_no)}</span>`)).join('')}
        ${office && (l0.pk_log || []).length ? `<div class="muted small">${l0.pk_log.map((g) => `${hm(g.at)} ${esc(g.action)}${g.from ? ` from ${esc(g.from)}` : ''}${g.to ? ` to ${esc(g.to)}` : ''}${g.note ? ` (${esc(g.note)})` : ''} — ${esc(g.by || '')}`).join('<br>')}</div>` : ''}
        ${l0.o_reached_at ? `<div class="note small">📍 Reached ${hm(l0.o_reached_at)} · waiting ${dur(minsSince(l0.o_reached_at))}</div>` : ''}
        <div class="ofoot row wrap">${office ? `<button class="btn" data-re="${id}">${waiting ? 'Assign someone' : none ? 'Reassign' : 'Change delivery boy'}</button>`
          : `<button class="btn" data-gb="${id}">Can't pick up — give back</button>`}
          ${none ? '' : !l0.o_reached_at && !office ? `<button class="btn primary" data-rch="${id}">📍 Reached distributor</button>` : office ? `${!l0.o_reached_at ? `<button class="btn" data-rch="${id}">📍 Mark reached (for him)</button>` : ''}${l0.o_billchk_at && !l0.o_check_result ? `<button class="btn" data-bcp="${l0.place_id}">🧾 Check bill</button>` : ''}<button class="btn primary" data-pk="${id}">Picked up (for him)</button>` : billStep(l0, id)}</div></div>` : ''}
    </div>`;
  }).join('');
  $$('[data-tog]', el).forEach((h) => (h.onclick = () => { const id = Number(h.dataset.tog); openPk.has(id) ? openPk.delete(id) : openPk.add(id); pickupList(el, lines, reload, { office }); }));
  $$('[data-rch]', el).forEach((b) => (b.onclick = async () => {
    b.disabled = true; b.textContent = 'Saving…';
    try { await call('ops_reached', { p_pickup: Number(b.dataset.rch), p_loc: await getLoc() }); toast(office ? 'Marked reached (by office)' : 'Reached — tap "Picked up" when you get the medicines'); reload(); }
    catch (e) { geoFail(e); b.disabled = false; b.textContent = office ? '📍 Mark reached (for him)' : '📍 Reached distributor'; }
  }));
  $$('[data-pk]', el).forEach((b) => (b.onclick = () => pickedDialog(groups.get(Number(b.dataset.pk)), Number(b.dataset.pk), reload, office)));
  $$('[data-bcp]', el).forEach((b) => (b.onclick = () => billCheckBox(lines.filter((l) => String(l.place_id) === b.dataset.bcp && l.status !== 'cancelled'), reload)));
  $$('[data-rfp]', el).forEach((b) => (b.onclick = () => reload()));
  $$('[data-bs]', el).forEach((b) => (b.onclick = () => sendBillDialog(groups.get(Number(b.dataset.bs)), Number(b.dataset.bs), reload)));
  // checked (or waited long enough): pick up with the checked quantities and the bill photo already sent
  $$('[data-pkc], [data-pkn]', el).forEach((b) => (b.onclick = async () => {
    const id = Number(b.dataset.pkc || b.dataset.pkn); b.disabled = true;
    try { const loc = await getLoc(); await call('ops_picked', { p_pickup: id, p_got: {}, p_bill: null, p_loc: loc }); toast('Picked up'); whatNext(reload, loc); }
    catch (e) { b.disabled = false; const m = String(e.message || ''); if (m.includes('BILL_WAIT|')) toast(`Wait for the purchase check — ${m.split('BILL_WAIT|')[1]} min more`, 'error'); else geoFail(e); }
  }));
  $$('[data-gb]', el).forEach((b) => (b.onclick = () => {
    const w = modal(`<h3>Can't pick up?</h3><p class="small">It goes back to <b>New pickups</b> for the other delivery boys to take, and the office sees it.</p>
      <label class="field"><span>Reason</span><select id="gr"><option value="">Choose…</option>${GIVE_BACK.map((r) => opt(r, r)).join('')}</select></label>
      <label class="field"><span>Note (optional)</span><input id="gn"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Give back</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const r = $('#gr', w).value; if (!r) return toast('Choose the reason', 'error');
      const reason = r + ($('#gn', w).value.trim() ? ` — ${$('#gn', w).value.trim()}` : '');
      try {
        await call('ops_give_back', { p_pickup: Number(b.dataset.gb), p_reason: reason }); w.remove(); toast('Given back — the other delivery boys can take it now');
        // tell the manager on WhatsApp too (choose the contact in WhatsApp)
        const g = groups.get(Number(b.dataset.gb)) || [], l0 = g[0] || {};
        const msg = `⚠ Pickup given back — please reassign\n${l0.arr_no || ''} · ${l0.dist_name || distName(l0.distributor_id) || ''} · ${areaName(l0.warehouse_id)}\n${g.map((l) => `• ${l.item_name} ×${fmtNum(l.qty)}`).join('\n')}\nReason: ${reason}\n— ${ops.me.name}`;
        const m2 = modal(`<h3>Given back ✔</h3><p class="small">The purchase team can see it now. Tell the manager on WhatsApp too?</p>
          <a class="btn primary wide" target="_blank" rel="noopener" href="${waLink('', msg)}" data-x="no">📲 Send on WhatsApp</a>
          <div class="modal-actions"><button class="btn ghost" data-x="no">Not now</button></div>`);
        m2.onclick = (e2) => { if (e2.target === m2 || e2.target.closest('[data-x]')) setTimeout(() => m2.remove(), 50); };
        reload();
      }
      catch (err) { toast(err.message, 'error'); }
    };
  }));
  $$('[data-re]', el).forEach((b) => (b.onclick = () => {
    const pid = Number(b.dataset.re), l0 = groups.get(pid)[0];
    const w = modal(`<h3>${esc(l0.arr_no || '')} — delivery boy</h3>
      <label class="field"><span>Delivery boy</span><select id="rp"><option value="">— Porter —</option>${pilotOpts(l0.pilot_id)}</select></label>
      <label class="field"><span>Or porter (name / booking)</span><input id="rq"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      try {
        const r = await call('ops_reassign', { p_pickup: pid, p_pilot: $('#rp', w).value || null, p_porter: $('#rq', w).value });
        w.remove(); reload();
        if (r?.order_id) notifyOrders([r.order_id], { moved: true });
      } catch (err) { toast(err.message, 'error'); }
    };
  }));
  wireMore(el, lines, reload);
}

// medicines picked up and being carried to the warehouse (stage 6, not yet checked)
function carryList(el, lines, reload, { office = false } = {}) {
  const sel = lines.filter((l) => l.status === 'open' && l.stage === 6 && l.pickup_id && l.carrier_id && !l.o_wh_received_at && (office || String(l.carrier_id) === String(ops.me.id)));
  if (!sel.length) { el.innerHTML = `<p class="muted small">${office ? 'Nobody is carrying medicines right now.' : 'You are not carrying anything.'}</p>`; return; }
  const groups = groupBy(sel, 'pickup_id');
  const byCarrier = groupBy([...groups.values()].map((ls) => ls[0]), 'carrier_id');
  const billRow = (l0) => `<label class="oline"><input type="checkbox" class="hc" value="${l0.pickup_id}" ${l0.handover_to || l0.o_wh_handover_at ? 'disabled' : 'checked'}>
        <div class="oname"><b>${esc(l0.arr_no || '')}</b> <span class="muted small">${esc(l0.dist_name || '')} · ${groups.get(l0.pickup_id).length} med(s) · picked ${hm(l0.pk_picked_at)}${l0.pk_picked_by && l0.pk_picked_by !== l0.carrier_name ? ` by ${esc(l0.pk_picked_by)}` : ''}</span>
          ${l0.handover_to ? `<div class="chip warn small">Waiting for ${esc(l0.handover_name)} to accept</div> <button class="btn ghost small" data-hx="${l0.pickup_id}">Cancel</button>` : ''}
          ${l0.handover_refused ? `<div class="chip bad small">${esc(l0.handover_refused)}</div>` : ''}
          ${l0.o_wh_handover_at ? `<div class="chip ok small">Given to warehouse ${hm(l0.o_wh_handover_at)} — waiting for them to tap Received</div>` : ''}
          ${notRecvNote(l0)}${notRecvNote(l0) && !office ? '<div class="small bad-text">Hand it over again, or call the office.</div>' : ''}</div></label>`;
  // bills grouped by the warehouse they belong to — one "Handed to <warehouse>" button each
  el.innerHTML = [...byCarrier.entries()].map(([cid, firsts]) => `<div class="ocard carry">
      ${office ? `<div class="ohead"><b>${esc(firsts[0].carrier_name || '')}</b><span class="muted small">carrying ${firsts.length} pickup(s)</span></div>` : ''}
      ${[...groupBy(firsts, 'warehouse_id').entries()].map(([wh, fs]) => `<div class="whgrp"><div class="whhead">🏬 <b>${esc(areaName(wh))} warehouse</b> <span class="muted small">${fs.length} bill(s)</span></div>
        ${fs.map(billRow).join('')}
        <div class="row"><button class="btn primary small" data-wh="${cid}" data-whw="${wh}">🏬 Handed to ${esc(areaName(wh))} warehouse</button></div></div>`).join('')}
      <div class="ofoot row wrap"><select class="hto"><option value="">Hand over to…</option>${pilotOpts(cid)}</select>
        <button class="btn" data-ho="${cid}">🤝 Hand over ticked</button>
        <button class="btn" data-po="${cid}">🚚 Give ticked to porter</button></div></div>`).join('');
  $$('[data-wh]', el).forEach((b) => (b.onclick = async () => {
    const ids = $$('.hc:checked', b.closest('.whgrp') || b.closest('.ocard')).map((c) => Number(c.value));
    if (!ids.length) return toast('Tick the bills you gave to this warehouse', 'error');
    b.disabled = true; b.textContent = 'Saving…';
    try { await call('ops_wh_handover', { p_pickups: ids, p_loc: await getLoc() }); toast('Saved — the warehouse must tap Received');
      if (!office) { try { await call('ops_pilot_set', { p_state: 'free', p_pickup: null, p_loc: null }); } catch { /* not a delivery boy */ } } reload(); }
    catch (e) { geoFail(e); b.disabled = false; b.textContent = '🏬 Handed to warehouse'; }
  }));
  $$('[data-po]', el).forEach((b) => (b.onclick = () => {
    const ids = $$('.hc:checked', b.closest('.ocard')).map((c) => Number(c.value));
    if (!ids.length) return toast('Tick the bills to give to the porter', 'error');
    const w = modal(`<h3>🚚 Give ${ids.length} bill(s) to porter</h3>
      <label class="field"><span>Porter's name</span><input id="pn1" placeholder="e.g. Ramesh"></label>
      <label class="field"><span>Porter's phone</span><input id="pp1" inputmode="tel" placeholder="10-digit mobile"></label>
      <label class="field"><span>Booking no (Porter / Rapido app, if any)</span><input id="pb1"></label>
      <label class="field"><span>Photo of the hand-over (optional)</span><input type="file" id="pf1" accept="image/*" capture="environment"></label>
      <p class="muted small">The bills leave your list. The warehouse sees "Coming by porter" and receives them.</p>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Give to porter</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const name = $('#pn1', w).value.trim(), ph = $('#pp1', w).value.replace(/\D/g, '');
      if (!name) return toast("Write the porter's name", 'error');
      if (ph.length < 10) return toast("Write the porter's 10-digit phone", 'error');
      const btn = ev.target; btn.disabled = true; btn.textContent = 'Saving…';
      try {
        const f = $('#pf1', w).files[0], photo = f ? await uploadImage(f, 'bills') : null;
        const n = await call('ops_give_to_porter', { p_pickups: ids, p_name: name, p_phone: ph, p_booking: $('#pb1', w).value, p_photo: photo });
        w.remove(); toast(`${n} bill(s) given to porter ${name}`);
        if (!office) { try { await call('ops_pilot_set', { p_state: 'free', p_pickup: null, p_loc: null }); } catch { /* ignore */ } }
        reload();
      } catch (err) { toast(err.message, 'error'); btn.disabled = false; btn.textContent = 'Give to porter'; }
    };
  }));
  $$('[data-ho]', el).forEach((b) => (b.onclick = async () => {
    const card = b.closest('.ocard'), to = $('.hto', card).value;
    const ids = $$('.hc:checked', card).map((c) => Number(c.value));
    if (!to) return toast('Choose the delivery boy', 'error');
    if (!ids.length) return toast('Tick the pickups to hand over', 'error');
    try { await call('ops_handover', { p_pickups: ids, p_to: to }); toast('Asked — they must tap "Received"'); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-hx]', el).forEach((b) => (b.onclick = async (e) => { e.preventDefault(); try { await call('ops_handover_cancel', { p_pickups: [Number(b.dataset.hx)] }); reload(); } catch (err) { toast(err.message, 'error'); } }));
}

// someone is handing me medicines → Received / Not received
function incomingList(el, lines, reload) {
  const sel = lines.filter((l) => l.status === 'open' && l.stage === 6 && l.handover_to && String(l.handover_to) === String(ops.me.id));
  if (!sel.length) { el.innerHTML = ''; return; }
  const groups = groupBy(sel, 'pickup_id');
  const byFrom = groupBy([...groups.values()].map((ls) => ls[0]), 'carrier_id');
  el.innerHTML = [...byFrom.values()].map((firsts) => {
    const ids = firsts.map((l) => l.pickup_id).join(','), meds = firsts.reduce((t, l) => t + groups.get(l.pickup_id).length, 0);
    return `<div class="note warn incoming">🔔 <b>${esc(firsts[0].carrier_name || 'Someone')} is handing you ${firsts.length} pickup(s)</b>
      <div class="small">${firsts.map((l) => esc(l.arr_no || '')).join(' · ')} — ${meds} medicine(s) → ${esc(areaName(firsts[0].warehouse_id))} warehouse${firsts[0].handover_by && firsts[0].handover_by !== firsts[0].carrier_name ? ` (asked by ${esc(firsts[0].handover_by)})` : ''}</div>
      <div class="row" style="margin-top:6px"><button class="btn" data-hn="${ids}">Not received</button><button class="btn primary" data-hy="${ids}">✔ Received</button></div></div>`;
  }).join('');
  const ans = async (ids, ok) => { try { await call('ops_handover_answer', { p_pickups: ids.split(',').map(Number), p_ok: ok }); toast(ok ? 'Received — take them to the warehouse' : 'Saved — they stay with the sender'); reload(); } catch (e) { toast(e.message, 'error'); } };
  $$('[data-hy]', el).forEach((b) => (b.onclick = () => ans(b.dataset.hy, true)));
  $$('[data-hn]', el).forEach((b) => (b.onclick = () => ans(b.dataset.hn, false)));
}

function sendBillDialog(ls, pickupId, reload) {
  const w = modal(`<h3>📷 Send bill for check — ${esc(ls[0].dist_name || '')}</h3>
    <p class="muted small">Write how many you got of each (0 = not given) and take a photo of the bill. The purchase team checks it; wait at the distributor.</p>
    ${ls.map((l) => `<div class="oline"><div class="oname">${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')} · ordered ${fmtNum(l.qty)}</span></div>
      <input type="number" min="0" step="1" class="got" data-id="${l.id}" value="${Number(l.qty) || 1}" style="width:70px"></div>`).join('')}
    <label class="field"><span>Bill photo <b>(compulsory)</b></span><input type="file" id="sbp" accept="image/*" capture="environment"></label>
    <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Send for check</button></div>`);
  w.onclick = async (ev) => {
    const x = ev.target.closest('[data-x]')?.dataset.x;
    if (ev.target === w || x === 'no') return w.remove();
    if (x !== 'yes') return;
    const f = $('#sbp', w).files[0]; if (!f) return toast('Take a photo of the bill first', 'error');
    const btn = ev.target; btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const [photo, loc] = await Promise.all([uploadImage(f, 'bills'), getLoc()]);
      const got = Object.fromEntries($$('.got', w).map((i) => [i.dataset.id, i.value === '' ? null : Number(i.value)]));
      await call('ops_bill_check_send', { p_pickup: pickupId, p_got: got, p_photo: photo, p_loc: loc });
      w.remove(); toast('Sent — wait for the purchase check'); reload();
    } catch (e) { geoFail(e); btn.disabled = false; btn.textContent = 'Send for check'; }
  };
}

function pickedDialog(ls, pickupId, reload, office = false) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal"><h3>Picked up from ${esc(ls[0].dist_name || 'distributor')}</h3>
    <p class="muted small">How many did you get? Change the number if the distributor gave less (0 = not given).</p>
    ${ls.map((l) => `<div class="oline"><div class="oname">${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')}</span></div>
      <input type="number" min="0" step="1" class="got" data-id="${l.id}" value="${Number(l.qty) || 1}" style="width:70px"></div>`).join('')}
    <p class="muted small">Less than ordered? The rest goes back to the purchase team at once to order from another distributor.</p>
    <label class="field"><span>Bill photo ${office ? '(optional when marking for him)' : '<b>(compulsory)</b>'}</span><input type="file" id="bill" accept="image/*" capture="environment"></label>
    <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Done — picked up</button></div></div>`;
  document.body.appendChild(wrap);
  wrap.onclick = async (ev) => {
    const x = ev.target.closest('[data-x]')?.dataset.x;
    if (ev.target === wrap || x === 'no') return wrap.remove();
    if (x !== 'yes') return;
    const f = $('#bill', wrap).files[0];
    if (!f && !office) return toast('Take a photo of the bill first', 'error');
    const btn = ev.target; btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const [bill, loc] = await Promise.all([f ? uploadImage(f, 'bills') : null, getLoc()]);
      const got = Object.fromEntries($$('.got', wrap).map((i) => [i.dataset.id, i.value === '' ? null : Number(i.value)]));
      await call('ops_picked', { p_pickup: pickupId, p_got: got, p_bill: bill, p_loc: loc });
      wrap.remove(); toast('Picked up');
      if (office) reload(); else whatNext(reload, loc);
    } catch (err) { geoFail(err); btn.disabled = false; btn.textContent = 'Done — picked up'; }
  };
}

// after a pickup (or any time): next pickup (nearest first) / go to warehouse / wait for more orders
const kmTxt = (m) => (m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);
export async function whatNext(reload, loc0 = null) {
  const loc = loc0 || await getLoc();
  let next = [], me = {};
  try { [next, me] = await Promise.all([call('ops_my_next', { p_loc: loc }), call('ops_pilot_board').then((r) => (r || [])[0] || {})]); } catch { /* still offer warehouse / wait */ }
  const w = modal(`<h3>What next?</h3>
    ${(next || []).map((x, i) => `<label class="check wn"><input type="radio" name="wn" value="next:${x.pickup_id}" ${i ? '' : 'checked'}> → <b>${esc(x.dist_name || '')}</b>${x.dist_m != null ? ` <span class="chip small">${kmTxt(x.dist_m)}</span>` : ''} <span class="muted small">${esc(x.arr_no || '')} · ${x.meds} med(s)</span></label>`).join('')}
    <label class="check wn"><input type="radio" name="wn" value="warehouse" ${(next || []).length ? '' : 'checked'}> 🏬 <b>Go to warehouse</b>${(me.carry_wh || []).length ? ` <span class="muted small">${me.carry_wh.map((x) => `${esc(areaName(x.wh))} (${x.n})`).join(', ')}</span>` : me.carrying ? ` <span class="muted small">carrying ${me.carrying} bill(s)</span>` : ''}</label>
    <label class="check wn"><input type="radio" name="wn" value="wait"> ⏳ <b>Wait here for more orders</b> <span class="muted small">up to ${target('pilot_wait')} min</span></label>
    <div class="modal-actions"><button class="btn primary" data-x="yes">OK</button></div>`);
  w.onclick = async (ev) => {
    if (!ev.target.closest('[data-x]')) return;
    const v = $('input[name=wn]:checked', w)?.value || 'warehouse', [st, pk] = v.split(':');
    if (st === 'warehouse' && (next || []).length && !(await confirmBox({ title: 'Pickups still left', ok: 'Go to warehouse anyway', cancel: 'Go back',
      html: `<p>You still have <b>${next.length}</b> pickup(s): ${next.map((x) => `<b>${esc(x.dist_name || '')}</b>`).join(', ')}.</p><p>Go to the warehouse anyway?</p>` }))) return;
    try { await call('ops_pilot_set', { p_state: st, p_pickup: pk ? Number(pk) : null, p_loc: loc }); } catch (e) { toast(e.message, 'error'); }
    w.remove(); if (st === 'next') openPk.add(Number(pk)); reload();
  };
}
const STATE_TXT = { next: (r) => `→ going to <b>${esc(r.dist || 'next distributor')}</b>`, warehouse: () => '🏬 going to warehouse', wait: () => '⏳ waiting for more orders', free: () => 'free' };
// the delivery boy's own status line (top of My pickups)
async function myStatus(box, reload) {
  let r = {}; try { r = ((await call('ops_pilot_board')) || [])[0] || {}; } catch { return; }
  const waitM = r.state === 'wait' ? minsSince(r.at) : 0, over = waitM >= target('pilot_wait');
  box.innerHTML = r.callback_at ? `<div class="note error pstat">🔙 <b>${esc(r.callback_by || 'Office')} asks you to come back to the warehouse</b> (${hm(r.callback_at)})
      <div class="row"><button class="btn primary small" data-ps="warehouse">OK — going to warehouse</button></div></div>`
    : r.state === 'wait' ? `<div class="note ${over ? 'warn' : ''} pstat">⏳ Waiting for more orders since ${hm(r.at)} (${dur(waitM)})${over ? `<div><b>No new order in ${target('pilot_wait')} min — go to the warehouse?</b></div>` : ''}
      <div class="row"><button class="btn primary small" data-ps="warehouse">🏬 Go to warehouse</button>${over ? '<button class="btn small" data-ps="wait">Wait 10 more min</button>' : ''}<button class="btn ghost small" data-ps="ask">What next?</button></div></div>`
    : r.state && r.state !== 'free' ? `<div class="note pstat">${STATE_TXT[r.state](r)} · since ${hm(r.at)} <button class="btn ghost small" data-ps="ask">Change</button></div>` : '';
  $$('[data-ps]', box).forEach((b) => (b.onclick = async () => {
    if (b.dataset.ps === 'ask') return whatNext(reload);
    try { await call('ops_pilot_set', { p_state: b.dataset.ps, p_pickup: null, p_loc: await getLoc() }); reload(); } catch (e) { toast(e.message, 'error'); }
  }));
  if (over && !r.callback_at && !myStatus.rang) { myStatus.rang = true; ring(); }
  if (!over) myStatus.rang = false;
}
// office: every delivery boy right now
async function boysNow(box, reload) {
  let rows = []; try { rows = (await call('ops_pilot_board')) || []; } catch { return; }
  rows = rows.filter((r) => r.carrying || r.to_pick || (r.state && r.state !== 'free') || r.callback_at);
  if (!rows.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<h3 class="sub">Delivery boys now</h3><div class="scroll"><table class="tbl compact"><tr><th>Delivery boy</th><th>Now</th><th>Carrying</th><th class="num">To pick</th><th></th></tr>
    ${rows.map((r) => { const cm = r.carry_from ? minsSince(r.carry_from) : 0, cbad = cm > target('carry_max'), wm = r.state === 'wait' ? minsSince(r.at) : 0;
      return `<tr><td><b>${esc(r.name)}</b></td>
        <td>${r.state && r.state !== 'free' ? `${STATE_TXT[r.state](r)} <span class="muted small">since ${hm(r.at)}</span>${r.state === 'wait' && wm >= target('pilot_wait') ? ` <span class="chip warn small">waiting ${dur(wm)}</span>` : ''}` : '<span class="muted">—</span>'}
          ${r.callback_at ? `<div class="small bad-text">🔙 asked to come back by ${esc(r.callback_by || '')} ${hm(r.callback_at)}</div>` : ''}</td>
        <td>${r.carrying ? `${r.carrying} bill(s)${r.carry_from ? ` · since ${hm(r.carry_from)} <span class="${cbad ? 'chip bad small' : 'muted small'}">${dur(cm)}</span>` : ''}` : '—'}</td>
        <td class="num">${r.to_pick || 0}</td>
        <td class="nowrap">${r.mobile ? `<a class="btn ghost small" href="${telLink(r.mobile)}">📞</a>` : ''}${r.carrying && !r.callback_at ? `<button class="btn small" data-cb="${r.id}">🔙 Ask to come back</button>` : ''}${r.to_pick ? ` <button class="btn small" data-mvb="${r.id}" data-n="${esc(r.name)}">↪ Give his ${r.to_pick} pickup(s) to…</button>` : ''}</td></tr>`; }).join('')}</table></div>`;
  $$('[data-cb]', box).forEach((b) => (b.onclick = async () => { try { await call('ops_pilot_callback', { p_user: b.dataset.cb }); toast('Sent — it shows on his phone'); reload(); } catch (e) { toast(e.message, 'error'); } }));
  // he did not come / assigned by mistake: move all his not-picked pickups to another delivery boy (+ WhatsApp)
  $$('[data-mvb]', box).forEach((b) => (b.onclick = () => {
    const w = modal(`<h3>Give ${esc(b.dataset.n)}'s pickups to…</h3><p class="small">All pickups he has <b>not picked up yet</b> move to:</p>
      <select id="mvt"><option value="">Choose delivery boy…</option>${pilotOpts(b.dataset.mvb)}</select>
      <p class="muted small">Bills he has already picked: use "Hand over to…" or "Give to porter" in Carrying.</p>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Move + WhatsApp</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const to = $('#mvt', w).value; if (!to) return toast('Choose who gets them', 'error');
      try { const r = await call('ops_move_all', { p_from: b.dataset.mvb, p_to: to }); w.remove(); toast(`${r.moved} pickup(s) moved`); reload(); if (r.orders?.length) notifyOrders(r.orders, { moved: true }); }
      catch (e) { toast(e.message, 'error'); }
    };
  }));
}

// location check errors from the server → clear message for the delivery boy
function geoFail(e) {
  const m = String(e?.message || '');
  let html = '';
  if (m.includes('BILL_SEND')) return toast('Send the bill for check first (📷 Send bill for check)', 'error');
  if (m.includes('BILL_WAIT|')) return toast(`Wait for the purchase check — ${m.split('BILL_WAIT|')[1].split(/\D/)[0]} min more`, 'error');
  if (m.includes('LOC_OFF')) html = '<h3>📍 Location is off</h3><p>Turn on <b>Location</b> on your phone and allow this app to use it, then tap again.</p><p class="muted small">Still not working? Call the office — they can mark it for you.</p>';
  else if (m.includes('TOO_FAR|')) {
    const [, d, name, r] = m.slice(m.indexOf('TOO_FAR|')).split('|'); const km = Number(d) >= 1000 ? `${(Number(d) / 1000).toFixed(1)} km` : `${d} m`;
    html = `<h3>❌ You are ${km} from ${esc(name)}</h3><p>Tap again when you reach. Allowed: within ${esc(String(r).replace(/\D.*$/, ''))} m.</p><p class="muted small">If you are there: step outside the shop and tap again after 30 seconds. Still not working? Call the office.</p>`;
  }
  if (!html) return toast(m, 'error');
  const w = modal(`${html}<div class="modal-actions"><button class="btn primary" data-x="no">OK</button></div>`);
  w.onclick = (ev) => { if (ev.target === w || ev.target.closest('[data-x]')) w.remove(); };
}

// ---------- screens ----------
let pilotPoll = null;
function ring() {
  try {
    const A = window.AudioContext || window.webkitAudioContext; const ctx = new A();
    [0, 0.25, 0.5].forEach((t) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.22); });
  } catch { /* no sound */ }
  try { navigator.vibrate?.([300, 120, 300]); } catch { /* no vibration */ }
}
const seenKey = () => `rio-seen-pickups-${ops.me.id}`;
// "New pickups": orders left open by the purchase team — every delivery boy sees them, the first to tap gets them.
// Pickups of the same distributor come as one card (one trip).
async function openPickups(box, reload) {
  if (!box) return;
  let d;
  try { d = await call('ops_open_pickups'); } catch { box.innerHTML = ''; return; }
  const open = d.open || [], boys = d.boys || [];
  const load = boys.map((b) => `<span class="${String(b.id) === String(ops.me.id) ? 'me' : ''}">${esc(b.name)}: ${b.to_pick} to pick · ${b.carrying} carrying</span>`).join(' · ');
  // ring when a new one appears
  const k = `rio-seen-open-${ops.me.id}`, ids = open.map((x) => String(x.id));
  let seen = null; try { seen = JSON.parse(localStorage.getItem(k) || 'null'); } catch { seen = null; }
  if (seen && ids.some((x) => !seen.includes(x))) ring();
  try { localStorage.setItem(k, JSON.stringify(ids)); } catch { /* ignore */ }
  if (!open.length) { box.innerHTML = `<h3 class="sub">🆕 New pickups</h3><p class="empty small">No new pickups right now.</p>${load ? `<div class="boysload small muted">Now: ${load}</div>` : ''}`; return; }
  const byDist = new Map();
  open.forEach((x) => { if (!byDist.has(x.distributor_id)) byDist.set(x.distributor_id, []); byDist.get(x.distributor_id).push(x); });
  box.innerHTML = `<h3 class="sub">🆕 New pickups — take one (${byDist.size})</h3>
    <div class="boysload small muted">Now: ${load}</div>
    ${[...byDist.values()].map((g) => {
      const first = g.reduce((a, x) => (Date.parse(x.open_at) < Date.parse(a.open_at) ? x : a), g[0]);
      const meds = g.reduce((s, x) => s + Number(x.meds || 0), 0);
      const whs = {}; g.forEach((x) => { whs[x.wh] = (whs[x.wh] || 0) + 1; });
      const morning = g.some((x) => x.pick_from && Date.parse(x.pick_from) > Date.now());
      const back = g.filter((x) => x.given_back_by).map((x) => x.given_back_by);
      return `<div class="newpk-card">
        <div><b>${esc(first.dist)}</b> · ${g.length} order${g.length > 1 ? 's' : ''} · ${meds} med${meds > 1 ? 's' : ''}</div>
        <div class="small">For: ${Object.entries(whs).map(([w, n]) => `${esc(w)}${n > 1 ? ` (${n})` : ''}`).join(', ')} · ${esc(g.map((x) => x.arr).filter(Boolean).join(', '))}</div>
        <div class="small muted">${back.length ? `Given back by ${esc([...new Set(back)].join(', '))} ${hm(first.open_at)}` : `Placed ${hm(first.open_at)}${first.by ? ` by ${esc(first.by)}` : ''}`} (${dur(minsSince(first.open_at))} ago)${morning ? ' · <b>pick up tomorrow morning (from 9 am)</b>' : ''}</div>
        <button class="btn primary" data-take="${g.map((x) => x.id).join(',')}">✋ I'll take it</button></div>`; }).join('')}`;
  $$('[data-take]', box).forEach((b) => (b.onclick = async () => {
    b.disabled = true; b.textContent = 'Taking…';
    try {
      const r = await call('ops_take_pickups', { p_ids: b.dataset.take.split(',').map(Number) });
      toast(r.missed ? `Taken ${r.taken} — ${r.missed} already taken by someone else` : 'Taken — it is in "My pickups" now');
    } catch (e) {
      const m = String(e.message || '');
      toast(m.includes('TAKEN|') ? `${m.split('TAKEN|')[1]} already took it` : m, 'error');
    }
    reload();
  }));
}
const movers = (lines) => {
  const m = new Map();
  lines.filter((l) => l.status === 'open' && l.stage === 5 && l.pilot_id && !l.pk_picked_at).forEach((l) => m.set(String(l.pilot_id), l.pilot_name));
  return [...m.entries()];
};
export async function drawPilot(el) {
  const lines = await loadBoard(null, 0);
  const office = isOffice();
  // new pickups / hand-overs since last look → ring + banner (delivery boy only)
  const keys = [...new Set(lines.filter((l) => l.status === 'open' && ((l.stage === 5 && String(l.pilot_id) === String(ops.me.id)) || (l.stage === 6 && String(l.handover_to) === String(ops.me.id))))
    .map((l) => (l.stage === 5 ? `p${l.pickup_id}` : `h${l.pickup_id}`)))];
  let seen = null; try { seen = JSON.parse(localStorage.getItem(seenKey()) || 'null'); } catch { seen = null; }
  const fresh = seen ? keys.filter((k) => !seen.includes(k)) : [];
  try { localStorage.setItem(seenKey(), JSON.stringify(keys)); } catch { /* ignore */ }
  const done = lines.filter((l) => l.picked_at && new Date(l.picked_at).toDateString() === new Date().toDateString());
  const mv = office ? movers(lines) : [];
  el.innerHTML = `<div class="ohdr"><h2>${office ? 'Pickups' : 'My pickups'}</h2><button class="btn ghost small" id="rf">Refresh</button></div>
    ${office && mv.length ? `<div class="calling"><b>Move all of</b><select id="mf">${mv.map(([id, n]) => opt(id, n)).join('')}</select><b>to</b>
      <select id="mt"><option value="">Choose…</option>${pilotOpts('')}</select><button class="btn" id="mgo">Move + WhatsApp</button></div>` : ''}
    <div id="pst"></div><div id="inc"></div>${office ? '<div id="bnow"></div>' : '<div id="newpk"></div>'}
    <h3 class="sub">${office ? 'To pick up' : 'My pickups — to pick up'}</h3><div id="pl"></div>
    <h3 class="sub">Carrying to warehouse</h3><div id="cl"></div>
    <h3 class="sub">Picked up today (${new Set(done.map((l) => l.pickup_id ?? l.id)).size})</h3>
    <div class="muted small">${done.map((l) => `${esc(l.arr_no || '')} ${esc(l.item_name)} ×${fmtNum(l.picked_qty)} · ${hm(l.picked_at)}`).join('<br>') || '—'}</div>`;
  const reload = () => drawPilot(el);
  $('#rf', el).onclick = reload;
  if (fresh.length && !office) {
    const names = [...new Set(lines.filter((l) => fresh.includes(`p${l.pickup_id}`)).map((l) => `${l.arr_no || ''} · ${l.dist_name || ''}`))];
    if (names.length) $('#inc', el).insertAdjacentHTML('beforebegin', `<div class="note warn newpk">🔔 New pickup: ${names.map(esc).join(', ')}</div>`);
    fresh.filter((k) => k[0] === 'p').forEach((k) => openPk.add(Number(k.slice(1))));
    ring();
  }
  if (!office) incomingList($('#inc', el), lines, reload);
  if (!office) openPickups($('#newpk', el), reload);
  if (!office) myStatus($('#pst', el), reload); else boysNow($('#bnow', el), reload);
  pickupList($('#pl', el), lines, reload, { office });
  carryList($('#cl', el), lines, reload, { office });
  if ($('#mgo', el)) $('#mgo', el).onclick = async () => {
    const from = $('#mf', el).value, to = $('#mt', el).value;
    if (!to) return toast('Choose who gets them', 'error');
    try { const r = await call('ops_move_all', { p_from: from, p_to: to }); toast(`${r.moved} pickup(s) moved`); await drawPilot(el); if (r.orders?.length) notifyOrders(r.orders, { moved: true }); }
    catch (e) { toast(e.message, 'error'); }
  };
  clearInterval(pilotPoll);
  if (!office) pilotPoll = setInterval(() => {
    if (!el.isConnected) return clearInterval(pilotPoll);
    // don't wipe what he is choosing: skip while a box is in use or a hand-over person is chosen
    const busy = document.activeElement?.matches('input,select,textarea') || $$('.hto', el).some((s) => s.value);
    if (document.visibilityState === 'visible' && !document.querySelector('.modal-wrap') && !busy) drawPilot(el);
  }, 30000);
}

const STORE_TABS = [['recv', 'Receive bill'], ['bill', 'Bill upload'], ['put', 'Put away'], ['call', 'Call customer'], ['wait', 'Waiting'], ['done', 'Done today']];
let storeTab = 'recv', storeArea = '', recvKind = 'arr', recvDate = 'today';
const istD = (ts) => (ts ? new Date(Date.parse(ts) + 330 * 60000).toISOString().slice(0, 10) : '');
const dayAdd = (n) => istD(new Date(Date.now() + n * 864e5).toISOString());
const dmy = (d) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`; };
// earliest customer schedule on one distributor bill
const firstSched = (ls) => ls.map((l) => l.scheduled_at).filter(Boolean).sort()[0] || null;
function schedTxt(ls) {
  const f = firstSched(ls); if (!f) return ' · <span class="muted">unscheduled</span>';
  const late = istD(f) < dayAdd(0);
  const t = new Date(f).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  return ` · ${late ? '<b class="bad-text">🔴 late — ' : ''}scheduled ${dmy(istD(f))}, ${t}${late ? '</b>' : ''}`;
}
// which arrangement bills to show for the chosen schedule date (late ones from earlier days always shown with Today)
function byDate(lines) {
  if (recvDate === 'all') return lines;
  const groups = new Map(); lines.forEach((l) => { const k = String(l.place_id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); });
  const keep = new Set();
  for (const [k, ls] of groups) {
    const days = ls.map((l) => istD(l.scheduled_at));
    const ok = recvDate === 'none' ? days.some((d) => !d) : recvDate === 'today' ? days.some((d) => d && d <= dayAdd(0)) : recvDate === 'tomorrow' ? days.includes(dayAdd(1)) : days.includes(recvDate);
    if (ok) keep.add(k);
  }
  return lines.filter((l) => keep.has(String(l.place_id)));
}
export async function drawStore(el) {
  const office = isOffice();
  if (role() === 'store' && !isOffice() && !ops.me.area) { el.innerHTML = '<div class="card note warn">Admin has not set your area yet. Ask Admin to choose your area in the Users screen.</div>'; return; }
  // a warehouse person with more than one area: switcher (one area / all my areas), remembered on this phone
  const multi = !office && myAreas().length > 1;
  if (multi && !drawStore.init) { drawStore.init = true; try { const v = localStorage.getItem(`opsArea:${ops.me.id}`); storeArea = v !== null && (v === '' || myAreas().map(String).includes(v)) ? v : String(myAreas()[0]); } catch { storeArea = String(myAreas()[0]); } }
  if (multi && storeArea && !myAreas().map(String).includes(String(storeArea))) storeArea = String(myAreas()[0]);
  const pick = office || multi;
  const lines = await loadBoard(pick ? storeArea : null, 0);
  let sd = null;
  try { sd = await call('stock_store', { p_wh: pick && storeArea ? Number(storeArea) : null }); } catch { /* shown in tab */ }
  const regN = (k) => (sd ? (k === 'recv' ? sd.expected.length : sd.bills.filter((b) => (k === 'bill' ? !b.upload_end : b.upload_end && !b.put_away_at)).length) : 0);
  const n = (k) => { const ls = lines.filter((l) => storeIn(l, k)); const a = ['recv', 'bill', 'put'].includes(k) ? new Set(ls.map((l) => l.place_id)).size : new Set(ls.map((l) => `${l.warehouse_id}|${l.order_no}`)).size;
    return a + (['recv', 'bill', 'put'].includes(k) ? regN(k) : 0); };
  el.innerHTML = `<div class="ohdr"><h2>${office ? 'Store' : multi ? (storeArea ? esc(areaName(storeArea)) : 'All my areas') : esc(areaName(ops.me.area))}</h2>
      ${office ? `<select id="sa"><option value="">All areas</option>${ops.warehouses.map((w) => opt(w.id, w.name, storeArea)).join('')}</select>`
        : multi ? `<label class="small areasw">Area <select id="sa">${myAreas().map((a) => opt(a, areaName(a), storeArea)).join('')}${opt('', 'All my areas', storeArea)}</select></label>` : ''}
      <button class="btn ghost small" id="rf">Refresh</button></div>
    <div class="tabs2">${STORE_TABS.map(([k, l]) => `<button class="${storeTab === k ? 'on' : ''}" data-t="${k}">${l} <b>${n(k)}</b></button>`).join('')}</div>
    <div id="sl"></div>`;
  $('#rf', el).onclick = () => drawStore(el);
  if ($('#sa', el)) $('#sa', el).onchange = (e) => { storeArea = e.target.value; if (multi) { try { localStorage.setItem(`opsArea:${ops.me.id}`, storeArea); } catch { /* ignore */ } } drawStore(el); };
  $$('.tabs2 button', el).forEach((b) => (b.onclick = () => { storeTab = b.dataset.t; drawStore(el); }));
  const sl = $('#sl', el), area = pick ? storeArea : ops.me.area, again = () => drawStore(el);
  const regular = async (box, part) => { try { await stockList(box, area, again, part, lines.filter((l) => storeIn(l, 'recv'))); } catch (e) { box.innerHTML = `<p class="note error">${esc(e.message)}</p>`; } };
  if (storeTab === 'recv') {
    const arrAll = lines.filter((l) => storeIn(l, 'recv')), arrN = new Set(arrAll.map((l) => l.place_id)).size;
    const dates = [...new Set(arrAll.map((l) => istD(l.scheduled_at)).filter((d) => d && d > dayAdd(1)))].sort();
    sl.innerHTML = `<div class="kindbtns"><button class="kb arr ${recvKind === 'arr' ? 'on' : ''}" data-k="arr">🟣 Arrangement Order <b>${arrN}</b></button><button class="kb reg ${recvKind === 'reg' ? 'on' : ''}" data-k="reg">🔵 Regular Order <b>${regN('recv')}</b></button></div>
      ${recvKind === 'arr' ? `<label class="field inline"><span>Schedule date</span><select id="rd">${opt('today', 'Today (and late)', recvDate)}${opt('tomorrow', `Tomorrow · ${dmy(dayAdd(1))}`, recvDate)}${dates.map((d) => opt(d, dmy(d), recvDate)).join('')}${opt('none', 'Unscheduled', recvDate)}${opt('all', 'All dates', recvDate)}</select></label>` : ''}
      <div id="rl"></div>`;
    $$('.kb', sl).forEach((b) => (b.onclick = () => { recvKind = b.dataset.k; drawStore(el); }));
    if ($('#rd', sl)) $('#rd', sl).onchange = (e) => { recvDate = e.target.value; drawStore(el); };
    const rl = $('#rl', sl);
    if (recvKind === 'reg') return regular(rl, 'recv');
    const shown = byDate(arrAll);
    if (!shown.length) { rl.innerHTML = `<p class="empty">No arrangement bill to receive${recvDate === 'all' ? '' : ' for this schedule date'}.${arrN && recvDate !== 'all' ? ' <a href="#" id="rda">Show all dates</a>' : ''}</p>`; const a = $('#rda', rl); if (a) a.onclick = (e) => { e.preventDefault(); recvDate = 'all'; drawStore(el); }; return; }
    return billList(rl, shown, 'recv', lines, again);
  }
  if (storeTab === 'bill' || storeTab === 'put') {
    sl.innerHTML = `<h3 class="sub arr-text">🟣 Arrangement — customer orders</h3><div id="sa1"></div><h3 class="sub reg-text">🔵 Regular orders</h3><div id="sa2"></div>`;
    const a1 = $('#sa1', sl), arrSel = lines.filter((l) => storeIn(l, storeTab));
    if (arrSel.length) await billList(a1, arrSel, storeTab, lines, again); else a1.innerHTML = `<p class="empty">${EMPTY[storeTab]}</p>`;
    return regular($('#sa2', sl), storeTab);
  }
  storeList($('#sl', el), lines, storeTab, () => drawStore(el));
}
