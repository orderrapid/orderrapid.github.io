// Activity (Admin / Manager): what each delivery boy and each warehouse person did on one day, from their taps.
import { esc, $, $$, fmtNum, downloadExcel } from '../js/ui.js';
import { ops, areaName, call, opt, hm, dur, target, farText, fileUrl } from './lib.js';

const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const A = { day: '', area: '', tab: 'time' };
const mins = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 60000 : null);
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((t, x) => t + x, 0) / v.length : null; };
const D = (m) => (m == null ? '—' : dur(m));
const mapLink = (loc) => (loc?.lat ? ` <a href="https://maps.google.com/?q=${loc.lat},${loc.lng}" target="_blank" rel="noopener" class="small">map</a>` : '')
  + (loc?.office ? ` <span class="chip warn small">marked by ${esc(loc.office)} (office)</span>` : '') + (loc?.nospot ? ' <span class="muted small">⚠ spot not set</span>' : '');
// straight-line distance in km between two stamps
const kmBetween = (a, b) => { const R = 6371, r = (x) => (x * Math.PI) / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const ROAD = 1.35;

export async function drawActivity(el) {
  if (!A.day) A.day = istDay();
  const data = A.tab === 'time' ? await call('work_report', { p_from: A.day, p_to: A.day, p_wh: A.area ? Number(A.area) : null })
    : await call('ops_activity', { p_day: A.day, p_warehouse_id: A.area ? Number(A.area) : null });
  el.innerHTML = `<div class="ohdr"><h2>Activity</h2>
      <input type="date" id="ad" value="${A.day}">
      <select id="aa"><option value="">All areas</option>${ops.warehouses.map((w) => opt(w.id, w.name, A.area)).join('')}</select>
      <button class="btn ghost small" id="rf">Refresh</button></div>
    <div class="tabs2"><button data-t="time" class="${A.tab === 'time' ? 'on' : ''}">⏱ Team time</button><button data-t="boys" class="${A.tab === 'boys' ? 'on' : ''}">🛵 Delivery boys</button><button data-t="wh" class="${A.tab === 'wh' ? 'on' : ''}">🏬 Warehouse bills</button></div>
    <div id="ab"></div>`;
  $('#ad', el).onchange = (e) => { A.day = e.target.value || istDay(); drawActivity(el); };
  $('#aa', el).onchange = (e) => { A.area = e.target.value; drawActivity(el); };
  $('#rf', el).onclick = () => drawActivity(el);
  $$('.tabs2 button', el).forEach((b) => (b.onclick = () => { A.tab = b.dataset.t; drawActivity(el); }));
  ({ boys, wh: warehouse, time: teamTime })[A.tab]($('#ab', el), data);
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
  const distWait = new Map(), kmOf = new Map();
  const cards = [...by.entries()].map(([name, ps]) => {
    // events of the day in time order
    const ev = [];
    ps.forEach((p) => {
      if (p.reached_at && p.reached_by === name) ev.push({ at: p.reached_at, kind: 'reach', p });
      if (p.picked_at && p.picked_by === name) ev.push({ at: p.picked_at, kind: 'pick', p });
      (p.log || []).filter((g) => g.action === 'handed over' && (g.from === name || g.to === name))
        .forEach((g) => ev.push({ at: g.at, kind: g.from === name ? 'gave' : 'took', p, other: g.from === name ? g.to : g.from }));
      (p.log || []).filter((g) => g.action === 'given to porter' && g.from === name).forEach((g) => ev.push({ at: g.at, kind: 'por', p, other: g.to, note: g.note }));
      (p.log || []).filter((g) => g.action === 'warehouse: not received' && g.from === name).forEach((g) => ev.push({ at: g.at, kind: 'nr', p, other: g.to, note: g.note }));
    });
    (data.status || []).filter((g) => g.who === name).forEach((g) => ev.push({ at: g.at, kind: 'st', g }));
    const wh = new Map();   // one hand-over tap can cover many pickups
    ps.filter((p) => p.wh_handover_at && p.wh_handover_by === name).forEach((p) => {
      const k = p.wh_handover_at; if (!wh.has(k)) wh.set(k, { at: p.wh_handover_at, kind: 'wh', ps: [] }); wh.get(k).ps.push(p);
    });
    ev.push(...wh.values());
    ev.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const waits = [], travels = [];
    const rowsHtml = ev.map((e, i) => {
      const prev = ev.slice(0, i).reverse().find((x) => x.kind !== 'st');
      let gap = '';
      if (e.kind === 'st') {
        const nx = ev.slice(i + 1).find((x) => x.kind !== 'st' || x.g.state !== e.g.state), m = nx ? mins(e.at, nx.at) : null;
        const t = { wait: `⏳ Waiting for more orders${m != null ? ` — <b>${dur(m)}</b>` : ''}`, next: `→ Chose next pickup: <b>${esc(e.g.dist || '')}</b>`, warehouse: '🏬 Going to warehouse',
          free: '', callback: `🔙 Office (${esc(e.g.note || '')}) asked to come back` }[e.g.state];
        return t ? `<div class="astop"><span class="jt">${hm(e.at)}</span><span class="${e.g.state === 'callback' || (e.g.state === 'wait' && m > target('pilot_wait')) ? 'bad-text' : 'muted'}">${t}</span></div>` : '';
      }
      if (e.kind === 'por') return `<div class="astop"><span class="jt">${hm(e.at)}</span><span>🚚 <b>Gave ${esc(e.p.arr_no || '')} to porter ${esc(e.other || '')}</b> <span class="muted small">${esc(e.note || '')}</span></span></div>`;
      if (e.kind === 'nr') return `<div class="astop"><span class="jt">${hm(e.at)}</span><span class="bad-text">❌ <b>Warehouse (${esc(e.other || '')}) said NOT received</b> ${esc(e.p.arr_no || '')}${e.note ? ` — ${esc(e.note)}` : ''}</span></div>`;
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
          <div class="small">${m == null ? '<span class="muted">not picked up yet</span>' : `waited <b class="${m > target('wait') ? 'bad-text' : ''}">${dur(m)}</b> · picked ${hm(e.p.picked_at)}${mapLink(e.p.picked_loc)}${e.p.pk_bill ? ' · <a href="#" class="small" data-bp="' + esc(e.p.pk_bill) + '">bill photo</a>' : ''}`}</div></span></div>`;
      }
      if (e.kind === 'pick') {
        if (e.p.reached_at && e.p.reached_by === name) return '';   // shown with its "Reached"
        return `${gap}<div class="astop"><span class="jt">${hm(e.at)}</span><span><b>Picked up at ${esc(e.p.dist || '')}</b> <span class="muted small">${esc(e.p.arr_no || '')} · no "Reached" tap${e.p.reached_by && e.p.reached_by !== name ? ` (reached by ${esc(e.p.reached_by)})` : ''}</span>${farText(e.p.picked_m) ? ` <span class="bad-text small">${farText(e.p.picked_m)}</span>` : ''}${mapLink(e.p.picked_loc)}</span></div>`;
      }
      return `${gap}<div class="astop"><span class="jt">${hm(e.at)}</span><span><b>Handed to ${esc(areaName(e.ps[0].warehouse_id))} warehouse</b> <span class="muted small">${e.ps.map((p) => esc(p.arr_no || '')).join(', ')}</span>${farText(e.ps[0].wh_handover_m) ? ` <span class="bad-text small">${farText(e.ps[0].wh_handover_m)}</span>` : ''}${mapLink(e.ps[0].wh_handover_loc)}
        <div class="small">${e.ps.every((p) => p.wh_received_at) ? `received ${hm(e.ps[0].wh_received_at)}` : '<span class="bad-text">not received yet</span>'}</div></span></div>`;
    }).join('');
    const nrN = ev.filter((e) => e.kind === 'nr').length;
    const waitMin = ev.reduce((t, e, i) => { if (e.kind !== 'st' || e.g.state !== 'wait') return t; const nx = ev.slice(i + 1).find((x) => x.kind !== 'st' || x.g.state !== 'wait'); return t + (nx ? mins(e.at, nx.at) : 0); }, 0);
    const quick = ps.filter((p) => p.reached_by === name && p.reached_at && p.picked_at && mins(p.reached_at, p.picked_at) < 1).length;
    const stops = ps.filter((p) => p.picked_by === name || p.reached_by === name);
    const first = ev[0]?.at, last = ev[ev.length - 1]?.at;
    // km: from stamp to stamp in time order (reached → picked if no reached → warehouse)
    const pts = []; let noLoc = 0;
    ev.forEach((e) => { const loc = e.kind === 'reach' ? (e.p.reached_loc?.lat ? e.p.reached_loc : e.p.picked_loc) : e.kind === 'pick' ? (e.p.reached_at && e.p.reached_by === name ? null : e.p.picked_loc) : e.kind === 'wh' ? e.ps[0].wh_handover_loc : null;
      if (e.kind === 'gave' || e.kind === 'took' || e.kind === 'nr' || e.kind === 'st' || e.kind === 'por' || (e.kind === 'pick' && e.p.reached_at && e.p.reached_by === name)) return;
      if (loc?.lat) pts.push(loc); else noLoc++; });
    let km = 0; for (let i = 1; i < pts.length; i++) km += kmBetween(pts[i - 1], pts[i]);
    kmOf.set(name, { km, stops: pts.length, noLoc });
    return `<div class="ocard"><div class="ohead"><div><b>${esc(name)}</b> <span class="muted small">${stops.length} stop(s) · ${fmtNum(stops.reduce((t, p) => t + (p.meds || 0), 0))} medicines${first ? ` · ${hm(first)} – ${hm(last)} (${dur(mins(first, last))})` : ''}</span></div></div>
      <div class="asum small">${kmOf.get(name).stops > 1 ? `🛣 <b>${kmOf.get(name).km.toFixed(1)} km</b> straight line · about <b>${Math.round(kmOf.get(name).km * ROAD)} km</b> by road · ` : ''}${kmOf.get(name).noLoc ? `<span class="bad-text">${kmOf.get(name).noLoc} stop(s) without location</span> · ` : ''}Avg wait at distributor <b>${D(avg(waits))}</b> · avg travel <b>${D(avg(travels))}</b>${quick ? ` · <span class="bad-text">${quick} tap(s) less than 1 min apart</span>` : ''}${nrN ? ` · <span class="bad-text">${nrN} "not received" at warehouse</span>` : ''}${waitMin ? ` · waited for orders <b>${dur(waitMin)}</b>` : ''}</div>
      <div class="atl">${rowsHtml}</div></div>`;
  }).join('');
  const dw = [...distWait.entries()].map(([d, ms]) => [d, avg(ms), ms.length]).sort((a, b) => b[1] - a[1]);
  box.innerHTML = `<div class="row" style="justify-content:flex-end"><button class="btn small" id="bxl">⬇ Download Excel (km per delivery boy)</button></div>` + cards + (dw.length ? `<h3 class="sub">Waiting time by distributor</h3><table class="tbl compact"><tr><th>Distributor</th><th class="num">Visits</th><th class="num">Avg wait</th></tr>
    ${dw.map(([d, m, n]) => `<tr><td>${esc(d || '')}</td><td class="num">${n}</td><td class="num ${m > target('wait') ? 'bad-text' : ''}">${dur(m)}</td></tr>`).join('')}</table>` : '');
  $$('[data-bp]', box).forEach((a) => (a.onclick = async (e) => { e.preventDefault(); const u = await fileUrl(a.dataset.bp); if (u) window.open(u, '_blank'); }));
  $('#bxl', box).onclick = () => downloadExcel(`delivery-boys-${A.day}.xlsx`, { 'Km per boy': [['Delivery boy', 'Stops with location', 'Km (straight line)', 'Km by road (about)', 'Stops without location'],
    ...[...kmOf.entries()].map(([n, k]) => [n, k.stops, Number(k.km.toFixed(1)), Math.round(k.km * ROAD), k.noLoc])] });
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

// ---------- team time: start / end of every activity, breaks, no work, gaps ----------
const KC = { receive: '#5DCAA5', upload: '#7F77DD', putaway: '#EF9F27', ordering: '#378ADD', calls: '#0F6E56', other: '#D4537E', break: '#F09595', nowork: '#B3B3B3' };
const KN = { receive: 'Receive', upload: 'Bill upload', putaway: 'Put away', ordering: 'Ordering', calls: 'Customer calls', other: 'Other task', break: 'Break', nowork: 'No work' };
function teamTime(box, data) {
  const logs = data.logs || [];
  if (!logs.length) { box.innerHTML = '<p class="empty">Nobody tapped Start duty or any task on this day.</p>'; return; }
  const d0 = Date.parse(new Date(`${A.day}T00:00:00+05:30`)), d1 = d0 + 864e5, now = Date.now();
  const clip = (t) => Math.min(Math.max(t, d0), Math.min(d1, now));
  const pausedNow = (l) => (l.pauses || []).filter((p) => !p.until).reduce((t, p) => t + (now - Date.parse(p.at)) / 1000, 0);
  const net = (l) => Math.max(0, ((l.ended_at ? Date.parse(l.ended_at) : now) - Date.parse(l.started_at)) / 60000 - ((l.paused_sec || 0) + (l.ended_at ? 0 : pausedNow(l))) / 60);
  const people = new Map();
  logs.forEach((l) => { if (!people.has(l.user_id)) people.set(l.user_id, { name: l.name, role: l.role, logs: [] }); people.get(l.user_id).logs.push(l); });
  const rows = [...people.values()].map((p) => {
    const duty = p.logs.filter((l) => l.kind === 'duty');
    const dutyMin = duty.reduce((t, l) => t + Math.max(0, (clip(l.ended_at ? Date.parse(l.ended_at) : now) - clip(Date.parse(l.started_at))) / 60000), 0);
    const of = (k) => p.logs.filter((l) => l.kind === k);
    const sum = (ls) => ls.reduce((t, l) => t + net(l), 0);
    const up = of('upload').filter((l) => l.status === 'done'), pa = of('putaway').filter((l) => l.status === 'done'), rc = of('receive');
    const work = sum(of('upload')) + sum(of('putaway')) + sum(rc) + sum(of('ordering')) + sum(of('calls')) + sum(of('other')), brk = sum(of('break')), idle = sum(of('nowork'));
    // by job: time + how much was done
    const jobs = [['receive', 'Receive bills', rc.length + ' bill(s)'], ['upload', 'Bill upload', up.filter((l) => l.end_type !== 'draft').length + ' bill(s)'], ['putaway', 'Put away', pa.length + ' bill(s)'],
      ['ordering', 'Ordering', of('ordering').filter((l) => l.end_type === 'placed').length + ' distributor order(s)'], ['calls', 'Customer calls', of('calls').filter((l) => l.end_type === 'called').length + ' call(s)']]
      .map(([k, n, done]) => ({ k, n, min: sum(of(k)), done })).filter((j) => j.min > 0 || of(j.k).length);
    const others = new Map(); of('other').forEach((l) => { const n = l.sub || 'Other'; if (!others.has(n)) others.set(n, { min: 0, n: 0, notes: [] }); const o = others.get(n); o.min += net(l); o.n++; if (l.label) o.notes.push(l.label); });
    others.forEach((o, n) => jobs.push({ k: 'other', n, min: o.min, done: `${o.n} time(s)${o.notes.length ? ` — ${o.notes.slice(0, 3).join('; ')}` : ''}` }));
    const meds = up.reduce((t, l) => t + (l.meds || 0), 0), upMin = sum(up);
    const drafts = up.filter((l) => l.end_type === 'draft').length;
    const forgot = p.logs.filter((l) => l.kind !== 'duty' && l.status !== 'done' && net(l) > 120);
    const start = Math.min(...p.logs.map((l) => clip(Date.parse(l.started_at)))), end = Math.max(...p.logs.map((l) => clip(l.ended_at ? Date.parse(l.ended_at) : now)));
    return { ...p, jobs, drafts, dutyMin, work, brk, idle, gap: Math.max(0, dutyMin - work - brk - idle), up, pa, rc, meds, upMin, forgot, start, end,
      avgUp: up.length ? sum(up) / up.length : null, avgPa: pa.length ? sum(pa) / pa.length : null, avgRc: rc.length ? sum(rc) / rc.length : null };
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const s0 = Math.min(...rows.map((r) => r.start)), s1 = Math.max(...rows.map((r) => r.end)), span = Math.max(s1 - s0, 36e5);
  const pos = (t) => ((clip(t) - s0) / span) * 100;
  const bar = (r) => {
    const segs = r.logs.map((l) => { const a = pos(Date.parse(l.started_at)), b = pos(l.ended_at ? Date.parse(l.ended_at) : now);
      return l.kind === 'duty' ? `<div class="tseg duty" style="left:${a}%;width:${Math.max(b - a, 0.3)}%"></div>`
        : `<div class="tseg" title="${esc(`${KN[l.kind] || l.kind}${l.sub ? ` (${l.sub})` : ''}${l.label ? ` — ${l.label}` : ''} ${hm(l.started_at)}–${l.ended_at ? hm(l.ended_at) : 'now'}`)}" style="left:${a}%;width:${Math.max(b - a, 0.4)}%;background:${KC[l.kind] || '#999'}"></div>`
        + (l.pauses || []).map((p) => { const pa = pos(Date.parse(p.at)), pb = pos(p.until ? Date.parse(p.until) : now); return `<div class="tseg pz" title="Paused: ${esc(p.reason || '')}" style="left:${pa}%;width:${Math.max(pb - pa, 0.3)}%"></div>`; }).join(''); }).join('');
    return `<div class="tbar">${segs}</div>`;
  };
  const hours = []; for (let t = Math.ceil(s0 / 36e5) * 36e5; t <= s1; t += 36e5) hours.push(t);
  const cell = (m) => (m == null ? '—' : dur(m));
  box.innerHTML = `<div class="tlegend">${Object.entries(KN).map(([k, n]) => `<span><i style="background:${KC[k]}"></i>${n}</span>`).join('')}<span><i class="pzl"></i>Paused</span><span><i class="dutyl"></i>On duty, nothing tapped</span></div>
    <div class="ttl"><div class="tscale">${hours.map((t) => `<span style="left:${pos(t)}%">${new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric' })}</span>`).join('')}</div>
      ${rows.map((r) => `<div class="trow"><div class="tname"><b>${esc(r.name)}</b><span class="muted small">${esc(r.role || '')}</span></div>${bar(r)}</div>`).join('')}</div>
    <div class="scroll"><table class="tbl compact"><tr><th>Person</th><th class="num">On duty</th><th class="num">Working</th><th class="num">Bills received</th><th class="num">Bills uploaded</th><th class="num">Avg upload</th>
      <th class="num">Bills put away</th><th class="num">Avg put away</th><th class="num">Medicines / hour (upload)</th><th class="num">Break</th><th class="num">No work</th><th class="num">Gaps</th><th>Check</th></tr>
      ${rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td class="num">${cell(r.dutyMin)}</td><td class="num">${cell(r.work)}</td><td class="num">${r.rc.length}${r.avgRc ? ` <span class="muted small">(${dur(r.avgRc)})</span>` : ''}</td>
        <td class="num">${r.up.length - r.drafts}${r.drafts ? ` <span class="muted small">+${r.drafts} draft</span>` : ''}</td><td class="num">${cell(r.avgUp)}</td><td class="num">${r.pa.length}</td><td class="num">${cell(r.avgPa)}</td>
        <td class="num">${r.upMin > 5 ? fmtNum(Math.round(r.meds / (r.upMin / 60))) : '—'}</td><td class="num">${cell(r.brk)}</td><td class="num">${cell(r.idle)}</td>
        <td class="num ${r.gap > 30 ? 'bad-text' : ''}">${cell(r.gap)}</td>
        <td>${r.forgot.map((l) => `<span class="chip bad small">${esc(KN[l.kind] || l.kind)} open ${dur(net(l))} — forgot to end?</span>`).join(' ')}</td></tr>`).join('')}</table></div>
    <h3 class="sub">By job</h3>
    <div class="scroll"><table class="tbl compact"><tr><th>Person</th><th>Job</th><th class="num">Time</th><th>Done</th></tr>
      ${rows.map((r) => r.jobs.map((j, i) => `<tr>${i ? '<td></td>' : `<td rowspan="1"><b>${esc(r.name)}</b></td>`}<td><i class="jdot" style="background:${KC[j.k]}"></i>${esc(j.n)}</td><td class="num">${dur(j.min)}</td><td class="small">${esc(j.done)}</td></tr>`).join('')).join('')}</table></div>
    <button class="btn small" id="txl">⬇ Download Excel (every start / end)</button>`;
  $('#txl', box).onclick = () => {
    const t = (v) => (v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
    downloadExcel(`team-time-${A.day}.xlsx`, {
      Summary: [['Person', 'Role', 'On duty (min)', 'Working (min)', 'Bills received', 'Bills uploaded', 'Avg upload (min)', 'Bills put away', 'Avg put away (min)', 'Break (min)', 'No work (min)', 'Gaps (min)'],
        ...rows.map((r) => [r.name, r.role, Math.round(r.dutyMin), Math.round(r.work), r.rc.length, r.up.length, r.avgUp == null ? '' : Math.round(r.avgUp), r.pa.length, r.avgPa == null ? '' : Math.round(r.avgPa), Math.round(r.brk), Math.round(r.idle), Math.round(r.gap)])],
      'By job': [['Person', 'Job', 'Time (min)', 'Done'], ...rows.flatMap((r) => r.jobs.map((j) => [r.name, j.n, Math.round(j.min), j.done]))],
      Activities: [['Person', 'Activity', 'Type / task', 'Bill / note', 'Start', 'End', 'Paused (min)', 'Net time (min)', 'Pauses'],
        ...logs.map((l) => [l.name, KN[l.kind] || 'Duty', l.sub || '', l.label || '', t(l.started_at), t(l.ended_at), Math.round((l.paused_sec || 0) / 60), Math.round(net(l)),
          (l.pauses || []).map((p) => `${t(p.at)}–${t(p.until)} ${p.reason || ''}`).join(' | ')])],
    });
  };
}
