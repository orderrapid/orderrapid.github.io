// Activity (Admin / Manager): what each delivery boy and each warehouse person did on one day, from their taps.
import { esc, $, $$, fmtNum } from '../js/ui.js';
import { ops, areaName, call, opt, hm, dur, target, farText } from './lib.js';

const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const A = { day: '', area: '', tab: 'boys' };
const mins = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 60000 : null);
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((t, x) => t + x, 0) / v.length : null; };
const D = (m) => (m == null ? '—' : dur(m));
const mapLink = (loc) => (loc?.lat ? ` <a href="https://maps.google.com/?q=${loc.lat},${loc.lng}" target="_blank" rel="noopener" class="small">map</a>` : '');

export async function drawActivity(el) {
  if (!A.day) A.day = istDay();
  const data = await call('ops_activity', { p_day: A.day, p_warehouse_id: A.area ? Number(A.area) : null });
  el.innerHTML = `<div class="ohdr"><h2>Activity</h2>
      <input type="date" id="ad" value="${A.day}">
      <select id="aa"><option value="">All areas</option>${ops.warehouses.map((w) => opt(w.id, w.name, A.area)).join('')}</select>
      <button class="btn ghost small" id="rf">Refresh</button></div>
    <div class="tabs2"><button data-t="boys" class="${A.tab === 'boys' ? 'on' : ''}">🛵 Delivery boys</button><button data-t="wh" class="${A.tab === 'wh' ? 'on' : ''}">🏬 Warehouse team</button></div>
    <div id="ab"></div>`;
  $('#ad', el).onchange = (e) => { A.day = e.target.value || istDay(); drawActivity(el); };
  $('#aa', el).onchange = (e) => { A.area = e.target.value; drawActivity(el); };
  $('#rf', el).onclick = () => drawActivity(el);
  $$('.tabs2 button', el).forEach((b) => (b.onclick = () => { A.tab = b.dataset.t; drawActivity(el); }));
  (A.tab === 'boys' ? boys : warehouse)($('#ab', el), data);
}

