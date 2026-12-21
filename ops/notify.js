// Ready WhatsApp message for the delivery boy (after placing, re-sending, or moving pickups).
import { esc, toast, fmtNum } from '../js/ui.js';
import { call, areaName, waLink } from './lib.js';

// orderIds: distributor orders (ops_orders.id) going to the same delivery boy
export async function notifyOrders(orderIds, { again = false, morning = false, moved = false } = {}) {
  const infos = [];
  for (const id of orderIds) { try { const o = await call('ops_order_info', { p_id: id }); if (o) infos.push(o); } catch { /* skip */ } }
  if (!infos.length) { toast('Saved'); return; }
  const o0 = infos[0];
  if (infos.every((o) => o.delivery === 'direct')) { toast(`Placed: ${o0.arr_no} — ${o0.distributor} will deliver`); return; }
  const block = (o) => `${o.arr_no} · ${o.distributor || ''}${o.invoice_no ? ` (Inv ${o.invoice_no})` : ''}\n${(o.items || []).map((i) => `• ${i.item}${i.pack ? ` (${i.pack})` : ''} × ${fmtNum(i.qty)}`).join('\n')}`;
  const head = infos.length > 1 ? `🛵 ${infos.length} pickups for you${moved ? ' (moved to you)' : ''}` : `🛵 ${moved ? 'Pickup moved to you' : 'New pickup'} ${o0.arr_no}`;
  const msg = `${head}\nFor: ${areaName(o0.warehouse_id)}${morning ? '\nPick up tomorrow morning (from 9 am)' : ''}\n\n${infos.map(block).join('\n\n')}\n\nOpen Rio Purchase App → Pickups`;
  const who = o0.delivery === 'pilot' ? o0.pilot : `Porter ${o0.porter || ''}`;
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal"><h3>${moved ? 'Moved' : again ? 'Send again' : '✅ Placed'}: ${esc(infos.map((o) => o.arr_no).join(', '))}</h3>
    <p class="small">${esc(who || '')}${o0.pilot_mobile ? ` (${esc(o0.pilot_mobile)})` : ''}</p>
    <div class="msg">${esc(msg)}</div>
    ${o0.delivery === 'pilot' && !o0.pilot_mobile ? `<p class="note warn small">${esc(o0.pilot || 'This delivery boy')} has no mobile number yet — Admin can add it in the purchase app → Users. You can copy the message for now.</p>` : ''}
    <div class="row wrap">
      ${o0.delivery === 'pilot' && o0.pilot_mobile ? `<a class="btn primary" target="_blank" rel="noopener" href="${waLink(o0.pilot_mobile, msg)}" data-x="sent">💬 Send to ${esc(o0.pilot)} on WhatsApp</a>` : ''}
      <button class="btn" data-x="copy">Copy message</button><button class="btn ghost" data-x="no">Close</button></div></div>`;
  document.body.appendChild(wrap);
  wrap.onclick = async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (e.target === wrap || x === 'no') return wrap.remove();
    if (x === 'copy') { try { await navigator.clipboard.writeText(msg); toast('Message copied'); } catch { toast('Could not copy — select the text and copy', 'error'); } }
    if (x === 'sent') setTimeout(() => wrap.remove(), 300);
  };
}
