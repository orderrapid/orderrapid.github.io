// Rio Purchase App: customer orders to arrange, from the Rio list until the customer confirms on the call.
// Same login as the purchase app (same site, same Supabase project).
import { sb, configured, state } from '../js/db.js';
import { esc, $, $$, toast } from '../js/ui.js';
import { ops, bootstrap, role, jobs, hasJob, isOffice, isBoss, areaName, cleanOldFiles, hm, dur, minsSince } from './lib.js';
import { drawBoard, drawShortScreen } from './board.js';
import { drawPlace } from './place.js';
import { drawPilot, drawStore, loadBoard } from './field.js';
import { drawUpload, drawPerf, drawProofs, drawSettings } from './admin.js';
import { drawTracker } from './tracker.js';
import { drawActivity } from './activity.js';
import { drawStockBills } from './stockbills.js';
import { drawWorkBar } from './work.js';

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
  ['upload', 'Upload', '⇪', ['admin', 'manager', 'purchase', 'store'], drawUpload],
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
        <span class="badge">${esc(ops.me.name)} · ${jobs().map((j) => ROLE[j] || j).join(' + ')}${ops.me.area ? ` · ${esc(areaName(ops.me.area))}` : ''}</span>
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
    ls.filter((l) => l.status === 'open' && l.stage === 5 && l.pickup_id && !l.pilot_id && !l.porter)
      .forEach((l) => { if (!back.has(l.pickup_id)) back.set(l.pickup_id, []); back.get(l.pickup_id).push(l); });
    const onPk = (location.hash.replace(/^#\/?/, '').split('?')[0]) === 'pickups';
    box.innerHTML = back.size ? `<div class="gbalert"><b>⚠ ${back.size} pickup${back.size > 1 ? 's' : ''} given back — reassign</b>
      ${[...back.values()].slice(0, 5).map((g) => { const l = g[0];
        return `<div class="gbrow">${esc(l.arr_no || '')} · ${esc(l.dist_name || '')} · ${esc(areaName(l.warehouse_id))} · ${g.length} med${g.length > 1 ? 's' : ''} — given back by <b>${esc(l.given_back_by || '')}</b>${l.given_back_at ? ` ${hm(l.given_back_at)} (${dur(minsSince(l.given_back_at))} ago)` : ''}${l.give_back_reason ? ` · ${esc(l.give_back_reason)}` : ''}</div>`; }).join('')}
      ${back.size > 5 ? `<div class="gbrow">+ ${back.size - 5} more</div>` : ''}
      ${onPk ? '' : '<a class="btn small" href="#/pickups">Reassign now</a>'}</div>` : '';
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
