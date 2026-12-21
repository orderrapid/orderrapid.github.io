// Office board (Admin / Manager / Purchase): every open order line by step, with the actions.
import { esc, $, $$, toast, fmtNum } from '../js/ui.js';
import { ops, areaName, distName, byOrder, waitInfo, lateBy, attention, medList, waLink, telLink, fillTemplate,
  call, opt, uploadImage, VIA, hm, dur, minsSince } from './lib.js';
import { loadBoard, orderHead, lineRow, timeChip, wireMore, storeList, pickupList } from './field.js';

const CHIPS = [
  ['attn', 'Needs attention'], ['place', 'Place order'], ['short', 'Short — tell customer'],
  ['pilot', 'With delivery boy'], ['wh', 'Warehouse check'], ['wait', 'Waiting other meds'],
  ['call', 'Call customer'], ['disp', 'Hand to pickers'], ['handed', 'Handed today'],
];
const F = { area: '', chip: 'attn', q: '' };
const inChip = (l, c) => {
  if (c === 'attn') return attention(l).length > 0 && ['open', 'short'].includes(l.status);
  if (c === 'short') return l.status === 'short' && (!l.informed_at || l.proof_status === 'rejected');
  if (c === 'handed') return !!l.dispatched_at;
  const st = { place: 3, pilot: 5, wh: 6, wait: 7, call: 8, disp: 9 }[c];
  return l.status === 'open' && l.stage === st;
};

export async function drawBoard(el) {
  const all = await loadBoard(F.area, 0);
  const q = F.q.toLowerCase();
  const lines = all.filter((l) => !q || `${l.item_name} ${l.customer} ${l.order_no} ${l.phone}`.toLowerCase().includes(q));
  const cnt = (c) => lines.filter((l) => inChip(l, c)).length;
  const late = lines.filter((l) => ['open', 'short'].includes(l.status) && lateBy(l) > 0).length;
  const open = lines.filter((l) => ['open', 'short'].includes(l.status));
  el.innerHTML = `
    <div class="ohdr"><h2>Board</h2>
      <select id="ba"><option value="">All areas</option>${ops.warehouses.map((w) => opt(w.id, w.name, F.area)).join('')}</select>
      <input id="bq" placeholder="Search medicine / customer / order #" value="${esc(F.q)}">
      <button class="btn ghost small" id="rf">Refresh</button></div>
    <p class="muted small">${fmtNum(new Set(open.map((l) => l.order_no)).size)} open orders · ${fmtNum(open.length)} medicines${late ? ` · <b class="bad-text">${late} late</b>` : ''}</p>
    <div class="chips2">${CHIPS.map(([k, l]) => { const n = cnt(k); return `<button class="${F.chip === k ? 'on' : ''} ${k === 'attn' && n ? 'alert' : ''}" data-c="${k}">${l} <b>${n}</b></button>`; }).join('')}</div>
    <div id="bl"></div>`;
  $('#rf', el).onclick = () => drawBoard(el);
  $('#ba', el).onchange = (e) => { F.area = e.target.value; drawBoard(el); };
  const bq = $('#bq', el);
  bq.oninput = () => { clearTimeout(bq._t); bq._t = setTimeout(() => { F.q = bq.value; drawBoard(el).then(() => { const n = $('#bq', el); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }); }, 350); };
  $$('.chips2 button', el).forEach((b) => (b.onclick = () => { if (b.dataset.c === 'place') { location.hash = '#/place'; return; } F.chip = b.dataset.c; drawBoard(el); }));
  const box = $('#bl', el), reload = () => drawBoard(el);
  const sel = lines.filter((l) => inChip(l, F.chip));
  if (['wh', 'wait', 'call', 'disp', 'handed'].includes(F.chip)) {
    const ls = F.chip === 'handed' ? lines.map((l) => (l.dispatched_at ? { ...l, status: 'open', stage: 10 } : l)) : lines;
    return storeList(box, ls, F.chip, reload);
  }
  if (F.chip === 'pilot') return pickupList(box, lines, reload, { office: true });
  if (!sel.length) { box.innerHTML = `<p class="empty">${F.chip === 'attn' ? 'Nothing needs attention 👍' : 'Nothing here right now.'}</p>`; return; }
  ({ attn: drawAttn, short: drawShort })[F.chip](box, sel, lines, reload);
}

