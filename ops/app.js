// Rio Purchase App: customer orders to arrange, from the Rio list until the customer confirms on the call.
// Same login as the purchase app (same site, same Supabase project).
import { sb, configured, state } from '../js/db.js';
import { esc, $, $$, toast, confirmBox, fmtNum } from '../js/ui.js';
import { ops, bootstrap, role, jobs, hasJob, isOffice, isBoss, areaName, cleanOldFiles, hm, dur, minsSince, call, target } from './lib.js';
import { drawBoard, drawShortScreen } from './board.js';
import { drawPlace } from './place.js';
import { drawPilot, drawStore, loadBoard } from './field.js';
import { drawUpload, drawPerf, drawProofs, drawSettings } from './admin.js';
import { drawTracker } from './tracker.js';
import { drawActivity } from './activity.js';
import { drawStockBills } from './stockbills.js';
import { drawWorkBar } from './work.js';
import { checkWaiting, billCheckBox } from './billcheck.js';

const app = $('#app');
const ROLE = { admin: 'Admin', manager: 'Manager', purchase: 'Purchase', pilot: 'Pilot', store: 'Store team' };

// screens: [key, label, icon, roles, draw]
const SCREENS = [
  ['place', 'Place order', '🛒', ['admin', 'manager', 'purchase'], drawPlace],
  ['tracker', 'Tracker', '📋', ['admin', 'manager', 'purchase'], drawTracker],
  ['short', 'Short', '⚠', ['admin', 'manager', 'purchase'], drawShortScreen],
  ['board', 'Board', '▦', ['admin', 'manager', 'purchase'], drawBoard],
  ['pickups', 'Pickups', '🛵', ['admin', 'manager', 'purchase', 'pilot'], drawPilot],
  ['store', 'Store', '✔', ['admin', 'manager', 'purchase', 'store'], drawStore],
  ['upload', 'Upload', '⇪', ['admin', 'manager', 'purchase'], drawUpload],
  ['perf', 'Score', '★', ['admin', 'manager', 'purchase', 'pilot', 'store'], drawPerf],
  ['activity', 'Activity', '⏱', ['admin', 'manager'], drawActivity],
  ['bills', 'Stock bills', '🧾', ['admin', 'manager', 'purchase'], drawStockBills],
  ['proofs', 'Proofs', '🖼', ['admin', 'manager'], drawProofs],
  ['settings', 'Settings', '⚙', ['admin'], drawSettings],
];
const mine = () => SCREENS.filter((s) => s[3].some((r) => hasJob(r)));

async function start() {
  if (!configured) { app.innerHTML = '<div class="center-card card">The app is not set up yet.</div>'; return; }
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  sb.auth.onAuthStateChange((ev, session) => {
    const was = state.session?.user?.id;
    state.session = session;
    if ((session?.user?.id || null) !== (was || null)) boot();
  });
  window.addEventListener('hashchange', route);
  boot();
}

async function boot() {
  if (!state.session) return login();
  try {
    await bootstrap();
  } catch (e) {
    app.innerHTML = `<div class="center-card card"><h2>Rio Purchase App</h2><p>${esc(/role|Not allowed/i.test(e.message)
      ? 'Your account does not have a role for this app yet. Ask Admin to give you a role (Pilot, Store team, Purchase…) in the Users screen of the purchase app.'
      : e.message)}</p>${/SQL|function/i.test(e.message) ? '<p class="muted small">Admin: run SQL file 32 in Supabase.</p>' : ''}
      <div class="row"><button class="btn" onclick="location.reload()">Reload</button><button class="btn ghost" id="out">Sign out</button></div></div>`;
    $('#out').onclick = () => sb.auth.signOut();
    return;
  }
  shell();
  route();
  drawWorkBar();
  cleanOldFiles();
}

