// Phone screens: Pilot (pickups) and Store team (check → call → hand to pickers).
// The board uses the same pieces for the office team.
import { esc, $, $$, toast, confirmBox, fmtNum } from '../js/ui.js';
import { sb, check } from '../js/db.js';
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
    const right = (l) => (mode === 'wh' ? `<span class="muted small">${esc(l.dist_name || '')}${l.delivery === 'direct' ? ' · <span class="chip">Distributor direct</span>' : ` · got ${fmtNum(l.picked_qty ?? l.qty)}`}${l.invoice_no ? ` · Inv ${esc(l.invoice_no)}` : ''}${l.arr_no ? ` · ${esc(l.arr_no)}` : ''}</span>` : '');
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

// ---------- pilot: pickups (one short line per arrangement no; tap to open) ----------
const openPk = new Set();
export function pickupList(el, lines, reload, { office = false } = {}) {
  const sel = lines.filter((l) => l.status === 'open' && l.stage === 5 && l.pickup_id);
  if (!sel.length) { el.innerHTML = `<p class="empty">${office ? 'No pickups out right now.' : 'No pickups for you right now.'}</p>`; return; }
  const groups = new Map();
  sel.forEach((l) => { if (!groups.has(l.pickup_id)) groups.set(l.pickup_id, []); groups.get(l.pickup_id).push(l); });
  const pk = [...groups.entries()].sort((a, b) => Date.parse(a[1][0].assigned_at) - Date.parse(b[1][0].assigned_at));
  el.innerHTML = pk.map(([id, ls]) => {
    const l0 = ls[0], late = lateBy(l0), open = openPk.has(id);
    const chip = `<span class="chip ${late > 0 ? 'bad' : minsSince(l0.assigned_at) < 15 ? 'warn' : 'ok'}">${late > 0 ? `Late ${dur(late)}` : minsSince(l0.assigned_at) < 15 ? 'New' : dur(minsSince(l0.assigned_at))}</span>`;
    return `<div class="pkrow ${late > 0 ? 'late' : ''} ${open ? 'open' : ''}" data-id="${id}">
      <div class="pkhead" data-tog="${id}"><b>${esc(l0.arr_no || `Pickup ${id}`)}</b>
        <span class="muted small">${esc(l0.dist_name || distName(l0.distributor_id) || '')} · ${ls.length} med${ls.length > 1 ? 's' : ''}${office ? ` · ${esc(l0.pilot_name || (l0.porter ? `Porter: ${l0.porter}` : ''))}` : ''}</span>
        ${chip}<span class="caret">${open ? '▾' : '›'}</span></div>
      ${open ? `<div class="pkbody"><div class="muted small">${l0.invoice_no ? `Invoice <b>${esc(l0.invoice_no)}</b> · ` : ''}for ${esc(areaName(l0.warehouse_id))} · given ${hm(l0.assigned_at)}</div>
        ${ls.map((l) => lineRow(l, `<span class="muted small">#${esc(l.order_no)}</span>`)).join('')}
        <div class="ofoot row">${office ? `<button class="btn" data-re="${id}">Change pilot</button>` : ''}<button class="btn primary" data-pk="${id}">Picked up</button></div></div>` : ''}
    </div>`;
  }).join('');
  $$('[data-tog]', el).forEach((h) => (h.onclick = () => { const id = Number(h.dataset.tog); openPk.has(id) ? openPk.delete(id) : openPk.add(id); pickupList(el, lines, reload, { office }); }));
  $$('[data-pk]', el).forEach((b) => (b.onclick = () => pickedDialog(groups.get(Number(b.dataset.pk)), Number(b.dataset.pk), reload)));
  $$('[data-re]', el).forEach((b) => (b.onclick = async () => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal"><h3>Change pilot</h3>
      <label class="field"><span>Pilot</span><select id="rp"><option value="">— Porter —</option>${ops.pilots.map((p) => opt(p.id, p.name)).join('')}</select></label>
      <label class="field"><span>Or porter (name / booking)</span><input id="rq"></label>
      <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div></div>`;
    document.body.appendChild(wrap);
    wrap.onclick = async (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target === wrap || x === 'no') return wrap.remove();
      if (x !== 'yes') return;
      try { await call('ops_reassign', { p_pickup: Number(b.dataset.re), p_pilot: $('#rp', wrap).value || null, p_porter: $('#rq', wrap).value }); wrap.remove(); reload(); }
      catch (err) { toast(err.message, 'error'); }
    };
  }));
  wireMore(el, lines, reload);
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
export async function drawPilot(el) {
  const lines = await loadBoard(null, 0);
  // new pickups since last look → ring + banner (only for the delivery boy himself)
  const mine = [...new Set(lines.filter((l) => l.status === 'open' && l.stage === 5 && l.pickup_id).map((l) => l.pickup_id))];
  let seen = null; try { seen = JSON.parse(localStorage.getItem(seenKey()) || 'null'); } catch { seen = null; }
  const fresh = seen ? mine.filter((id) => !seen.includes(id)) : [];
  try { localStorage.setItem(seenKey(), JSON.stringify(mine)); } catch { /* ignore */ }
  const office = isOffice();
  const done = lines.filter((l) => l.picked_at && new Date(l.picked_at).toDateString() === new Date().toDateString());
  el.innerHTML = `<div class="ohdr"><h2>${office ? 'Pickups out' : 'My pickups'}</h2><button class="btn ghost small" id="rf">Refresh</button></div>
    <div id="pl"></div>
    <h3 class="sub">Picked up today (${new Set(done.map((l) => l.pickup_id ?? l.id)).size})</h3>
    <div class="muted small">${done.map((l) => `${esc(l.item_name)} ×${fmtNum(l.picked_qty)} · ${hm(l.picked_at)}`).join('<br>') || '—'}</div>`;
  $('#rf', el).onclick = () => drawPilot(el);
  if (fresh.length && !office) {
    const f = lines.filter((l) => fresh.includes(l.pickup_id));
    const names = [...new Set(f.map((l) => `${l.arr_no || ''} · ${l.dist_name || ''}`))];
    $('#pl', el).insertAdjacentHTML('beforebegin', `<div class="note warn newpk">🔔 New pickup: ${names.map(esc).join(', ')}</div>`);
    fresh.forEach((id) => openPk.add(id));
    ring();
  }
  pickupList($('#pl', el), lines, () => drawPilot(el), { office });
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
