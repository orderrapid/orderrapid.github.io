// Shared helpers for the Arrangement app.
import { sb, check } from '../js/db.js';
import { esc, fmtNum } from '../js/ui.js';

export const ops = { me: null, settings: {}, warehouses: [], distributors: [], pilots: [] };

export async function bootstrap() {
  const b = await sb.rpc('ops_bootstrap').then(check);
  Object.assign(ops, b);
  try { const j = await sb.rpc('ops_my_jobs').then(check); if (ops.me) { ops.me.extra = j?.extra || []; ops.me.areas = j?.areas || (ops.me.area ? [ops.me.area] : []); } }
  catch { if (ops.me) { ops.me.extra = []; ops.me.areas = ops.me.area ? [ops.me.area] : []; } }
  return b;
}

export const role = () => ops.me?.role;
// main role + extra jobs (e.g. a store person who also places orders)
export const jobs = () => [ops.me?.role, ...(ops.me?.extra || [])].filter(Boolean);
export const hasJob = (...r) => jobs().some((j) => r.includes(j));
export const isOffice = () => hasJob('admin', 'manager', 'purchase');
export const isBoss = () => ['admin', 'manager'].includes(role());
export const areaName = (id) => ops.warehouses.find((w) => String(w.id) === String(id))?.name || '';
export const distName = (id) => ops.distributors.find((d) => String(d.id) === String(id))?.name || '';
export const pilotName = (id) => ops.pilots.find((p) => String(p.id) === String(id))?.name || '';
// a warehouse person's areas (first = main)
export const myAreas = () => (ops.me?.areas?.length ? ops.me.areas : ops.me?.area ? [ops.me.area] : []);
export const target = (k) => Number(ops.settings?.targets?.[k] ?? ({ pilot_wait: 20, carry_max: 120, billcheck: 10, take_wait: 15 }[k] ?? 60));

// what each step waits for (ops_lines.stage)
export const STAGE = {
  2: 'Place order', 3: 'Place order', 4: 'Place order', 5: 'With delivery boy / porter', 6: 'Warehouse',
  7: 'Waiting for other medicines', 8: 'Call customer', 9: 'Done', 10: 'Done',
};
export const STEP_NAME = { short: 'Marked short', check: 'Purchase check', inform: 'Tell customer (short)', order: 'Ordered (medicine)', assign: 'Pickup assigned',
  pickup: 'Picked up', arrival: 'Warehouse check', bill: 'Bill entered in Rio', putaway: 'Put away', call: 'Customer called', dispatch: 'Handed to pickers' };
export const CALL_RESULT = { deliver: 'Confirmed — deliver', collect: 'Will collect', no_answer: 'No answer', cancelled: 'Customer cancelled' };
export const PROBLEMS = ['Not found in store', 'Prescription needed', 'Customer cancelled', 'Wrong medicine', 'Damaged / expiry', 'Other'];
export const VIA = { call: 'Call', pharmarack: 'Pharmarack', whatsapp: 'WhatsApp', software: 'Distributor software', other: 'Other' };

// warehouse sub-step of a stage-6 line (fields from ops_board or ops_tracker)
const g = (l, k) => l['o_' + k] ?? l[k];
export function whStep(l) {
  if (!g(l, 'wh_received_at')) {
    if (l.delivery === 'direct') return { key: 'recv', label: 'Warehouse — not received', from: l.ordered_at || l.placed_at, t: 'arrival' };
    if (g(l, 'wh_handover_at')) return { key: 'recv', label: 'Warehouse — not received', from: g(l, 'wh_handover_at'), t: 'receive' };
    return { key: 'carry', label: 'Carrying to warehouse', from: l.picked_at || l.pk_picked_at, t: 'carry' };
  }
  if (!g(l, 'bill_entered_at')) return { key: 'bill', label: 'Bill entry pending', from: g(l, 'wh_received_at'), t: 'bill' };
  return { key: 'put', label: 'Put away pending', from: g(l, 'bill_entered_at'), t: 'putaway' };
}

// when the current wait started, and its target key
export function waitInfo(l) {
  if (l.status === 'short' && l.proof_status === 'rejected') return { from: l.informed_at, key: null, label: 'Proof rejected — send a new one' };
  if (l.status === 'short') return l.informed_at ? { from: l.informed_at, key: null, label: 'Waiting for customer reply' }
    : { from: l.checked_at, key: 'inform', label: 'Tell customer (short)' };
  if (l.stage === 6) { const w = whStep(l); return { from: w.from, key: w.t, label: w.label }; }
  if (l.stage === 5 && g(l, 'reached_at')) return { from: g(l, 'reached_at'), key: 'wait', label: 'At distributor' };
  const m = {
    2: [l.first_seen, 'order'], 3: [l.problem_at && l.problem ? l.problem_at : l.first_seen, 'order'], 4: [l.first_seen, 'order'],
    5: [l.assigned_at, 'reach'], 7: [l.arrived_at, null], 8: [l.ready_at, 'call'],
  }[l.stage] || [null, null];
  return { from: m[0], key: m[1], label: STAGE[l.stage] };
}