function login(msg = '') {
  app.innerHTML = `<div class="login"><div class="login-card card">
    <div class="brand big"><img src="icon-192.png" alt="" class="applogo big">Rio Purchase App</div>
    <h2>Sign in</h2>
    ${msg ? `<div class="note error">${esc(msg)}</div>` : ''}
    <form id="auth">
      <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="username"></label>
      <label class="field"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
      <button class="btn primary wide" id="go">Sign in</button>
    </form>
    <p class="muted small">Same login as the purchase app. New here? Create your account on the <a href="../">purchase app</a> page, then ask Admin for a role.</p>
  </div></div>`;
  $('#auth').onsubmit = async (e) => {
    e.preventDefault();
    $('#go').disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: e.target.email.value.trim(), password: e.target.password.value });
    if (error) login(error.message === 'Invalid login credentials' ? 'Email or password is wrong.' : error.message);
  };
}

function shell() {
  const s = mine();
  app.innerHTML = `
    <header class="otop">
      <div class="brand"><img src="icon-192.png" alt="" class="applogo">Rio Purchase App</div>
      <nav class="onav">${s.map(([k, l]) => `<a href="#/${k}" data-k="${k}">${l}</a>`).join('')}</nav>
      <div class="who">
        ${isOffice() ? '<a class="btn ghost small" href="../">Purchase app</a>' : ''}
        <span class="badge">${esc(ops.me.name)} · ${jobs().map((j) => ROLE[j] || j).join(' + ')}${(ops.me.areas || []).length > 1 ? ` · ${ops.me.areas.map((a) => esc(areaName(a))).join(', ')}` : ops.me.area ? ` · ${esc(areaName(ops.me.area))}` : ''}</span>
        <button class="btn ghost small" id="out">Sign out</button>
      </div>
    </header>
    <div id="workbar" class="workbar"></div>
    <div id="alerts"></div>
    <main id="page" class="opage"></main>
    <nav class="obottom">${(s.length <= 5 ? s : s.slice(0, 4)).map(([k, l, ic]) => `<a href="#/${k}" data-k="${k}"><i>${ic}</i>${l}</a>`).join('')}
      ${s.length > 5 ? '<a href="#" id="more" data-k="more"><i>☰</i>More</a>' : ''}</nav>`;
  // phone: every screen that does not fit the bottom bar is under "More"
  if ($('#more')) $('#more').onclick = (e) => {
    e.preventDefault();
    const w = document.createElement('div'); w.className = 'modal-wrap';
    w.innerHTML = `<div class="modal msheet"><h3>All screens</h3>${s.map(([k, l, ic]) => `<a class="mitem" href="#/${k}"><i>${ic}</i> ${l}</a>`).join('')}
      <div class="modal-actions"><button class="btn ghost" data-x="no">Close</button></div></div>`;
    document.body.appendChild(w);
    w.onclick = (ev) => { if (ev.target === w || ev.target.closest('[data-x]') || ev.target.closest('.mitem')) w.remove(); };
  };
  $('#out').onclick = () => sb.auth.signOut();
}