// ---------- delivery boys ----------
function boys(box, data) {
  const pk = data.pickups || [];
  if (!pk.length) { box.innerHTML = '<p class="empty">No delivery boy activity on this day.</p>'; return; }
  const names = new Set();
  pk.forEach((p) => { [p.reached_by, p.picked_by, p.wh_handover_by].forEach((n) => n && names.add(n));
    (p.log || []).filter((g) => g.action === 'handed over').forEach((g) => { names.add(g.from); names.add(g.to); }); });
  names.delete(undefined); names.delete(null);
  const by = new Map([...names].map((n) => [n, pk.filter((p) => p.reached_by === n || p.picked_by === n || p.wh_handover_by === n
    || (p.log || []).some((g) => g.action === 'handed over' && (g.from === n || g.to === n)))]));
  const distWait = new Map();
  const cards = [...by.entries()].map(([name, ps]) => {
    // events of the day in time order
    const ev = [];
    ps.forEach((p) => {
      if (p.reached_at && p.reached_by === name) ev.push({ at: p.reached_at, kind: 'reach', p });
      if (p.picked_at && p.picked_by === name) ev.push({ at: p.picked_at, kind: 'pick', p });
      (p.log || []).filter((g) => g.action === 'handed over' && (g.from === name || g.to === name))
        .forEach((g) => ev.push({ at: g.at, kind: g.from === name ? 'gave' : 'took', p, other: g.from === name ? g.to : g.from }));
    });
    const wh = new Map();   // one hand-over tap can cover many pickups
    ps.filter((p) => p.wh_handover_at && p.wh_handover_by === name).forEach((p) => {
      const k = p.wh_handover_at; if (!wh.has(k)) wh.set(k, { at: p.wh_handover_at, kind: 'wh', ps: [] }); wh.get(k).ps.push(p);
    });
    ev.push(...wh.values());
    ev.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const waits = [], travels = [];
    const rowsHtml = ev.map((e, i) => {
      const prev = ev[i - 1];
      let gap = '';
      if (e.kind === 'gave' || e.kind === 'took') return `<div class="astop"><span class="jt">${hm(e.at)}</span><span>🤝 <b>${e.kind === 'gave' ? `Gave ${esc(e.p.arr_no || '')} to ${esc(e.other || '')}` : `Took ${esc(e.p.arr_no || '')} from ${esc(e.other || '')}`}</b> <span class="muted small">${esc(e.p.dist || '')}</span></span></div>`;
      if (prev && e.kind !== 'pick') {
        const m = mins(prev.at, e.at);
        travels.push(m);
        gap = `<div class="agap ${m > 60 ? 'idle' : ''}">→ ${e.kind === 'wh' ? 'travel to warehouse' : 'travel'} <b>${dur(m)}</b>${m > 60 ? ' · long gap' : ''}</div>`;
      }
      if (e.kind === 'reach') {
        const m = mins(e.p.reached_at, e.p.picked_at);
        if (m != null) { waits.push(m); const d = distWait.get(e.p.dist) || []; d.push(m); distWait.set(e.p.dist, d); }
        return `${gap}<div class="astop"><span class="jt">${hm(e.at)}</span><span><b>Reached ${esc(e.p.dist || '')}</b> <span class="muted small">${esc(e.p.arr_no || '')} · ${e.p.meds} med(s)</span>${farText(e.p.reached_m) ? ` <span class="bad-text small">${farText(e.p.reached_m)}</span>` : ''}${mapLink(e.p.reached_loc)}
          <div class="small">${m == null ? '<span class="muted">not picked up yet</span>' : `waited <b class="${m > target('wait') ? 'bad-text' : ''}">${dur(m)}</b> · picked ${hm(e.p.picked_at)}`}</div></span></div>`;
      }
      if (e.kind === 'pick') {
        if (e.p.reached_at && e.p.reached_by === name) return '';   // shown with its "Reached"
        return `${gap}<div class="astop"><span class="jt">${hm(e.at)}</span><span><b>Picked up at ${esc(e.p.dist || '')}</b> <span class="muted small">${esc(e.p.arr_no || '')} · no "Reached" tap${e.p.reached_by && e.p.reached_by !== name ? ` (reached by ${esc(e.p.reached_by)})` : ''}</span></span></div>`;
      }
      return `${gap}<div class="astop"><span class="jt">${hm(e.at)}</span><span><b>Handed to ${esc(areaName(e.ps[0].warehouse_id))} warehouse</b> <span class="muted small">${e.ps.map((p) => esc(p.arr_no || '')).join(', ')}</span>${farText(e.ps[0].wh_handover_m) ? ` <span class="bad-text small">${farText(e.ps[0].wh_handover_m)}</span>` : ''}
        <div class="small">${e.ps.every((p) => p.wh_received_at) ? `received ${hm(e.ps[0].wh_received_at)}` : '<span class="bad-text">not received yet</span>'}</div></span></div>`;
    }).join('');
    const quick = ps.filter((p) => p.reached_by === name && p.reached_at && p.picked_at && mins(p.reached_at, p.picked_at) < 1).length;
    const stops = ps.filter((p) => p.picked_by === name || p.reached_by === name);
    const first = ev[0]?.at, last = ev[ev.length - 1]?.at;
    return `<div class="ocard"><div class="ohead"><div><b>${esc(name)}</b> <span class="muted small">${stops.length} stop(s) · ${fmtNum(stops.reduce((t, p) => t + (p.meds || 0), 0))} medicines${first ? ` · ${hm(first)} – ${hm(last)} (${dur(mins(first, last))})` : ''}</span></div></div>
      <div class="asum small">Avg wait at distributor <b>${D(avg(waits))}</b> · avg travel <b>${D(avg(travels))}</b>${quick ? ` · <span class="bad-text">${quick} tap(s) less than 1 min apart</span>` : ''}</div>
      <div class="atl">${rowsHtml}</div></div>`;
  }).join('');
  const dw = [...distWait.entries()].map(([d, ms]) => [d, avg(ms), ms.length]).sort((a, b) => b[1] - a[1]);
  box.innerHTML = cards + (dw.length ? `<h3 class="sub">Waiting time by distributor</h3><table class="tbl compact"><tr><th>Distributor</th><th class="num">Visits</th><th class="num">Avg wait</th></tr>
    ${dw.map(([d, m, n]) => `<tr><td>${esc(d || '')}</td><td class="num">${n}</td><td class="num ${m > target('wait') ? 'bad-text' : ''}">${dur(m)}</td></tr>`).join('')}</table>` : '');
}

