// Bill check by the purchase team: delivery boy's bill photo at the distributor, or a distributor-direct / porter bill
// (checked in the distributor's software or from the warehouse photo). Anything less = bounced → back to Place order.
import { esc, $, $$, toast, fmtNum } from '../js/ui.js';
import { ops, call, fileUrl, hm, dur, minsSince, areaName, target } from './lib.js';

export const checkWaiting = (ls) => {
  const m = new Map();
  ls.filter((l) => l.status === 'open' && l.stage === 5 && l.o_billchk_at && !l.o_check_result)
    .forEach((l) => { if (!m.has(l.place_id)) m.set(l.place_id, []); m.get(l.place_id).push(l); });
  // the person who placed the order sees his own first
  return [...m.values()].sort((a, b) => (b[0].placed_by === ops.me.name) - (a[0].placed_by === ops.me.name) || Date.parse(a[0].o_billchk_at) - Date.parse(b[0].o_billchk_at));
};

export function billCheckBox(ls, done) {
  if (!ls || !ls.length) { toast('This order has nothing left to check — press Refresh', 'error'); return; }
  const l0 = ls[0], got0 = l0.o_billchk_got || {}, boy = !!l0.o_billchk_at;
  const photo = l0.o_billchk_photo || l0.bill_path || l0.o_wh_bill_path || '';
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal wide"><h3>🧾 Bill check — ${esc(l0.arr_no || '')} · ${esc(l0.dist_name || '')}</h3>
    <p class="small">${esc(areaName(l0.warehouse_id))} · ${boy ? `sent by <b>${esc(l0.o_billchk_by || '')}</b> ${hm(l0.o_billchk_at)} (${dur(minsSince(l0.o_billchk_at))} ago)${l0.pk_picked_at ? ` · picked ${hm(l0.pk_picked_at)}` : ' — he is waiting at the distributor'}` : l0.pk_picked_at ? `picked by <b>${esc(l0.pk_picked_by || '')}</b> ${hm(l0.pk_picked_at)} (no bill check before pickup)` : l0.delivery === 'direct' ? 'distributor delivers directly' : `porter ${esc(l0.porter || '')}`}${l0.placed_by ? ` · placed by ${esc(l0.placed_by)}` : ''}</p>
    ${photo ? `<div class="bcphoto"><img id="bcimg" alt="bill photo"><a href="#" id="bcopen" class="small">Open full size</a></div>` : '<p class="muted small">No bill photo — check in the distributor\'s software.</p>'}
    <table class="tbl compact"><tr><th>Medicine</th><th class="num">Ordered</th><th class="num">${boy ? 'Got (he says)' : ''}</th><th class="num">Came</th></tr>
      ${ls.map((l) => `<tr><td>${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')}</span></td><td class="num">${fmtNum(l.qty)}</td>
        <td class="num">${boy ? fmtNum(got0[l.id] ?? l.qty) : ''}</td>
        <td class="num">${l.stage > 6 || l.status !== 'open' ? '<span class="muted small">at warehouse ✔</span>' : `<input type="number" min="0" step="1" class="bcq" data-id="${l.id}" data-q="${l.qty}" value="${got0[l.id] ?? l.qty}" style="width:64px">`}</td></tr>`).join('')}</table>
    <div class="row wrap"><label class="field inline"><span>Checked from</span><select id="bcvia">
      ${(boy || l0.pk_picked_at ? ['bill photo', 'distributor software', 'warehouse photo'] : ['distributor software', 'warehouse photo', 'bill photo']).map((v) => `<option>${v}</option>`).join('')}</select></label>
      <label class="field inline" style="flex:1"><span>Note</span><input id="bcnote" placeholder="optional"></label></div>
    <p class="muted small" id="bcsum"></p>
    <div class="modal-actions"><button class="btn ghost" data-x="no">Close</button><button class="btn primary" data-x="yes" id="bcok">✔ All OK</button></div></div>`;
  document.body.appendChild(wrap);
  const sum = () => { const sh = $$('.bcq', wrap).filter((i) => Number(i.value) < Number(i.dataset.q));
    $('#bcok', wrap).textContent = sh.length ? `⚠ Save — ${sh.length} bounced` : `✔ All OK${boy ? ' — he can take it' : ''}`;
    $('#bcsum', wrap).textContent = sh.length ? `Bounced medicines go back to Place order to order again (not from ${l0.dist_name || 'this distributor'}).` : ''; };
  $$('.bcq', wrap).forEach((i) => (i.oninput = sum)); sum();
  if (photo) fileUrl(photo).then((u) => { if (u) { $('#bcimg', wrap).src = u; $('#bcopen', wrap).onclick = (e) => { e.preventDefault(); window.open(u, '_blank'); }; } });
  wrap.onclick = async (ev) => {
    const x = ev.target.closest('[data-x]')?.dataset.x;
    if (ev.target === wrap || x === 'no') return wrap.remove();
    if (x !== 'yes') return;
    const got = {};
    for (const i of $$('.bcq', wrap)) { const q = Number(i.value); if (q < 0 || q > Number(i.dataset.q)) return toast('"Came" must be between 0 and the ordered qty', 'error'); got[i.dataset.id] = q; }
    const btn = ev.target; btn.disabled = true;
    try {
      const r = await call('ops_bill_check', { p_order: Number(l0.place_id), p_got: got, p_via: $('#bcvia', wrap).value, p_note: $('#bcnote', wrap).value });
      wrap.remove(); toast(r?.short ? `Saved — ${r.short} bounced, back in Place order${boy ? ' after he picks up' : ''}` : 'Bill checked — all OK'); done && done();
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  };
}
