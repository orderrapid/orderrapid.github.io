// Place order: call one distributor, tick what he has, place one order. Placed lines leave the list.
import { esc, $, $$, toast, fmtNum, confirmBox } from '../js/ui.js';
import { ops, areaName, call, opt, VIA, hm, dur, minsSince, promise, lateBy, attention, waLink } from './lib.js';
import { loadBoard } from './field.js';

const S = { area: '', odate: '', sdate: '', via: 'call', dist: '', started: null, tick: new Map(), deliv: 'pilot', pilot: '', porter: '', invoice: '', openRow: null };
let others = {};            // line id → name of who else is ticking it
let lines = [], timer = null, poll = null;

const ist = (ts) => (ts ? new Date(Date.parse(ts) + 330 * 60000).toISOString().slice(0, 10) : '');
const distByName = (n) => ops.distributors.find((d) => d.name.toLowerCase() === String(n || '').trim().toLowerCase());

export async function drawPlace(el) {
  clearInterval(timer); clearInterval(poll);
  const all = await loadBoard(null, 0);
  lines = all.filter((l) => l.status === 'open' && l.stage === 3);
  try { others = await call('ops_claims_now'); } catch { others = {}; }
  const placed = await call('ops_orders_list', {}).catch(() => []);
  // keep only ticks that are still in the list
  for (const id of [...S.tick.keys()]) if (!lines.some((l) => l.id === id)) S.tick.delete(id);
  const byArea = new Map();
  lines.forEach((l) => byArea.set(String(l.warehouse_id), (byArea.get(String(l.warehouse_id)) || 0) + 1));
  if (!S.area && byArea.size) S.area = [...byArea.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const shown = lines.filter((l) => String(l.warehouse_id) === S.area && (!S.odate || ist(l.rio_created_at) === S.odate)
    && (!S.sdate || (S.sdate === 'none' ? !l.scheduled_at : ist(l.scheduled_at) === S.sdate)))
    .sort((a, b) => (Date.parse(a.rio_created_at || a.first_seen) - Date.parse(b.rio_created_at || b.first_seen)) || a.id - b.id);
  const ticked = shown.filter((l) => S.tick.has(l.id));
  const d = distByName(S.dist);
  const pilots = ops.pilots.slice().sort((a, b) => (String(b.area) === S.area) - (String(a.area) === S.area));
  if (!S.pilot && pilots[0] && String(pilots[0].area) === S.area) S.pilot = pilots[0].id;
  const shortN = all.filter((l) => l.status === 'short' && (!l.informed_at || l.proof_status === 'rejected')).length;

  el.innerHTML = `
    <div class="ohdr"><h2>Place order</h2>${shortN ? `<a class="btn ghost small" href="#/short">Short — tell customer (${shortN})</a>` : ''}<button class="btn ghost small" id="rf">Refresh</button></div>
    <div class="pfilters">
      <label class="field"><span>Order date</span><input type="date" id="fo" value="${S.odate}"></label>
      <label class="field"><span>Scheduled date</span><select id="fs"><option value="">All</option>${[...new Set(lines.filter((l) => String(l.warehouse_id) === S.area && l.scheduled_at).map((l) => ist(l.scheduled_at)))].sort().map((x) => opt(x, x.split('-').reverse().join('-'), S.sdate)).join('')}${opt('none', 'Unscheduled', S.sdate)}</select></label>
      <label class="field"><span>Order via</span><select id="fv">${Object.entries(VIA).filter(([v]) => v !== 'whatsapp').map(([v, l]) => opt(v, l, S.via)).join('')}</select></label>
      <label class="field"><span>Area</span><select id="fa">${ops.warehouses.map((w) => opt(w.id, `${w.name} (${byArea.get(String(w.id)) || 0} left)`, S.area)).join('')}</select></label>
    </div>
    <div class="calling">
      <b>Calling now:</b>
      <input id="fd" list="dlist" placeholder="Type the distributor you are calling" value="${esc(S.dist)}">
      <datalist id="dlist">${ops.distributors.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>
      ${d && S.started ? `<span class="chip warn" id="tmr">Started ${hm(S.started)} · ${dur(minsSince(S.started))}</span>` : '<span class="muted small">choose him, then tick what he has</span>'}
    </div>
    ${shown.length ? `<div class="scroll"><table class="tbl compact ptab">
      <tr><th></th><th>Order #</th><th>Customer Name</th><th>Customer Phone</th><th>Item Name</th><th>Pack Size</th><th class="num">Qty</th><th>Ordering</th><th></th></tr>
      ${shown.map((l) => {
        const t = S.tick.get(l.id), who = others[l.id], pr = promise(l), att = attention(l);
        const less = t && l.qty != null && Number(t.qty) < Number(l.qty);
        return `<tr data-id="${l.id}" class="${t ? 'on' : ''}">
          <td><input type="checkbox" class="tk" ${t ? 'checked' : ''} ${d ? '' : 'disabled title="Choose the distributor first"'}></td>
          <td>${esc(l.order_no)}</td><td>${esc(l.customer || '')}${l.rx ? ' <span class="chip info">Rx</span>' : ''}</td><td>${esc(l.phone || '')}</td>
          <td>${esc(l.item_name)}${l.split_from ? ' <span class="chip">rest</span>' : ''}${att.map((a) => `<div class="chip bad small">${esc(a)}${l.problem_note ? ` — ${esc(l.problem_note)}` : ''}</div>`).join('')}
            ${pr && pr.cls !== 'ok' ? `<div class="chip ${pr.cls} small">${esc(pr.text)}</div>` : ''}${l.rio_dist ? `<div class="muted small">Rio: ${esc(l.rio_dist)}</div>` : ''}</td>
          <td>${esc(l.pack || '')}</td><td class="num"><b>${fmtNum(l.qty)}</b></td>
          <td>${t ? `<input type="number" class="oq" min="1" step="1" value="${t.qty}">` : ''}</td>
          <td class="small">${who ? `<span class="muted">${esc(who)} is ordering this</span>` : ''}
            ${less ? `<div class="rest"><b>${fmtNum(l.qty - t.qty)} more needed:</b>
              <label><input type="radio" name="r${l.id}" value="another" ${t.rest === 'another' ? 'checked' : ''}> another distributor</label>
              <label><input type="radio" name="r${l.id}" value="short" ${t.rest === 'short' ? 'checked' : ''}> short in market</label></div>` : ''}</td></tr>`;
      }).join('')}</table></div>
      <div class="row" style="margin:8px 0"><button class="btn ghost small" id="mshort">Mark ticked as short…</button><span class="muted small">${shown.length} medicine(s) left in ${esc(areaName(S.area))}</span></div>`
      : `<p class="empty">Nothing left to order${S.area ? ` in ${esc(areaName(S.area))}` : ''}${S.odate || S.sdate ? ' for these dates' : ''}. 👍</p>`}
    ${d ? `<div class="ocard dcard">
      <div class="ohead"><b>Order to ${esc(d.name)} — ${ticked.length} medicine(s)</b><span class="muted small">${fmtNum(ticked.reduce((s, l) => s + Number(S.tick.get(l.id).qty || 0), 0))} qty</span></div>
      ${ticked.map((l) => `<div class="oline"><div class="oname">${esc(l.order_no)} · ${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')}</span></div><div class="oqty">${fmtNum(S.tick.get(l.id).qty)}</div></div>`).join('') || '<p class="muted small">Tick the medicines he has in the list above.</p>'}
      <div class="pgrid">
        <label class="field"><span>Invoice no / Order ID (optional)</span><input id="pi" value="${esc(S.invoice)}"></label>
        <label class="field"><span>Order via</span><select id="pv">${Object.entries(VIA).filter(([v]) => v !== 'whatsapp').map(([v, l]) => opt(v, l, S.via)).join('')}</select></label>
        <label class="field"><span>Delivery</span><select id="pd">
          ${pilots.map((p) => `<option value="p:${p.id}" ${S.deliv === 'pilot' && String(S.pilot) === String(p.id) ? 'selected' : ''}>Delivery boy: ${esc(p.name)}${p.area ? ` (${esc(areaName(p.area))})` : ''}</option>`).join('')}
          <option value="porter" ${S.deliv === 'porter' ? 'selected' : ''}>Porter</option>
          <option value="direct" ${S.deliv === 'direct' ? 'selected' : ''}>Distributor delivers directly</option></select></label>
        ${S.deliv === 'porter' ? `<label class="field"><span>Porter name / booking</span><input id="pp" value="${esc(S.porter)}"></label>` : ''}
        <button class="btn primary" id="pgo" ${ticked.length ? '' : 'disabled'}>Place order</button>
      </div></div>` : ''}
    <h3 class="sub">Placed today (${placed.length})</h3>
    ${placed.length ? `<div class="scroll"><table class="tbl compact"><tr><th>Arrangement no</th><th>Distributor</th><th>Area</th><th>Invoice / Order ID</th><th class="num">Meds</th><th>Started</th><th>Placed</th><th>Took</th><th>By</th><th>Delivery</th><th></th></tr>
      ${placed.map((o) => `<tr class="prow" data-o="${o.id}"><td><b>${esc(o.arr_no || '')}</b></td><td>${esc(o.distributor || '')}</td><td>${esc(areaName(o.warehouse_id))}</td><td>${esc(o.invoice_no || '—')}</td><td class="num">${o.lines}</td>
        <td>${hm(o.started_at)}</td><td>${hm(o.placed_at)}</td><td>${o.started_at ? dur((Date.parse(o.placed_at) - Date.parse(o.started_at)) / 60000) : ''}</td><td>${esc(o.by_name || '')}</td>
        <td>${o.delivery === 'direct' ? 'Distributor direct' : o.delivery === 'porter' ? `Porter: ${esc(o.porter || '')}` : esc(o.pilot || '')}</td>
        <td>${o.delivery === 'direct' ? '' : `<button class="btn ghost small" data-wa="${o.id}">${o.delivery === 'pilot' ? '💬 WhatsApp' : 'Copy message'}</button>`}</td></tr>
        ${S.openRow === o.id ? `<tr><td colspan="11" class="small">${(o.items || []).map((i) => `${esc(i.order_no)} · ${esc(i.customer || '')} · ${esc(i.item)} ×${fmtNum(i.qty)}`).join('<br>')}</td></tr>` : ''}`).join('')}</table></div>`
      : '<p class="muted small">No distributor orders placed yet today.</p>'}`;

  const redraw = () => drawPlace(el);
  $('#rf', el).onclick = redraw;
  $('#fo', el).onchange = (e) => { S.odate = e.target.value; redraw(); };
  $('#fs', el).onchange = (e) => { S.sdate = e.target.value; redraw(); };
  $('#fv', el).onchange = (e) => { S.via = e.target.value; redraw(); };
  $('#fa', el).onchange = (e) => { releaseAll(); S.area = e.target.value; S.pilot = ''; redraw(); };
  $('#fd', el).onchange = (e) => {
    const nd = distByName(e.target.value);
    if (!nd) { if (e.target.value.trim()) toast('Choose the distributor from the list', 'error'); return; }
    if (nd.name !== S.dist) { releaseAll(); S.dist = nd.name; S.started = new Date().toISOString(); S.invoice = ''; }
    redraw();
  };
  $$('.tk', el).forEach((c) => (c.onchange = async () => {
    const id = Number(c.closest('tr').dataset.id), l = lines.find((x) => x.id === id);
    if (c.checked) {
      if (others[id] && !(await confirmBox({ title: 'Someone else is ordering this', html: `<p>${esc(others[id])} has ticked <b>${esc(l.item_name)}</b> for #${esc(l.order_no)} right now. Tick it anyway?</p>`, ok: 'Tick anyway' }))) { c.checked = false; return; }
      S.tick.set(id, { qty: Number(l.qty) || 1, rest: '' });
    } else S.tick.delete(id);
    call('ops_claim', { p_ids: [id], p_on: c.checked }).then((o) => { others = o; }).catch(() => {});
    redraw();
  }));
  $$('.oq', el).forEach((i) => (i.onchange = () => {
    const id = Number(i.closest('tr').dataset.id), l = lines.find((x) => x.id === id), t = S.tick.get(id);
    let v = Math.round(Number(i.value));
    if (!(v > 0)) { toast('Qty must be more than 0 — untick it if he has none', 'error'); v = t.qty; }
    if (l.qty != null && v > Number(l.qty)) { toast(`Only ${fmtNum(l.qty)} needed`, 'error'); v = Number(l.qty); }
    t.qty = v; if (v >= Number(l.qty)) t.rest = '';
    redraw();
  }));
  $$('.rest input', el).forEach((r) => (r.onchange = () => { S.tick.get(Number(r.closest('tr').dataset.id)).rest = r.value; }));
  if ($('#pi', el)) $('#pi', el).oninput = (e) => { S.invoice = e.target.value; };
  if ($('#pv', el)) $('#pv', el).onchange = (e) => { S.via = e.target.value; };
  if ($('#pp', el)) $('#pp', el).oninput = (e) => { S.porter = e.target.value; };
  if ($('#pd', el)) $('#pd', el).onchange = (e) => {
    const v = e.target.value;
    if (v.startsWith('p:')) { S.deliv = 'pilot'; S.pilot = v.slice(2); } else S.deliv = v;
    redraw();
  };
  $$('[data-wa]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); notifyDialog(Number(b.dataset.wa), true); }));
  $$('.prow', el).forEach((r) => (r.onclick = () => { S.openRow = S.openRow === Number(r.dataset.o) ? null : Number(r.dataset.o); redraw(); }));
  if ($('#mshort', el)) $('#mshort', el).onclick = async () => {
    const ids = [...S.tick.keys()].filter((id) => shown.some((l) => l.id === id));
    if (!ids.length) return toast('Tick the medicines that no distributor has', 'error');
    const names = ids.map((id) => lines.find((l) => l.id === id).item_name);
    if (!(await confirmBox({ title: 'Mark as short in market?', html: `<p>${names.map(esc).join(', ')}</p><p class="small">They move to <b>Short</b>, where you tell the customer (WhatsApp / call + screenshot).</p>`, ok: 'Mark short' }))) return;
    try { await call('ops_short', { p_ids: ids }); ids.forEach((id) => S.tick.delete(id)); toast('Moved to Short — tell the customer'); redraw(); }
    catch (e) { toast(e.message, 'error'); }
  };
  if ($('#pgo', el)) $('#pgo', el).onclick = async () => {
    const pick = ticked.map((l) => ({ id: l.id, qty: S.tick.get(l.id).qty, rest: S.tick.get(l.id).rest || null }));
    const miss = ticked.find((l) => l.qty != null && S.tick.get(l.id).qty < Number(l.qty) && !S.tick.get(l.id).rest);
    if (miss) return toast(`${miss.item_name}: choose what to do with the ${fmtNum(miss.qty - S.tick.get(miss.id).qty)} still needed`, 'error');
    if (S.deliv === 'pilot' && !S.pilot) return toast('Choose the delivery boy', 'error');
    if (S.deliv === 'porter' && !S.porter.trim()) return toast('Type the porter name / booking', 'error');
    $('#pgo', el).disabled = true;
    try {
      const r = await call('ops_place', { p_warehouse_id: Number(S.area), p_distributor_id: d.id, p_started: S.started, p_invoice: S.invoice,
        p_via: S.via, p_delivery: S.deliv, p_pilot: S.deliv === 'pilot' ? S.pilot : null, p_porter: S.porter, p_lines: pick });
      if (r.taken) {
        r.taken.forEach((x) => S.tick.delete(x.id));
        await confirmBox({ title: 'Already done by someone else', ok: 'OK', cancel: 'Close',
          html: `<p>Nothing was placed. These were ordered or marked short by someone else after you opened the list:</p>
            <p>${r.taken.map((x) => `${esc(x.name)} (#${esc(x.order_no)}) — ${x.short ? 'short' : `to ${esc(x.dist || '')}`} by ${esc(x.by || '')}`).join('<br>')}</p>
            <p class="small">They are unticked. Check the rest and place again.</p>` });
        return redraw();
      }
      S.tick.clear(); S.invoice = ''; S.porter = ''; S.dist = ''; S.started = null;
      redraw();
      notifyDialog(r.order_id);
    } catch (e) { toast(e.message, 'error'); $('#pgo', el).disabled = false; }
  };
  // live timer + who else is ticking (every 20 s)
  timer = setInterval(() => { const t = document.getElementById('tmr'); if (!t || !el.isConnected) return clearInterval(timer); t.textContent = `Started ${hm(S.started)} · ${dur(minsSince(S.started))}`; }, 15000);
  poll = setInterval(async () => {
    if (!el.isConnected) return clearInterval(poll);
    if (document.visibilityState !== 'visible' || document.querySelector('.modal-wrap') || document.activeElement?.matches('input,select')) return;
    try {
      const o = await call('ops_claims_now');
      if (JSON.stringify(o) !== JSON.stringify(others)) redraw();
    } catch { /* next time */ }
  }, 20000);
}

function releaseAll() {
  if (S.tick.size) call('ops_claim', { p_ids: [...S.tick.keys()], p_on: false }).catch(() => {});
  S.tick.clear();
}

// after placing: tell the delivery boy (WhatsApp) or copy the message for the porter
async function notifyDialog(id, again = false) {
  let o;
  try { o = await call('ops_order_info', { p_id: id }); } catch { o = null; }
  if (!o) { toast('Order placed'); return; }
  const items = (o.items || []).map((i) => `• ${i.item}${i.pack ? ` (${i.pack})` : ''} × ${fmtNum(i.qty)}`).join('\n');
  const msg = `🛵 New pickup ${o.arr_no}\n${o.distributor || ''}${o.invoice_no ? ` (Inv ${o.invoice_no})` : ''}\nFor: ${areaName(o.warehouse_id)}\n${items}\n\nOpen Rio Purchase App → Pickups`;
  if (o.delivery === 'direct') { toast(`Placed: ${o.arr_no} — ${o.distributor} will deliver`); return; }
  const who = o.delivery === 'pilot' ? o.pilot : `Porter ${o.porter || ''}`;
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal"><h3>${again ? 'Send again' : '✅ Placed'}: ${esc(o.arr_no)}</h3>
    <p class="small">${esc(o.distributor || '')} · ${(o.items || []).length} medicine(s) · ${esc(who || '')}${o.pilot_mobile ? ` (${esc(o.pilot_mobile)})` : ''}</p>
    <div class="msg">${esc(msg)}</div>
    ${o.delivery === 'pilot' && !o.pilot_mobile ? `<p class="note warn small">${esc(o.pilot || 'This delivery boy')} has no mobile number yet — Admin can add it in the purchase app → Users. You can copy the message for now.</p>` : ''}
    <div class="row wrap">
      ${o.delivery === 'pilot' && o.pilot_mobile ? `<a class="btn primary" target="_blank" rel="noopener" href="${waLink(o.pilot_mobile, msg)}" data-x="sent">💬 Send to ${esc(o.pilot)} on WhatsApp</a>` : ''}
      <button class="btn" data-x="copy">Copy message</button><button class="btn ghost" data-x="no">Close</button></div></div>`;
  document.body.appendChild(wrap);
  wrap.onclick = async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (e.target === wrap || x === 'no') return wrap.remove();
    if (x === 'copy') { try { await navigator.clipboard.writeText(msg); toast('Message copied'); } catch { toast('Could not copy — select the text and copy', 'error'); } }
    if (x === 'sent') setTimeout(() => wrap.remove(), 300);
  };
}