// ---------- warehouse team ----------
function warehouse(box, data) {
  const bills = data.bills || [];
  if (!bills.length) { box.innerHTML = '<p class="empty">No bills received on this day.</p>'; return; }
  const ppl = new Map();
  const put = (n, k, m) => { if (!n) return; if (!ppl.has(n)) ppl.set(n, { recv: [], bill: [], put: [] }); ppl.get(n)[k].push(m); };
  bills.forEach((b) => {
    put(b.wh_received_by, 'recv', b.wh_handover_at && b.wh_received_at ? mins(b.wh_handover_at, b.wh_received_at) : null);
    put(b.bill_entered_by, 'bill', mins(b.wh_received_at, b.bill_entered_at));
    put(b.put_away_by, 'put', mins(b.bill_entered_at, b.put_away_at));
  });
  const cell = (m, t) => (m == null ? '<span class="muted">—</span>' : `<span class="${m > target(t) ? 'bad-text' : ''}">${dur(m)}</span>`);
  box.innerHTML = `<table class="tbl compact"><tr><th>Person</th><th class="num">Bills received</th><th class="num">Avg receive</th><th class="num">Rio entries</th><th class="num">Avg Rio entry</th><th class="num">Put away</th><th class="num">Avg put away</th></tr>
    ${[...ppl.entries()].map(([n, s]) => `<tr><td><b>${esc(n)}</b></td><td class="num">${s.recv.length}</td><td class="num">${cell(avg(s.recv), 'receive')}</td>
      <td class="num">${s.bill.length}</td><td class="num">${cell(avg(s.bill), 'bill')}</td><td class="num">${s.put.length}</td><td class="num">${cell(avg(s.put), 'putaway')}</td></tr>`).join('')}</table>
    <h3 class="sub">Each bill</h3>
    <div class="scroll"><table class="tbl compact"><tr><th>Arrangement no</th><th>Area</th><th>Distributor</th><th class="num">Meds</th><th>Brought by · handed</th><th>Received (photo)</th><th>Took</th><th>Rio entry</th><th>Took</th><th>Put away</th><th>Took</th><th>Total</th></tr>
    ${bills.map((b) => `<tr><td><b>${esc(b.arr_no || '')}</b></td><td>${esc(areaName(b.warehouse_id))}</td><td>${esc(b.dist || '')}</td><td class="num">${b.meds || ''}</td>
      <td>${b.delivery === 'direct' ? 'Distributor direct' : `${esc(b.wh_handover_by || '')} ${hm(b.wh_handover_at)}`}</td>
      <td>${b.wh_received_at ? `${hm(b.wh_received_at)} · ${esc(b.wh_received_by || '')}${b.photo_age > 300 ? ' <span class="bad-text small">⚠ old photo</span>' : ''}` : '<span class="bad-text">not received</span>'}</td>
      <td>${cell(b.wh_handover_at && b.wh_received_at ? mins(b.wh_handover_at, b.wh_received_at) : null, 'receive')}</td>
      <td>${b.bill_entered_at ? `${hm(b.bill_entered_at)} · ${esc(b.bill_entered_by || '')}` : ''}</td><td>${cell(mins(b.wh_received_at, b.bill_entered_at), 'bill')}</td>
      <td>${b.put_away_at ? `${hm(b.put_away_at)} · ${esc(b.put_away_by || '')}` : ''}</td><td>${cell(mins(b.bill_entered_at, b.put_away_at), 'putaway')}</td>
      <td>${D(mins(b.wh_received_at, b.put_away_at))}</td></tr>`).join('')}</table></div>`;
}
