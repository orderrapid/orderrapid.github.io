// Place order: call one distributor, type the qty he gives, place one order. Placed lines leave the list.
import { esc, $, $$, toast, fmtNum, confirmBox } from '../js/ui.js';
import { lightStart, lightEnd } from './work.js';
import { ops, areaName, call, opt, VIA, hm, dur, minsSince, promise, lateBy, attention, waLink, fileUrl, target } from './lib.js';
import { loadBoard } from './field.js';
import { notifyOrders } from './notify.js';
import { billCheckBox } from './billcheck.js';

const S = { when: new Date().getHours() >= 20 || new Date().getHours() < 7 ? 'morning' : 'now', area: '', odate: '', sdate: '', via: 'call', dist: '', started: null, tick: new Map(), deliv: '', pilot: '', porter: '', invoice: '', openRow: null, eta: '', extra: [] };
let others = {};            // line id → name of who else is ticking it
let lines = [], timer = null, poll = null;

const dt = (ts) => { if (!ts) return ''; const d = new Date(ts); return `${d.getDate()} ${d.toLocaleString('en-IN', { month: 'short' })}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`; };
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
  const pilots = ops.pilots.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));   // delivery boys have no area — choose each time
  const shortN = all.filter((l) => l.status === 'short' && (!l.informed_at || l.proof_status === 'rejected')).length;
  // picked up by a delivery boy, not yet cross-checked by the purchase team
  const xc = new Map();
  all.filter((l) => l.place_id && l.pk_picked_at && !l.o_crosscheck_at && l.status !== 'cancelled' && minsSince(l.pk_picked_at) < 2880)
    .forEach((l) => { if (!xc.has(l.place_id)) xc.set(l.place_id, []); xc.get(l.place_id).push(l); });
  // distributor delivers directly / porter: check the bill in the distributor's software or from the warehouse photo
  const dc = new Map();
  all.filter((l) => l.place_id && l.status === 'open' && l.stage === 6 && !l.o_crosscheck_at && !l.pk_picked_at && (l.delivery === 'direct' || l.delivery === 'porter' || (l.porter && !l.pilot_id)) && minsSince(l.placed_at) < 4320)
    .forEach((l) => { if (!dc.has(l.place_id)) dc.set(l.place_id, []); dc.get(l.place_id).push(l); });

  el.innerHTML = `
    <div class="ohdr"><h2>Place order</h2>${shortN ? `<a class="btn ghost small" href="#/short">Short — tell customer (${shortN})</a>` : ''}<button class="btn ghost small" id="rf">Refresh</button></div>
    ${xc.size ? `<div class="ocard xcheck"><div class="ohead"><b>Cross-check — picked up (${xc.size})</b><span class="muted small">check the bill / qty; anything less is already back in the list below</span></div>
      ${[...xc.values()].map((ls) => { const l0 = ls[0], m = minsSince(l0.pk_picked_at), sh = ls.filter((l) => l.pickup_short);
        return `<div class="oline"><div class="oname"><b>${esc(l0.arr_no || '')}</b> <span class="muted small">${esc(l0.dist_name || '')} · ${esc(areaName(l0.warehouse_id))} · ${esc(l0.pk_picked_by || '')} picked ${hm(l0.pk_picked_at)} · ${ls.length} med(s)</span>
          ${sh.map((l) => `<div class="chip warn small">${esc(l.item_name)}: got ${fmtNum(l.picked_qty)} of ${fmtNum(Number(l.qty) + Number(l.pickup_short))}</div>`).join('')}
          <div class="muted small">${ls.map((l) => `${esc(l.item_name)} ×${fmtNum(l.picked_qty ?? l.qty)}`).join(', ')}</div></div>
          <div class="oact">${m > target('crosscheck') ? `<span class="chip bad">Late ${dur(m - target('crosscheck'))}</span>` : `<span class="chip">${dur(m)}</span>`}
            ${l0.bill_path ? `<button class="btn ghost small" data-bp="${esc(l0.bill_path)}">Bill photo</button>` : ''}
            <button class="btn small" data-xcb="${l0.place_id}">🧾 Check bill</button></div></div>`; }).join('')}</div>` : ''}
    ${dc.size ? `<div class="ocard xcheck"><div class="ohead"><b>Bill check — distributor direct / porter (${dc.size})</b><span class="muted small">check in the distributor's software or from the warehouse photo; anything missing goes back to the list below</span></div>
      ${[...dc.values()].map((ls) => { const l0 = ls[0];
        return `<div class="oline"><div class="oname"><b>${esc(l0.arr_no || '')}</b> <span class="muted small">${esc(l0.dist_name || '')} · ${esc(areaName(l0.warehouse_id))} · ${l0.delivery === 'direct' ? 'distributor direct' : `porter ${esc(l0.porter || '')}`} · placed ${hm(l0.placed_at)} by ${esc(l0.placed_by || '')}${l0.o_wh_received_at ? ' · <b>received at warehouse</b>' : ''}</span>
          <div class="muted small">${ls.map((l) => `${esc(l.item_name)} ×${fmtNum(l.qty)}`).join(', ')}</div></div>
          <div class="oact">${l0.placed_by === ops.me.name ? '<span class="chip small">Your order</span>' : ''}<button class="btn small" data-xcb="${l0.place_id}">🧾 Check bill</button></div></div>`; }).join('')}</div>` : ''}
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
      ${d && S.started ? `<span class="chip warn" id="tmr">Started ${hm(S.started)} · ${dur(minsSince(S.started))}</span>` : '<span class="muted small">choose him, then type the qty he gives</span>'}
    </div>
    ${shown.length ? `<div class="scroll"><table class="tbl compact ptab">
      <tr><th>Order #</th><th>Order Date &amp; Time</th><th>Scheduled Date &amp; Time</th><th>Customer Name</th><th>Customer Phone</th><th>Item Name</th><th>Pack Size</th><th class="num">Qty</th><th>Ordering qty (type)</th><th></th></tr>
      ${shown.map((l) => {
        const t = S.tick.get(l.id), who = others[l.id], pr = promise(l), att = attention(l);
        const less = t && l.qty != null && Number(t.qty) < Number(l.qty);
        return `<tr data-id="${l.id}" class="${t ? 'on' : ''} ${less ? 'qwarn' : ''}">
          <td>${esc(l.order_no)}</td><td class="nowrap">${dt(l.rio_created_at) || '<span class="muted">—</span>'}</td>
          <td class="nowrap ${pr ? (pr.cls === 'bad' ? 'bad-text' : pr.cls === 'warn' ? 'warn-text' : '') : ''}">${l.scheduled_at ? dt(l.scheduled_at) : '<span class="muted">Unscheduled</span>'}</td>
          <td>${esc(l.customer || '')}${l.rx ? ' <span class="chip info">Rx</span>' : ''}</td><td>${esc(l.phone || '')}</td>
          <td>${esc(l.item_name)}${l.split_from ? ' <span class="chip">rest</span>' : ''}${att.map((a) => `<div class="chip bad small">${esc(a)}${l.problem_note ? ` — ${esc(l.problem_note)}` : ''}</div>`).join('')}
            ${pr && pr.cls !== 'ok' ? `<div class="chip ${pr.cls} small">${esc(pr.left < 0 ? `Late ${dur(-pr.left)}` : `${dur(pr.left)} left`)}</div>` : ''}${l.rio_dist ? `<div class="muted small">Rio: ${esc(l.rio_dist)}</div>` : ''}</td>
          <td>${esc(l.pack || '')}</td><td class="num"><b>${fmtNum(l.qty)}</b></td>
          <td><input type="number" class="oq" min="0" step="1" inputmode="numeric" value="${t ? t.qty : ''}" placeholder="—" data-need="${l.qty ?? ''}" ${d ? '' : 'disabled title="Choose the distributor you are calling first"'}>
            ${less ? `<div class="small warn-text">less than needed (${fmtNum(l.qty)})</div>` : ''}</td>
          <td class="small">${who ? `<span class="muted">${esc(who)} is ordering this</span>` : ''}
            ${t ? '' : `<button type="button" class="linkbtn small" data-sh="${l.id}">Short in market?</button>`}
            ${less ? `<div class="rest"><b>${fmtNum(l.qty - t.qty)} more needed:</b>
              <label><input type="radio" name="r${l.id}" value="another" ${t.rest === 'another' ? 'checked' : ''}> another distributor</label>
              <label><input type="radio" name="r${l.id}" value="short" ${t.rest === 'short' ? 'checked' : ''}> short in market</label></div>` : ''}</td></tr>`;
      }).join('')}</table></div>
      <div class="row" style="margin:8px 0"><span class="muted small">${shown.length} medicine(s) left in ${esc(areaName(S.area))}</span></div>`
      : `<p class="empty">Nothing left to order${S.area ? ` in ${esc(areaName(S.area))}` : ''}${S.odate || S.sdate ? ' for these dates' : ''}. 👍</p>`}
    ${d ? `<div class="ocard dcard">
      <div class="ohead"><b>Order to ${esc(d.name)} — ${ticked.length} medicine(s)</b><span class="muted small">${fmtNum(ticked.reduce((s, l) => s + Number(S.tick.get(l.id).qty || 0), 0))} qty</span></div>
      ${ticked.map((l) => `<div class="oline"><div class="oname">${esc(l.order_no)} · ${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')}</span></div><div class="oqty">${fmtNum(S.tick.get(l.id).qty)}</div></div>`).join('') || '<p class="muted small">Type the qty he gives in the list above.</p>'}
      ${S.extra.map((x, i) => `<div class="oline"><div class="oname">${esc(x.name)} <span class="muted small">${esc(x.pack || '')}</span> <span class="chip warn small">Extra — minimum order</span></div>
        <div class="oqty"><input type="number" class="xq" data-i="${i}" min="1" step="1" value="${x.qty}"> <button class="btn ghost small" data-xr="${i}" aria-label="Remove">✕</button></div></div>`).join('')}
      <div class="xadd"><input id="xs" placeholder="+ Add extra item (for stock) — type medicine name" autocomplete="off"><div id="xl" class="xlist"></div></div>
      <div class="pgrid">
        <label class="field"><span>Expected delivery</span><select id="pe"><option value="">Choose…</option>${opt('same', 'Same day', S.eta)}${opt('next', 'Next day', S.eta)}</select></label>
        <label class="field"><span>Invoice no / Order ID (optional)</span><input id="pi" value="${esc(S.invoice)}"></label>
        <label class="field"><span>Order via</span><select id="pv">${Object.entries(VIA).filter(([v]) => v !== 'whatsapp').map(([v, l]) => opt(v, l, S.via)).join('')}</select></label>
        <label class="field"><span>Delivery</span><select id="pd"><option value="">Choose…</option>
          <option value="open" ${S.deliv === 'open' ? 'selected' : ''}>🆕 Delivery boys pick themselves (recommended)</option>
          ${pilots.map((p) => `<option value="p:${p.id}" ${S.deliv === 'pilot' && String(S.pilot) === String(p.id) ? 'selected' : ''}>Delivery boy: ${esc(p.name)}</option>`).join('')}
          <option value="porter" ${S.deliv === 'porter' ? 'selected' : ''}>Porter</option>
          <option value="direct" ${S.deliv === 'direct' ? 'selected' : ''}>Distributor delivers directly</option></select></label>
        ${S.deliv === 'porter' ? `<label class="field"><span>Porter name / booking</span><input id="pp" value="${esc(S.porter)}"></label>` : ''}
        ${S.deliv !== 'direct' ? `<label class="field"><span>Pick up</span><select id="pm">${opt('now', 'Now', S.when)}${opt('morning', 'Tomorrow morning (from 9 am)', S.when)}</select></label>` : ''}
        <button class="btn primary" id="pgo" ${ticked.length ? '' : 'disabled'}>Place order</button>
      </div></div>` : ''}
    <h3 class="sub">Placed today (${placed.length})</h3>
    ${placed.length ? `<div class="scroll"><table class="tbl compact"><tr><th>Arrangement no</th><th>Distributor</th><th>Area</th><th>Invoice / Order ID</th><th class="num">Meds</th><th>Started</th><th>Placed</th><th>Took</th><th>By</th><th>Delivery</th><th></th></tr>
      ${placed.map((o) => `<tr class="prow" data-o="${o.id}"><td><b>${esc(o.arr_no || '')}</b></td><td>${esc(o.distributor || '')}</td><td>${esc(areaName(o.warehouse_id))}</td><td>${esc(o.invoice_no || '—')}</td><td class="num">${o.lines}</td>
        <td>${hm(o.started_at)}</td><td>${hm(o.placed_at)}</td><td>${o.started_at ? dur((Date.parse(o.placed_at) - Date.parse(o.started_at)) / 60000) : ''}</td><td>${esc(o.by_name || '')}</td>
        <td>${o.delivery === 'direct' ? 'Distributor direct' : o.delivery === 'porter' ? `Porter: ${esc(o.porter || '')}` : o.pilot ? esc(o.pilot) : '<span class="chip warn small">Open — for delivery boys</span>'}</td>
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
    if (nd.name !== S.dist) { releaseAll(); S.dist = nd.name; S.started = new Date().toISOString(); S.invoice = ''; lightStart('ordering', nd.name); }
    redraw();
  };
  // typing the qty selects the medicine for the distributor being called; empty / 0 = not ordered
  $$('.oq', el).forEach((i) => {
    i.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); } };
    i.onchange = async () => {
      const id = Number(i.closest('tr').dataset.id), l = lines.find((x) => x.id === id), t = S.tick.get(id);
      const all = $$('.oq:not([disabled])', el), next = all[all.indexOf(i) + 1]?.closest('tr')?.dataset.id;
      let v = Math.max(Math.round(Number(i.value) || 0), 0);
      if (!v) {
        if (t) { S.tick.delete(id); call('ops_claim', { p_ids: [id], p_on: false }).then((o) => { others = o; }).catch(() => {}); }
      } else {
        if (l.qty != null && v > Number(l.qty)) { toast(`${l.item_name}: only ${fmtNum(l.qty)} needed for this customer — set to ${fmtNum(l.qty)}`, 'error'); v = Number(l.qty); }
        if (!t) {
          if (others[id] && !(await confirmBox({ title: 'Someone else is ordering this', html: `<p>${esc(others[id])} is ordering <b>${esc(l.item_name)}</b> for #${esc(l.order_no)} right now. Order it anyway?</p>`, ok: 'Order anyway' }))) { i.value = ''; return; }
          S.tick.set(id, { qty: v, rest: '' });
          call('ops_claim', { p_ids: [id], p_on: true }).then((o) => { others = o; }).catch(() => {});
        } else { t.qty = v; if (l.qty == null || v >= Number(l.qty)) t.rest = ''; }
      }
      await redraw();
      if (next) { const n = document.querySelector(`.ptab tr[data-id="${next}"] .oq`); n?.focus(); n?.select(); }
    };
  });
  $$('[data-sh]', el).forEach((b) => (b.onclick = async () => {
    const id = Number(b.dataset.sh), l = lines.find((x) => x.id === id);
    if (!(await confirmBox({ title: 'Mark as short in market?', html: `<p><b>${esc(l.item_name)}</b> for #${esc(l.order_no)} ${esc(l.customer || '')}</p><p class="small">It moves to <b>Short</b>, where you tell the customer (WhatsApp / call + screenshot).</p>`, ok: 'Mark short' }))) return;
    try { await call('ops_short', { p_ids: [id] }); toast('Moved to Short — tell the customer'); redraw(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  $$('.rest input', el).forEach((r) => (r.onchange = () => { S.tick.get(Number(r.closest('tr').dataset.id)).rest = r.value; }));
  if ($('#pi', el)) $('#pi', el).oninput = (e) => { S.invoice = e.target.value; };
  if ($('#pv', el)) $('#pv', el).onchange = (e) => { S.via = e.target.value; };
  if ($('#pp', el)) $('#pp', el).oninput = (e) => { S.porter = e.target.value; };
  if ($('#pm', el)) $('#pm', el).onchange = (e) => { S.when = e.target.value; };
  if ($('#pe', el)) $('#pe', el).onchange = (e) => { S.eta = e.target.value; };
  $$('.xq', el).forEach((i) => (i.onchange = () => { const v = Math.round(Number(i.value)); if (!(v > 0)) { toast('Qty must be more than 0', 'error'); i.value = S.extra[i.dataset.i].qty; return; } S.extra[i.dataset.i].qty = v; }));
  $$('[data-xr]', el).forEach((b) => (b.onclick = () => { S.extra.splice(Number(b.dataset.xr), 1); redraw(); }));
  const xs = $('#xs', el);
  if (xs) xs.oninput = () => {
    clearTimeout(xs._t);
    xs._t = setTimeout(async () => {
      const q = xs.value.trim(), box = $('#xl', el);
      if (q.length < 2) { box.innerHTML = ''; return; }
      try {
        const r = await call('ops_item_search', { p_q: q });
        if (xs.value.trim() !== q) return;
        box.innerHTML = r.length ? r.map((x) => `<button class="xopt" data-id="${x.id}" data-n="${esc(x.name)}" data-p="${esc(x.pack || '')}">${esc(x.name)} <span class="muted small">${esc(x.pack || '')}</span></button>`).join('') : '<div class="muted small" style="padding:6px">No medicine found</div>';
        $$('.xopt', box).forEach((o) => (o.onclick = () => {
          const id = Number(o.dataset.id);
          if (S.extra.some((x) => x.item_id === id)) return toast('Already added', 'error');
          S.extra.push({ item_id: id, name: o.dataset.n, pack: o.dataset.p, qty: 1 }); redraw();
          setTimeout(() => { const n = document.querySelector('.xq:last-of-type'); const all = document.querySelectorAll('.xq'); all[all.length - 1]?.focus(); all[all.length - 1]?.select(); }, 50);
        }));
      } catch (e) { box.innerHTML = `<div class="muted small">${esc(e.message)}</div>`; }
    }, 250);
  };
  if ($('#pd', el)) $('#pd', el).onchange = (e) => {
    const v = e.target.value;
    if (v.startsWith('p:')) { S.deliv = 'pilot'; S.pilot = v.slice(2); } else S.deliv = v;
    redraw();
  };
  $$('[data-xcb]', el).forEach((b) => (b.onclick = () => billCheckBox(all.filter((l) => String(l.place_id) === b.dataset.xcb && l.status !== 'cancelled'), () => redraw())));
  $$('[data-xc]', el).forEach((b) => (b.onclick = async () => { try { await call('ops_crosscheck', { p_order: Number(b.dataset.xc) }); toast('Cross-checked'); redraw(); } catch (e) { toast(e.message, 'error'); } }));
  $$('[data-bp]', el).forEach((b) => (b.onclick = async () => { const u = await fileUrl(b.dataset.bp); if (u) window.open(u, '_blank'); else toast('Photo not found', 'error'); }));
  $$('[data-wa]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); notifyOrders([Number(b.dataset.wa)], { again: true }); }));
  $$('.prow', el).forEach((r) => (r.onclick = () => { S.openRow = S.openRow === Number(r.dataset.o) ? null : Number(r.dataset.o); redraw(); }));
  if ($('#mshort', el)) $('#mshort', el).onclick = async () => {
    const ids = [...S.tick.keys()].filter((id) => shown.some((l) => l.id === id));
    if (!ids.length) return toast('Choose the medicines that no distributor has', 'error');
    const names = ids.map((id) => lines.find((l) => l.id === id).item_name);
    if (!(await confirmBox({ title: 'Mark as short in market?', html: `<p>${names.map(esc).join(', ')}</p><p class="small">They move to <b>Short</b>, where you tell the customer (WhatsApp / call + screenshot).</p>`, ok: 'Mark short' }))) return;
    try { await call('ops_short', { p_ids: ids }); ids.forEach((id) => S.tick.delete(id)); toast('Moved to Short — tell the customer'); redraw(); }
    catch (e) { toast(e.message, 'error'); }
  };
  if ($('#pgo', el)) $('#pgo', el).onclick = async () => {
    const pick = ticked.map((l) => ({ id: l.id, qty: S.tick.get(l.id).qty, rest: S.tick.get(l.id).rest || null }));
    const miss = ticked.find((l) => l.qty != null && S.tick.get(l.id).qty < Number(l.qty) && !S.tick.get(l.id).rest);
    if (miss) return toast(`${miss.item_name}: choose what to do with the ${fmtNum(miss.qty - S.tick.get(miss.id).qty)} still needed`, 'error');
    if (!S.eta) return toast('Choose the expected delivery (Same day / Next day)', 'error');
    if (!S.deliv) return toast('Choose the delivery (delivery boy / porter / distributor)', 'error');
    if (S.deliv === 'pilot' && !S.pilot) return toast('Choose the delivery boy', 'error');
    if (S.deliv === 'porter' && !S.porter.trim()) return toast('Type the porter name / booking', 'error');
    if (S.extra.length && !ticked.length) return toast('Type the qty for at least one customer medicine', 'error');
    // re-ordering a bounced medicine from the same distributor that bounced it
    const again = ticked.filter((l) => ['bounced', 'pickup short'].includes(l.problem) && d && (l.problem_note || '').toLowerCase().includes(String(d.name || '').toLowerCase()));
    if (again.length && !(await confirmBox({ title: 'Same distributor bounced it', ok: 'Order anyway', cancel: 'Choose another distributor',
      html: `<p><b>${esc(d.name)}</b> bounced ${again.map((l) => `<b>${esc(l.item_name)}</b>`).join(', ')} earlier. Order from them again?</p>` }))) return;
    $('#pgo', el).disabled = true;
    const morning = S.deliv !== 'direct' && S.when === 'morning';
    try {
      const r = await call('ops_place', { p_warehouse_id: Number(S.area), p_distributor_id: d.id, p_started: S.started, p_invoice: S.invoice,
        p_via: S.via, p_delivery: S.deliv === 'open' ? 'pilot' : S.deliv, p_pilot: S.deliv === 'pilot' ? S.pilot : null, p_porter: S.porter, p_lines: pick });
      if (r.taken) {
        r.taken.forEach((x) => S.tick.delete(x.id));
        await confirmBox({ title: 'Already done by someone else', ok: 'OK', cancel: 'Close',
          html: `<p>Nothing was placed. These were ordered or marked short by someone else after you opened the list:</p>
            <p>${r.taken.map((x) => `${esc(x.name)} (#${esc(x.order_no)}) — ${x.short ? 'short' : `to ${esc(x.dist || '')}`} by ${esc(x.by || '')}`).join('<br>')}</p>
            <p class="small">They are unticked. Check the rest and place again.</p>` });
        return redraw();
      }
      let ex = null;
      try { ex = await call('ops_after_place', { p_order: r.order_id, p_eta: S.eta, p_extra: S.extra.map((x) => ({ item_id: x.item_id, qty: x.qty })) }); }
      catch (e) { toast(`Order placed, but: ${e.message}`, 'error'); }
      if (ex?.extra) toast(`Placed + ${ex.extra} extra item(s) (PO ${ex.po})`);
      S.tick.clear(); S.invoice = ''; S.porter = ''; S.dist = ''; S.started = null; S.eta = ''; S.extra = [];
      lightEnd('ordering', 'placed');
      redraw();
      if (morning) { try { await call('ops_set_morning', { p_order: r.order_id }); } catch (e) { toast(e.message, 'error'); } }
      notifyOrders([r.order_id], { morning });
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