// Short screen (own menu item): medicines marked short — tell the customer with proof
export async function drawShortScreen(el) {
  const all = await loadBoard(null, 0);
  const sel = all.filter((l) => inChip(l, 'short'));
  const wait = all.filter((l) => l.status === 'short' && l.informed_at && l.customer_reply === 'no_reply' && l.proof_status !== 'rejected');
  el.innerHTML = `<div class="ohdr"><h2>Short — tell the customer</h2><button class="btn ghost small" id="rf">Refresh</button></div>
    <div id="sb"></div>
    ${wait.length ? `<h3 class="sub">Told, no reply yet — call again (${new Set(wait.map((l) => l.order_no)).size})</h3><div id="sw"></div>` : ''}`;
  $('#rf', el).onclick = () => drawShortScreen(el);
  const reload = () => drawShortScreen(el);
  if (sel.length) drawShort($('#sb', el), sel, all, reload); else $('#sb', el).innerHTML = '<p class="empty">No short medicine waiting. 👍</p>';
  if (wait.length) drawAttn($('#sw', el), wait, all, reload);
}

// most late first, then the earliest promise to the customer
const due = (o) => Math.min(...o.lines.map((l) => (l.scheduled_at ? Date.parse(l.scheduled_at) : Infinity)));
const sortOrders = (os) => os.sort((a, b) => (Math.max(...b.lines.map(lateBy)) - Math.max(...a.lines.map(lateBy))) || (due(a) - due(b)));


// ---- short: tell the customer, with proof ----
function drawShort(box, sel, all, reload) {
  box.innerHTML = sortOrders(byOrder(sel)).map((o) => `<div class="ocard">${orderHead(o, timeChip(o.lines[0]))}
    ${o.lines.map((l) => lineRow(l, '<span class="chip bad">Short</span>')).join('')}
    <div class="ofoot"><button class="btn primary wide" data-inf="${esc(o.key)}">Tell customer + proof</button></div></div>`).join('');
  $$('[data-inf]', box).forEach((b) => (b.onclick = () => {
    const o = byOrder(sel).find((x) => x.key === b.dataset.inf);
    informDialog(o, all, reload);
  }));
  wireMore(box, all, reload);
}

