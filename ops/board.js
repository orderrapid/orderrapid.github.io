// Office board (Admin / Manager / Purchase): every open order line by step, with the actions.
import { esc, $, $$, toast, fmtNum } from '../js/ui.js';
import { ops, areaName, distName, byOrder, waitInfo, lateBy, attention, medList, waLink, telLink, fillTemplate,
  call, opt, uploadImage, VIA, hm, dur, minsSince } from './lib.js';
import { loadBoard, orderHead, lineRow, timeChip, wireMore, storeList, pickupList } from './field.js';

const CHIPS = [
  ['attn', 'Needs attention'], ['check', 'Purchase check'], ['short', 'Tell customer (short)'], ['order', 'Order'],
  ['assign', 'Assign pickup'], ['pilot', 'With pilot'], ['wh', 'Warehouse check'], ['wait', 'Waiting other meds'],
  ['call', 'Call customer'], ['disp', 'Hand to pickers'], ['handed', 'Handed today'],
];
const F = { area: '', chip: 'check', q: '' };
const inChip = (l, c) => {
  if (c === 'attn') return attention(l).length > 0 && ['open', 'short'].includes(l.status);
  if (c === 'short') return l.status === 'short' && (!l.informed_at || l.proof_status === 'rejected');
  if (c === 'handed') return !!l.dispatched_at;
  const st = { check: 2, order: 3, assign: 4, pilot: 5, wh: 6, wait: 7, call: 8, disp: 9 }[c];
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
  $$('.chips2 button', el).forEach((b) => (b.onclick = () => { F.chip = b.dataset.c; drawBoard(el); }));
  const box = $('#bl', el), reload = () => drawBoard(el);
  const sel = lines.filter((l) => inChip(l, F.chip));
  if (['wh', 'wait', 'call', 'disp', 'handed'].includes(F.chip)) {
    const ls = F.chip === 'handed' ? lines.map((l) => (l.dispatched_at ? { ...l, status: 'open', stage: 10 } : l)) : lines;
    return storeList(box, ls, F.chip, reload);
  }
  if (F.chip === 'pilot') return pickupList(box, lines, reload, { office: true });
  if (!sel.length) { box.innerHTML = `<p class="empty">${F.chip === 'attn' ? 'Nothing needs attention 👍' : 'Nothing here right now.'}</p>`; return; }
  ({ attn: drawAttn, check: drawCheck, short: drawShort, order: drawOrder, assign: drawAssign })[F.chip](box, sel, lines, reload);
}

// most late first, then the earliest promise to the customer
const due = (o) => Math.min(...o.lines.map((l) => (l.scheduled_at ? Date.parse(l.scheduled_at) : Infinity)));
const sortOrders = (os) => os.sort((a, b) => (Math.max(...b.lines.map(lateBy)) - Math.max(...a.lines.map(lateBy))) || (due(a) - due(b)));

// ---- 2 purchase check ----
function drawCheck(box, sel, all, reload) {
  box.innerHTML = sortOrders(byOrder(sel)).map((o) => `<div class="ocard">${orderHead(o, timeChip(o.lines[0]))}
    ${o.lines.map((l) => lineRow(l, `<button class="btn small" data-av="${l.id}">Available</button><button class="btn small danger-o" data-sh="${l.id}">Short</button>`)).join('')}
    ${o.lines.length > 1 ? `<div class="ofoot"><button class="btn primary small" data-all="${o.lines.map((l) => l.id).join(',')}">All available</button></div>` : ''}</div>`).join('');
  const go = async (ids, r) => { try { await call('ops_check', { p_ids: ids, p_result: r }); reload(); } catch (e) { toast(e.message, 'error'); } };
  $$('[data-av]', box).forEach((b) => (b.onclick = () => go([Number(b.dataset.av)], 'available')));
  $$('[data-sh]', box).forEach((b) => (b.onclick = () => go([Number(b.dataset.sh)], 'short')));
  $$('[data-all]', box).forEach((b) => (b.onclick = () => go(b.dataset.all.split(',').map(Number), 'available')));
  wireMore(box, all, reload);
}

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