// location of the phone at a tap (free, phone GPS). Never blocks the work: null if off / denied / slow.
export function getLoc(ms = 8000) {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    const t = setTimeout(() => res(null), ms + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(t); res({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: Math.round(p.coords.accuracy) }); },
      () => { clearTimeout(t); res(null); },
      { enableHighAccuracy: true, timeout: ms, maximumAge: 0 });
  });
}
export const farText = (m) => (m == null ? '' : m > 500 ? `⚠ ${m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m'} away` : '');
export const minsSince = (ts) => (ts ? (Date.now() - Date.parse(ts)) / 60000 : 0);
export function lateBy(l) {
  const w = waitInfo(l);
  if (!w.key || !w.from) return 0;
  if (Date.parse(w.from) > Date.now()) return 0;   // morning pickup not started yet
  return Math.max(0, minsSince(w.from) - target(w.key));
}
export function dur(min) {
  min = Math.round(Math.abs(min));
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
  return `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
}
export function hm(ts) {
  if (!ts) return '';
  const d = new Date(ts), today = new Date();
  const t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === today.toDateString() ? t : `${d.getDate()} ${d.toLocaleString('en-IN', { month: 'short' })}, ${t}`;
}

// promise to the customer (Rio "Scheduled"): only matters until the order is ready
export function promise(l) {
  if (!l.scheduled_at || l.stage >= 8 || l.status !== 'open') return null;
  const left = -minsSince(l.scheduled_at);
  return { left, cls: left < 0 ? 'bad' : left < 60 ? 'warn' : 'ok',
    text: left < 0 ? `Promised ${hm(l.scheduled_at)} — late ${dur(-left)}` : `Due ${hm(l.scheduled_at)} · ${dur(left)} left` };
}

// lines that need someone's eye
export function attention(l) {
  const out = [];
  if (l.problem) out.push(l.problem === 'pickup short' ? `Pickup short${l.pickup_short ? ` (${fmtNum(l.pickup_short)})` : ''}` : `Problem: ${l.problem}`);
  if (l.status === 'open' && l.stage === 5 && l.pickup_id && !l.pilot_id && !l.porter) {
    // open for the delivery boys to take: only a problem once nobody took it within the limit
    if (l.pk_open_at && minsSince(l.pk_open_at) < target('take_wait')) out.push('Waiting for a delivery boy to take it');
    else out.push(`No delivery boy — ${l.pk_open_at && !l.given_back_at ? `not taken in ${dur(minsSince(l.pk_open_at))} — assign` : 'reassign'}${l.give_back_reason ? ` (${l.give_back_reason})` : ''}`);
  }
  if (l.status === 'open' && l.handover_refused) out.push(`Hand-over: ${l.handover_refused}`);
  if (!l.in_rio && ['open', 'short'].includes(l.status) && l.stage < 9) out.push('Gone from Rio — check');
  if (l.status === 'short' && l.informed_at && l.customer_reply === 'no_reply') out.push('No reply — call again');
  if (l.proof_status === 'rejected') out.push(`Proof rejected${l.proof_note ? `: ${l.proof_note}` : ''}`);
  if (l.pickup_short && l.stage >= 6 && !l.problem) out.push(`Got ${fmtNum(l.picked_qty)} of ${fmtNum(l.qty)}`);
  return out;
}

// group lines by area + order
export function byOrder(lines) {
  const m = new Map();
  for (const l of lines) {
    const k = `${l.warehouse_id}|${l.order_no}`;
    if (!m.has(k)) m.set(k, { key: k, warehouse_id: l.warehouse_id, order_no: l.order_no, customer: l.customer, phone: l.phone, lines: [] });
    m.get(k).lines.push(l);
  }
  return [...m.values()];
}

export const medList = (lines) => lines.map((l) => `${l.item_name}${l.qty ? ` ×${fmtNum(l.qty)}` : ''}`).join(', ');
export const telLink = (ph) => `tel:${String(ph || '').replace(/\D/g, '').slice(-10)}`;
export function waLink(ph, msg) {
  let n = String(ph || '').replace(/\D/g, '');
  if (n.length === 10) n = '91' + n;
  return `https://wa.me/${n}?text=${encodeURIComponent(msg)}`;
}
export function fillTemplate(tpl, vals) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (vals[k] !== undefined && vals[k] !== '' ? vals[k] : m === '{phone}' ? '' : m));
}

// shrink a photo / screenshot before upload (≈100 KB)
export async function shrinkImage(file, max = 1280, quality = 0.7) {
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', quality));
  } catch { return file; }
}
export async function uploadImage(file, folder) {
  const blob = await shrinkImage(file);
  const path = `${folder}/${new Date().toISOString().slice(0, 10)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  const { error } = await sb.storage.from('ops-files').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (error) throw new Error(`Photo upload failed: ${error.message}`);
  return path;
}
export async function fileUrl(path) {
  if (!path) return null;
  const { data, error } = await sb.storage.from('ops-files').createSignedUrl(path, 3600);
  return error ? null : data?.signedUrl;
}
// delete files older than 15 days (runs quietly once a day per browser)
export async function cleanOldFiles() {
  try {
    const k = 'ops-clean-' + new Date().toISOString().slice(0, 10);
    if (localStorage.getItem(k)) return;
    localStorage.setItem(k, '1');
    const paths = await sb.rpc('ops_old_files').then(check);
    if (paths?.length) await sb.storage.from('ops-files').remove(paths);
  } catch { /* try again tomorrow */ }
}

export const call = (fn, args) => sb.rpc(fn, args).then(check);
export const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