export function informDialog(o, all, reload) {
  const shorts = o.lines;
  // other medicines of the order that are coming (open) or already handed over (done)
  const others = all.filter((l) => l.order_no === o.order_no && l.warehouse_id === o.warehouse_id && ['open', 'done'].includes(l.status));
  const some = others.length > 0;
  const msg = fillTemplate(ops.settings[some ? 'wa_some' : 'wa_all'], {
    customer: o.customer || 'Sir/Madam', store: areaName(o.warehouse_id), medicines: medList(shorts),
    phone: (ops.settings.store_phone || {})[o.warehouse_id] || '' });
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal wide"><h3>Tell ${esc(o.customer || 'the customer')} — ${esc(medList(shorts))} short</h3>
    ${shorts.some((l) => l.proof_status === 'rejected') ? `<div class="note warn">Proof was rejected: ${esc(shorts.find((l) => l.proof_note)?.proof_note || '')}. Send a clear one.</div>` : ''}
    <p class="small">${some ? `The other ${others.length} medicine(s) of this order are available, so the message asks if we should send them.` : 'Nothing else in this order is available, so the message says we cannot send the order.'}</p>
    <div class="msg">${esc(msg)}</div>
    <div class="row wrap"><a class="btn primary" target="_blank" rel="noopener" href="${waLink(o.phone, msg)}" id="wa">💬 Send WhatsApp</a>
      <a class="btn" href="${telLink(o.phone)}">📞 Call ${esc(o.phone || '')}</a></div>
    <label class="field"><span>How did you tell the customer?</span>
      <select id="im"><option value="">Choose…</option><option value="call">Called — customer picked up</option><option value="whatsapp">WhatsApp message (no answer on call)</option></select></label>
    <label class="field"><span>Screenshot — compulsory (call log showing the call, or the WhatsApp message)</span><input type="file" id="ip" accept="image/*"></label>
    <label class="field"><span>Customer's reply</span><select id="ir"><option value="">Choose…</option>
      ${some ? '<option value="send_remaining">Send the remaining medicines</option>' : ''}
      <option value="cancel">Cancel the order</option><option value="no_reply">No reply yet — call again later</option></select></label>
    <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div></div>`;
  document.body.appendChild(wrap);
  $('#wa', wrap).onclick = () => call('ops_wa_opened', { p_ids: shorts.map((l) => l.id) }).catch(() => {});
  wrap.onclick = async (ev) => {
    const x = ev.target.closest('[data-x]')?.dataset.x;
    if (ev.target === wrap || x === 'no') return wrap.remove();
    if (x !== 'yes') return;
    const m = $('#im', wrap).value, f = $('#ip', wrap).files[0], r = $('#ir', wrap).value;
    if (!m) return toast('Choose how you told the customer', 'error');
    if (!f) return toast('The screenshot is compulsory', 'error');
    if (!r) return toast("Choose the customer's reply", 'error');
    const btn = ev.target; btn.disabled = true; btn.textContent = 'Uploading…';
    try {
      const path = await uploadImage(f, 'proofs');
      await call('ops_inform', { p_ids: shorts.map((l) => l.id), p_method: m, p_proof: path, p_reply: r });
      wrap.remove(); toast(r === 'no_reply' ? 'Saved — it stays under "Needs attention" until the customer answers' : 'Saved'); reload();
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; btn.textContent = 'Save'; }
  };
}

// ---- needs attention ----
function drawAttn(box, sel, all, reload) {
  box.innerHTML = sortOrders(byOrder(sel)).map((o) => {
    const noReply = o.lines.filter((l) => l.status === 'short' && l.customer_reply === 'no_reply' && l.informed_at);
    const rejected = o.lines.filter((l) => l.status === 'short' && l.proof_status === 'rejected');
    const gone = o.lines.filter((l) => !l.in_rio && l.stage < 10);
    return `<div class="ocard">${orderHead(o)}
      ${o.lines.map((l) => lineRow(l, `<span class="muted small">${esc(waitInfo(l).label)}</span>`)).join('')}
      <div class="ofoot row wrap">
        ${noReply.length ? `<a class="btn" href="${telLink(o.phone)}">📞 Call again</a><button class="btn" data-rep="send_remaining" data-ids="${noReply.map((l) => l.id)}">Customer: send the rest</button><button class="btn" data-rep="cancel" data-ids="${noReply.map((l) => l.id)}">Customer: cancel</button>` : ''}
        ${rejected.length ? `<button class="btn primary" data-inf="${esc(o.key)}">Send new proof</button>` : ''}
        ${gone.length ? `<button class="btn" data-close="customer cancelled" data-ids="${gone.map((l) => l.id)}">Close: cancelled</button><button class="btn" data-close="billed" data-ids="${gone.map((l) => l.id)}">Close: billed</button>` : ''}
      </div></div>`;
  }).join('');
  const go = async (fn, args) => { try { await call(fn, args); reload(); } catch (e) { toast(e.message, 'error'); } };
  $$('[data-rep]', box).forEach((b) => (b.onclick = () => go('ops_reply', { p_ids: b.dataset.ids.split(',').map(Number), p_reply: b.dataset.rep })));
  $$('[data-close]', box).forEach((b) => (b.onclick = () => go('ops_close', { p_ids: b.dataset.ids.split(',').map(Number), p_reason: b.dataset.close })));
  $$('[data-inf]', box).forEach((b) => (b.onclick = () => {
    const o = byOrder(sel).find((x) => x.key === b.dataset.inf);
    informDialog({ ...o, lines: o.lines.filter((l) => l.proof_status === 'rejected') }, all, reload);
  }));
  wireMore(box, all, reload);
}