// ---- 3 order from distributor (tick lines, choose distributor) ----
function drawOrder(box, sel, all, reload) {
  box.innerHTML = `<div class="bulk card">
      <label class="field"><span>Distributor</span><input id="od" list="dl" placeholder="Type to search"><datalist id="dl">${ops.distributors.map((d) => `<option value="${esc(d.name)}">`).join('')}</datalist></label>
      <label class="field"><span>How placed</span><select id="ov">${Object.entries(VIA).map(([v, l]) => opt(v, l)).join('')}</select></label>
      <button class="btn primary" id="ogo">Ordered (<span id="on">0</span>)</button></div>
    ${sortOrders(byOrder(sel)).map((o) => `<div class="ocard">${orderHead(o, timeChip(o.lines[0]))}
      ${o.lines.map((l) => lineRow(l, `<label class="tick"><input type="checkbox" class="ot" value="${l.id}"> ${l.rio_dist ? `<span class="muted small">Rio: ${esc(l.rio_dist)}</span>` : ''}</label>`)).join('')}</div>`).join('')}`;
  const n = () => ($('#on', box).textContent = $$('.ot:checked', box).length);
  $$('.ot', box).forEach((c) => (c.onchange = n));
  $('#ogo', box).onclick = async () => {
    const ids = $$('.ot:checked', box).map((c) => Number(c.value));
    const d = ops.distributors.find((x) => x.name.toLowerCase() === $('#od', box).value.trim().toLowerCase());
    if (!ids.length) return toast('Tick the medicines you ordered', 'error');
    if (!d) return toast('Choose the distributor from the list', 'error');
    try { await call('ops_order', { p_ids: ids, p_distributor_id: d.id, p_via: $('#ov', box).value }); toast(`${ids.length} ordered from ${d.name}`); reload(); }
    catch (e) { toast(e.message, 'error'); }
  };
  wireMore(box, all, reload);
}

// ---- 4 assign pickup: one card per area + distributor ----
function drawAssign(box, sel, all, reload) {
  const g = new Map();
  sel.forEach((l) => { const k = `${l.warehouse_id}|${l.distributor_id}`; if (!g.has(k)) g.set(k, []); g.get(k).push(l); });
  box.innerHTML = [...g.entries()].map(([k, ls]) => `<div class="ocard" data-g="${k}">
      <div class="ohead"><div><b>${esc(ls[0].dist_name || distName(ls[0].distributor_id))}</b> <span class="muted small">→ ${esc(areaName(ls[0].warehouse_id))} · ${ls.length} medicine(s) · ${new Set(ls.map((l) => l.order_no)).size} order(s)</span></div>${timeChip(ls[0])}</div>
      ${ls.map((l) => lineRow(l, `<span class="muted small">#${esc(l.order_no)} · ordered ${hm(l.ordered_at)}</span>`)).join('')}
      <div class="ofoot row wrap">
        <select class="ap"><option value="">Choose pilot…</option>${ops.pilots.map((p) => opt(p.id, `${p.name}${p.area ? ` (${areaName(p.area)})` : ''}`, p.area && String(p.area) === String(ls[0].warehouse_id) ? p.id : '')).join('')}</select>
        <input class="aq" placeholder="or porter name / booking">
        <button class="btn primary" data-ids="${ls.map((l) => l.id)}">Assign</button></div></div>`).join('');
  $$('[data-ids]', box).forEach((b) => (b.onclick = async () => {
    const card = b.closest('.ocard');
    const pilot = $('.ap', card).value || null, porter = $('.aq', card).value;
    if (!pilot && !porter.trim()) return toast('Choose a pilot or type the porter', 'error');
    try { await call('ops_assign', { p_ids: b.dataset.ids.split(',').map(Number), p_pilot: pilot, p_porter: porter }); toast('Pickup assigned'); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  wireMore(box, all, reload);
}