let current = null;
async function route() {
  if (!ops.me || !$('#page')) return;
  const s = mine();
  const def = ['admin', 'manager'].includes(role()) ? 'tracker' : hasJob('purchase') ? 'place' : hasJob('store') ? 'store' : 'pickups';
  const key = location.hash.replace(/^#\/?/, '').split('?')[0] || def;
  const scr = s.find((x) => x[0] === key) || s.find((x) => x[0] === def) || s[0];
  $$('.onav a, .obottom a').forEach((a) => a.classList.toggle('on', a.dataset.k === scr[0]));
  const el = document.createElement('div');
  el.innerHTML = '<div class="loading">Loading…</div>';
  $('#page').replaceChildren(el);
  current = el;
  try { await scr[4](el); }
  catch (e) { if (current === el) el.innerHTML = `<div class="card note error">${esc(e.message)}</div>`; }
  checkAlerts();
}

// office: a delivery boy gave back a pickup → red banner on every screen until someone reassigns it
let alertBusy = false;
async function checkAlerts() {
  const box = $('#alerts'); if (!box || !isOffice() || alertBusy) return;
  alertBusy = true;
  try {
    const ls = await loadBoard(null, 0);
    const back = new Map();
    // no delivery boy: given back, or open for the delivery boys and not taken within the limit
    ls.filter((l) => l.status === 'open' && l.stage === 5 && l.pickup_id && !l.pilot_id && !l.porter && !(l.pk_open_at && !l.given_back_at && minsSince(l.pk_open_at) < target('take_wait')))
      .forEach((l) => { if (!back.has(l.pickup_id)) back.set(l.pickup_id, []); back.get(l.pickup_id).push(l); });
    const onPk = (location.hash.replace(/^#\/?/, '').split('?')[0]) === 'pickups';
    // warehouse said "Not received" (not handed again, not received) · distributor's own delivery 2 h past the promised time
    const byPlace = (f) => { const m = new Map(); ls.filter(f).forEach((l) => { if (!m.has(l.place_id)) m.set(l.place_id, []); m.get(l.place_id).push(l); }); return m; };
    const nr = byPlace((l) => l.status === 'open' && l.stage === 6 && l.o_notrecv_at && !l.o_wh_received_at && !l.o_wh_handover_at);
    const late = byPlace((l) => l.status === 'open' && l.stage === 6 && l.delivery === 'direct' && !l.o_wh_received_at && l.o_eta_due && Date.now() - Date.parse(l.o_eta_due) > 2 * 3600e3);
    const phoneOf = (name) => (ops.pilots.find((p) => p.name === name) || {}).mobile || '';
    const meds = (g) => `${g.length} med${g.length > 1 ? 's' : ''}`;
    const parts = [];
    const notTaken = [...back.values()].filter((g) => g[0].pk_open_at && !g[0].given_back_at).length;
    if (back.size) parts.push(`<div class="gbalert"><b>⚠ ${back.size} pickup${back.size > 1 ? 's' : ''} ${notTaken === back.size ? 'not taken by any delivery boy' : notTaken ? 'given back / not taken' : 'given back'} — assign someone</b>
      ${[...back.values()].slice(0, 5).map((g) => { const l = g[0];
        return `<div class="gbrow">${esc(l.arr_no || '')} · ${esc(l.dist_name || '')} · ${esc(areaName(l.warehouse_id))} · ${meds(g)} — ${l.pk_open_at && !l.given_back_at ? `open ${dur(minsSince(l.pk_open_at))}, nobody took it` : `given back by <b>${esc(l.given_back_by || '')}</b>`}${l.given_back_at ? ` ${hm(l.given_back_at)} (${dur(minsSince(l.given_back_at))} ago)` : ''}${l.give_back_reason ? ` · ${esc(l.give_back_reason)}` : ''}</div>`; }).join('')}
      ${back.size > 5 ? `<div class="gbrow">+ ${back.size - 5} more</div>` : ''}
      ${onPk ? '' : '<a class="btn small" href="#/pickups">Reassign now</a>'}</div>`);
    if (nr.size) parts.push(`<div class="gbalert"><b>❌ ${nr.size} bill${nr.size > 1 ? 's' : ''} NOT received at the warehouse</b>
      ${[...nr.values()].slice(0, 5).map((g) => { const l = g[0], who = l.o_notrecv_from || l.carrier_name || '', ph = phoneOf(who) || phoneOf(l.carrier_name);
        return `<div class="gbrow">${esc(l.arr_no || '')} · ${esc(l.dist_name || '')} · ${esc(areaName(l.warehouse_id))} · ${meds(g)} — <b>${esc(l.o_notrecv_by || 'warehouse')}</b> said not received ${hm(l.o_notrecv_at)}${l.o_notrecv_reason ? ` (${esc(l.o_notrecv_reason)})` : ''}${who ? ` · handed by <b>${esc(who)}</b>` : ''}
          <span class="gbbtns">${ph ? `<a class="btn small" href="tel:${esc(ph)}">📞 Call ${esc(who || l.carrier_name)}</a>` : ''}<button class="btn small" data-oa="${l.place_id}" data-arr="${esc(l.arr_no || '')}">↩ Order again</button></span></div>`; }).join('')}
      ${nr.size > 5 ? `<div class="gbrow">+ ${nr.size - 5} more — see Store → Receive bill</div>` : ''}</div>`);
    if (late.size) parts.push(`<div class="gbalert amber"><b>⏰ ${late.size} distributor deliver${late.size > 1 ? 'ies' : 'y'} late by 2 h or more</b>
      ${[...late.values()].slice(0, 5).map((g) => { const l = g[0], d = ops.distributors.find((x) => String(x.id) === String(l.distributor_id)) || {};
        return `<div class="gbrow">${esc(l.arr_no || '')} · ${esc(l.dist_name || '')} · ${esc(areaName(l.warehouse_id))} · ${meds(g)} — promised ${hm(l.o_eta_due)} (${dur(minsSince(l.o_eta_due))} late)
          <span class="gbbtns">${d.phone ? `<a class="btn small" href="tel:${esc(d.phone)}">📞 Chase distributor</a>` : ''}<button class="btn small" data-oa="${l.place_id}" data-arr="${esc(l.arr_no || '')}">↩ Order again</button></span></div>`; }).join('')}</div>`);
    // carrying medicines too long (not handed to the warehouse)
    let boys = []; try { boys = (await call('ops_pilot_board')) || []; } catch { boys = []; }
    const longC = boys.filter((r) => r.carry_from && minsSince(r.carry_from) > target('carry_max'));
    // delivery boy waiting at the distributor for the bill check (the person who placed it first)
    const bc = checkWaiting(ls);
    if (bc.length) parts.unshift(`<div class="gbalert"><b>🧾 ${bc.length} bill check${bc.length > 1 ? 's' : ''} waiting — delivery boy is at the distributor</b>
      ${bc.slice(0, 6).map((g) => { const l = g[0], m = minsSince(l.o_billchk_at); return `<div class="gbrow">${l.placed_by === ops.me.name ? '<b>Your order</b> · ' : ''}${esc(l.arr_no || '')} · ${esc(l.dist_name || '')} · ${esc(areaName(l.warehouse_id))} · ${esc(l.o_billchk_by || '')} waiting <b class="${m >= target('billcheck') ? 'bad-text' : ''}">${dur(m)}</b>
        <span class="gbbtns"><button class="btn small primary" data-bck="${l.place_id}">🧾 Check bill</button></span></div>`; }).join('')}</div>`);
    // warehouse found a medicine short / wrong, or a distributor bounced it → back in Place order until ordered again
    const shortW = ls.filter((l) => l.status === 'open' && l.stage === 3 && ['short received', 'wrong / not received', 'bounced', 'pickup short'].includes(l.problem));
    if (shortW.length) parts.push(`<div class="gbalert amber"><b>🔁 ${shortW.length} medicine${shortW.length > 1 ? 's' : ''} bounced / short — order again</b>
      ${shortW.slice(0, 6).map((l) => `<div class="gbrow"><b>${esc(l.item_name)}</b> ×${fmtNum(l.qty)} · ${esc(areaName(l.warehouse_id))} · #${esc(l.order_no || '')} — ${esc(l.problem_note || l.problem)} <span class="muted">(${esc(l.problem_by || '')} ${hm(l.problem_at)})</span></div>`).join('')}
      ${shortW.length > 6 ? `<div class="gbrow">+ ${shortW.length - 6} more</div>` : ''}
      ${(location.hash.replace(/^#\/?/, '').split('?')[0]) === 'place' ? '' : '<a class="btn small" href="#/place">Order the rest</a>'}</div>`);
    const porterLate = byPlace((l) => l.status === 'open' && l.stage === 6 && l.pk_porter_at && !l.o_wh_received_at && !l.o_wh_handover_at && minsSince(l.pk_porter_at) > target('carry_max'));
    if (porterLate.size) parts.push(`<div class="gbalert amber"><b>🚚 With porter for more than ${dur(target('carry_max'))}</b>
      ${[...porterLate.values()].map((g) => { const l = g[0]; return `<div class="gbrow">${esc(l.arr_no || '')} · ${esc(areaName(l.warehouse_id))} · porter <b>${esc(l.porter || '')}</b> since ${hm(l.pk_porter_at)} (${dur(minsSince(l.pk_porter_at))}) — not received
        <span class="gbbtns">${l.pk_porter_phone ? `<a class="btn small" href="tel:${esc(l.pk_porter_phone)}">📞 Call porter</a>` : ''}<button class="btn small" data-oa="${l.place_id}" data-arr="${esc(l.arr_no || '')}">↩ Order again</button></span></div>`; }).join('')}</div>`);
    if (longC.length) parts.push(`<div class="gbalert amber"><b>🛵 Carrying medicines for more than ${dur(target('carry_max'))}</b>
      ${longC.map((r) => `<div class="gbrow"><b>${esc(r.name)}</b> · ${r.carrying} bill(s) since ${hm(r.carry_from)} (${dur(minsSince(r.carry_from))}) — not handed to the warehouse${r.callback_at ? ` · asked to come back ${hm(r.callback_at)}` : ''}
        <span class="gbbtns">${r.mobile ? `<a class="btn small" href="tel:${esc(String(r.mobile).replace(/\D/g, '').slice(-10))}">📞 Call</a>` : ''}${r.callback_at ? '' : `<button class="btn small" data-cbk="${r.id}">🔙 Ask to come back</button>`}</span></div>`).join('')}</div>`);
    box.innerHTML = parts.join('');
    $$('[data-bck]', box).forEach((b) => (b.onclick = () => billCheckBox(ls.filter((l) => String(l.place_id) === b.dataset.bck && l.status !== 'cancelled'), () => route())));
    $$('[data-cbk]', box).forEach((b) => (b.onclick = async () => { try { await call('ops_pilot_callback', { p_user: b.dataset.cbk }); toast('Sent — it shows on his phone'); checkAlerts(); } catch (e) { toast(e.message, 'error'); } }));
    $$('[data-oa]', box).forEach((b) => (b.onclick = async () => {
      if (!(await confirmBox({ title: `Order again — ${b.dataset.arr}`, ok: 'Yes, order again', cancel: 'Cancel',
        html: '<p>The medicines go back to <b>Place order</b> to order again (from the same or another distributor).</p><p class="muted small">Stock / extra items on this bill are closed.</p>' }))) return;
      try { const n = await call('ops_order_again', { p_order: Number(b.dataset.oa), p_note: null }); toast(`${n} medicine(s) back in Place order`); route(); }
      catch (e) { toast(e.message, 'error'); }
    }));
  } catch { /* keep the last banner */ }
  alertBusy = false;
}
setInterval(() => { if (document.visibilityState === 'visible') checkAlerts(); }, 60000);
export const refresh = () => route();
window.addEventListener('work-changed', () => { const k = location.hash.replace(/^#\/?/, '').split('?')[0]; if (['', 'store', 'board', 'pickups'].includes(k)) route(); });

// keep lists fresh while the screen is open
setInterval(() => {
  if (document.visibilityState === 'visible' && !document.querySelector('.modal-wrap') && !document.activeElement?.matches('input,select,textarea')) {
    const k = location.hash.replace(/^#\/?/, '');
    if (['', 'board', 'pickups', 'store'].includes(k)) route();
  }
}, 90000);

window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Something went wrong', 'error'));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
start();
export { isBoss };
