// Phone screens: Pilot (pickups) and Store team (check → call → hand to pickers).
// The board uses the same pieces for the office team.
import { esc, $, $$, toast, confirmBox, fmtNum } from '../js/ui.js';
import { sb, check } from '../js/db.js';
import { notifyOrders } from './notify.js';
import { ops, role, isOffice, areaName, distName, byOrder, waitInfo, lateBy, minsSince, dur, hm, promise, attention,
  telLink, call, opt, uploadImage, fileUrl, PROBLEMS, target } from './lib.js';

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

// ---------- store-team lists (also used on the board) ----------
// mode: wh (6) | wait (7) | call (8) | disp (9) | handed (10)
export function storeList(el, lines, mode, reload) {
  const st = { wh: 6, wait: 7, call: 8, disp: 9, handed: 10 }[mode];
  const sel = lines.filter((l) => l.status === 'open' && l.stage === st);
  if (!sel.length) {
    el.innerHTML = `<p class="empty">${{ wh: 'Nothing to check — no medicines brought in yet.', wait: 'Nothing waiting.', call: 'No customer to call right now.',
      disp: 'Nothing to hand over.', handed: 'Nothing handed over today.' }[mode]}</p>`;
    return;
  }
  const orders = byOrder(sel).sort((a, b) => Math.max(...b.lines.map(lateBy)) - Math.max(...a.lines.map(lateBy)));
  el.innerHTML = orders.map((o) => {
    const ids = o.lines.map((l) => l.id).join(',');
    let foot = '';
    if (mode === 'wh') foot = `<div class="row"><button class="btn" data-a="wrong" data-ids="${ids}">Wrong / not received</button><button class="btn primary" data-a="ok" data-ids="${ids}">All checked OK</button></div>`;
    if (mode === 'call') foot = `<a class="btn primary wide" href="${telLink(o.phone)}" data-a="dial" data-ids="${ids}">📞 Call ${esc(o.phone || '')}</a>
      <div class="row"><button class="btn" data-a="collect" data-ids="${ids}">Will collect</button><button class="btn" data-a="deliver" data-ids="${ids}">Deliver</button>
      <button class="btn" data-a="no_answer" data-ids="${ids}">No answer</button></div>
      ${o.lines[0].call_tries ? `<p class="muted small">Tried ${o.lines[0].call_tries} time(s), last ${hm(o.lines[0].last_call_at)}</p>` : ''}`;
    if (mode === 'disp') foot = `<p class="muted small">Customer: ${esc({ collect: 'will collect', deliver: 'deliver' }[o.lines[0].call_result] || '')}</p>
      <button class="btn primary wide" data-a="dispatch" data-ids="${ids}">Handed to picker team</button>`;
    if (mode === 'wait') foot = `<p class="muted small">Waiting for: ${esc([...new Set(lines.filter((x) => x.order_no === o.order_no && x.warehouse_id === o.warehouse_id && x.stage < 7 && ['open', 'short'].includes(x.status)).map((x) => `${x.item_name} (${waitInfo(x).label})`))].join(', ') || '—')}</p>`;
    if (mode === 'handed') foot = `<p class="muted small">Handed ${hm(o.lines[0].dispatched_at)} by ${esc(o.lines[0].dispatched_by || '')}${o.lines[0].in_rio ? '' : ' · billed'}</p>`;
    const right = (l) => (mode === 'wh' ? `<span class="muted small">${esc(l.dist_name || '')}${l.delivery === 'direct' ? ' · <span class="chip">Distributor direct</span>' : ` · got ${fmtNum(l.picked_qty ?? l.qty)}${l.carrier_name ? ` · brought by ${esc(l.carrier_name)}${l.pk_picked_by && l.pk_picked_by !== l.carrier_name ? ` (picked by ${esc(l.pk_picked_by)})` : ''}` : ''}`}${l.invoice_no ? ` · Inv ${esc(l.invoice_no)}` : ''}${l.arr_no ? ` · ${esc(l.arr_no)}` : ''}</span>` : '');
    return `<div class="ocard">${orderHead(o, timeChip(o.lines[0]))}${o.lines.map((l) => lineRow(l, right(l))).join('')}<div class="ofoot">${foot}</div></div>`;
  }).join('');
  const go = async (fn, args, msg) => { try { await call(fn, args); if (msg) toast(msg); reload(); } catch (e) { toast(e.message, 'error'); } };
  $$('[data-a]', el).forEach((b) => (b.onclick = async (e) => {
    const ids = b.dataset.ids.split(',').map(Number), a = b.dataset.a;
    if (a === 'dial') return;   // the phone app opens; result buttons record it
    e.preventDefault();
    if (a === 'ok') return go('ops_arrival', { p_ids: ids, p_result: 'ok', p_note: '' }, 'Checked');
    if (a === 'wrong') {
      const opts = sel.filter((l) => ids.includes(l.id));
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.innerHTML = `<div class="modal"><h3>Which medicine is wrong or damaged?</h3>
        ${opts.map((l) => `<label class="check"><input type="checkbox" value="${l.id}"> ${esc(l.item_name)} ×${fmtNum(l.qty)}</label>`).join('')}
        <label class="field"><span>What is wrong</span><input id="wn" placeholder="e.g. not received, 10 Tablet instead of 15, broken strip"></label>
        <p class="muted small">It goes back to the purchase team's Place order list. The others are marked OK.</p>
        <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div></div>`;
      document.body.appendChild(wrap);
      wrap.onclick = async (ev) => {
        const x = ev.target.closest('[data-x]')?.dataset.x;
        if (ev.target === wrap || x === 'no') return wrap.remove();
        if (x !== 'yes') return;
        const bad = $$('input:checked', wrap).map((i) => Number(i.value));
        if (!bad.length) return toast('Tick the wrong medicine', 'error');
        if (!$('#wn', wrap).value.trim()) return toast('Write what is wrong', 'error');
        try {
          await call('ops_arrival', { p_ids: bad, p_result: 'wrong', p_note: $('#wn', wrap).value });
          const good = ids.filter((i) => !bad.includes(i));
          if (good.length) await call('ops_arrival', { p_ids: good, p_result: 'ok', p_note: '' });
          wrap.remove(); toast('Saved'); reload();
        } catch (err) { toast(err.message, 'error'); }
      };
      return;
    }
    if (['collect', 'deliver', 'no_answer'].includes(a)) return go('ops_call', { p_ids: ids, p_result: a }, a === 'no_answer' ? 'Saved — call again later' : 'Customer called');
    if (a === 'dispatch') return go('ops_dispatch', { p_ids: ids }, 'Handed to picker team');
  }));
  wireMore(el, lines, reload);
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
const pilotOpts = (except) => ops.pilots.filter((p) => String(p.id) !== String(except || '')).map((p) => opt(p.id, `${p.name}${p.area ? ` (${areaName(p.area)})` : ''}`)).join('');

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
    const who = none ? `<span class="chip bad">No delivery boy — reassign</span>` : esc(l0.pilot_name || (l0.porter ? `Porter: ${l0.porter}` : ''));
    return `<div class="pkrow ${lateBy(l0) > 0 || none ? 'late' : ''} ${open ? 'open' : ''}">
      <div class="pkhead" data-tog="${id}"><b>${esc(l0.arr_no || `Pickup ${id}`)}</b>
        <span class="muted small">${esc(l0.dist_name || distName(l0.distributor_id) || '')} · ${ls.length} med${ls.length > 1 ? 's' : ''}${office ? ` · ${who}` : ''}</span>
        ${pkChip(l0)}<span class="caret">${open ? '▾' : '›'}</span></div>
      ${office && none ? `<div class="muted small" style="padding:0 12px 8px">Given back by ${esc(l0.given_back_by || '')} ${hm(l0.given_back_at)}${l0.give_back_reason ? ` — ${esc(l0.give_back_reason)}` : ''}</div>` : ''}
      ${open ? `<div class="pkbody"><div class="muted small">${l0.invoice_no ? `Invoice <b>${esc(l0.invoice_no)}</b> · ` : ''}for ${esc(areaName(l0.warehouse_id))} · given ${hm(l0.assigned_at)}</div>
        ${ls.map((l) => lineRow(l, `<span class="muted small">#${esc(l.order_no)}</span>`)).join('')}
        ${office && (l0.pk_log || []).length ? `<div class="muted small">${l0.pk_log.map((g) => `${hm(g.at)} ${esc(g.action)}${g.from ? ` from ${esc(g.from)}` : ''}${g.to ? ` to ${esc(g.to)}` : ''}${g.note ? ` (${esc(g.note)})` : ''} — ${esc(g.by || '')}`).join('<br>')}</div>` : ''}
        <div class="ofoot row wrap">${office ? `<button class="btn" data-re="${id}">${none ? 'Reassign' : 'Change delivery boy'}</button>`
          : `<button class="btn" data-gb="${id}">Can't pick up — give back</button>`}
          ${none ? '' : `<button class="btn primary" data-pk="${id}">Picked up</button>`}</div></div>` : ''}
    </div>`;
  }).join('');
  $$('[data-tog]', el).forEach((h) => (h.onclick = () => { const id = Number(h.dataset.tog); openPk.has(id) ? openPk.delete(id) : openPk.add(id); pickupList(el, lines, reload, { office }); }));
  $$('[data-pk]', el).forEach((b) => (b.onclick = () => pickedDialog(groups.get(Number(b.dataset.pk)), Number(b.dataset.pk), reload)));
  $$('[data-gb]', el).forEach((b) => (b.onclick = () => {
    const w = modal(`<h3>Can't pick up?</h3><p class="small">It goes back to the manager to give to someone else.</p>
      <label class="field"><span>Reason</span><select id="gr"><option value="">Choose…</option>${GIVE_BACK.map((r) => opt(r, r)).join('')}</select></label>
      <label class="field"><span>Note (optional)</span><input id="gn"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Give back</button></div>`);
    w.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === w || x === 'no') return w.remove();
      if (x !== 'yes') return;
      const r = $('#gr', w).value; if (!r) return toast('Choose the reason', 'error');
      try { await call('ops_give_back', { p_pickup: Number(b.dataset.gb), p_reason: r + ($('#gn', w).value.trim() ? ` — ${$('#gn', w).value.trim()}` : '') }); w.remove(); toast('Given back to the manager'); reload(); }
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
  const sel = lines.filter((l) => l.status === 'open' && l.stage === 6 && l.pickup_id && l.carrier_id && (office || String(l.carrier_id) === String(ops.me.id)));
  if (!sel.length) { el.innerHTML = `<p class="muted small">${office ? 'Nobody is carrying medicines right now.' : 'You are not carrying anything.'}</p>`; return; }
  const groups = groupBy(sel, 'pickup_id');
  const byCarrier = groupBy([...groups.values()].map((ls) => ls[0]), 'carrier_id');
  el.innerHTML = [...byCarrier.entries()].map(([cid, firsts]) => `<div class="ocard carry">
      ${office ? `<div class="ohead"><b>${esc(firsts[0].carrier_name || '')}</b><span class="muted small">carrying ${firsts.length} pickup(s)</span></div>` : ''}
      ${firsts.map((l0) => `<label class="oline"><input type="checkbox" class="hc" value="${l0.pickup_id}" ${l0.handover_to ? 'disabled' : 'checked'}>
        <div class="oname"><b>${esc(l0.arr_no || '')}</b> <span class="muted small">${esc(l0.dist_name || '')} · ${groups.get(l0.pickup_id).length} med(s) · picked ${hm(l0.pk_picked_at)}${l0.pk_picked_by && l0.pk_picked_by !== l0.carrier_name ? ` by ${esc(l0.pk_picked_by)}` : ''}</span>
          ${l0.handover_to ? `<div class="chip warn small">Waiting for ${esc(l0.handover_name)} to accept</div> <button class="btn ghost small" data-hx="${l0.pickup_id}">Cancel</button>` : ''}
          ${l0.handover_refused ? `<div class="chip bad small">${esc(l0.handover_refused)}</div>` : ''}</div></label>`).join('')}
      <div class="ofoot row wrap"><select class="hto"><option value="">Hand over to…</option>${pilotOpts(cid)}</select>
        <button class="btn primary" data-ho="${cid}">🤝 Hand over ticked</button></div></div>`).join('');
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

function pickedDialog(ls, pickupId, reload) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal"><h3>Picked up from ${esc(ls[0].dist_name || 'distributor')}</h3>
    <p class="muted small">How many did you get? Change the number if the distributor gave less (0 = not given).</p>
    ${ls.map((l) => `<div class="oline"><div class="oname">${esc(l.item_name)} <span class="muted small">${esc(l.pack || '')}</span></div>
      <input type="number" min="0" step="1" class="got" data-id="${l.id}" value="${Number(l.qty) || 1}" style="width:70px"></div>`).join('')}
    <label class="field"><span>Bill photo (optional)</span><input type="file" id="bill" accept="image/*" capture="environment"></label>
    <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Done — going to the warehouse</button></div></div>`;
  document.body.appendChild(wrap);
  wrap.onclick = async (ev) => {
    const x = ev.target.closest('[data-x]')?.dataset.x;
    if (ev.target === wrap || x === 'no') return wrap.remove();
    if (x !== 'yes') return;
    const btn = ev.target; btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const f = $('#bill', wrap).files[0];
      const bill = f ? await uploadImage(f, 'bills') : null;
      const got = Object.fromEntries($$('.got', wrap).map((i) => [i.dataset.id, i.value === '' ? null : Number(i.value)]));
      await call('ops_picked', { p_pickup: pickupId, p_got: got, p_bill: bill });
      wrap.remove(); toast('Picked up — the warehouse will check it'); reload();
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; btn.textContent = 'Done — going to the warehouse'; }
  };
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
    <div id="inc"></div>
    <h3 class="sub">To pick up</h3><div id="pl"></div>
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
    if (document.visibilityState === 'visible' && !document.querySelector('.modal-wrap')) drawPilot(el);
  }, 30000);
}

const STORE_TABS = [['wh', 'To check', 6], ['call', 'Call customer', 8], ['disp', 'Hand over', 9], ['wait', 'Waiting', 7], ['handed', 'Done today', 10]];
let storeTab = 'wh', storeArea = '';
export async function drawStore(el) {
  const office = isOffice();
  if (role() === 'store' && !ops.me.area) { el.innerHTML = '<div class="card note warn">Admin has not set your area yet. Ask Admin to choose your area in the Users screen.</div>'; return; }
  const lines = await loadBoard(office ? storeArea : null, 0);
  const n = (st) => lines.filter((l) => l.status === 'open' && l.stage === st).length + (st === 10 ? lines.filter((l) => l.status === 'done' && l.dispatched_at).length : 0);
  el.innerHTML = `<div class="ohdr"><h2>${office ? 'Store' : esc(areaName(ops.me.area))}</h2>
      ${office ? `<select id="sa"><option value="">All areas</option>${ops.warehouses.map((w) => opt(w.id, w.name, storeArea)).join('')}</select>` : ''}
      <button class="btn ghost small" id="rf">Refresh</button></div>
    <div class="tabs2">${STORE_TABS.map(([k, l, st]) => `<button class="${storeTab === k ? 'on' : ''}" data-t="${k}">${l} <b>${n(st)}</b></button>`).join('')}</div>
    <div id="sl"></div>`;
  $('#rf', el).onclick = () => drawStore(el);
  if ($('#sa', el)) $('#sa', el).onchange = (e) => { storeArea = e.target.value; drawStore(el); };
  $$('.tabs2 button', el).forEach((b) => (b.onclick = () => { storeTab = b.dataset.t; drawStore(el); }));
  const list = storeTab === 'handed' ? lines.map((l) => (l.dispatched_at ? { ...l, status: 'open', stage: 10 } : l)) : lines;
  storeList($('#sl', el), list, storeTab, () => drawStore(el));
}
