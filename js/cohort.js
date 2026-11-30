// Customer cohort (Admin only): customers grouped by the month / week of their
// first bill at the warehouse, and how many came back in each later period.
import { sb, check, warehouseName } from './db.js';
import { esc, $, fmtDate, fmtNum, downloadExcel, addDays } from './ui.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const opts = { grain: 'month', show: 'pct', chronic: false, weeks: 26, months: 0 };

const addMonths = (iso, k) => { const [y, m] = iso.split('-').map(Number); const t = (y * 12 + (m - 1)) + k; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`; };
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const weekStart = (iso) => { const d = new Date(`${iso}T00:00:00Z`); const wd = (d.getUTCDay() + 6) % 7; return addDays(iso, -wd); };
const label = (iso, grain) => {
  const [y, m, d] = iso.split('-').map(Number);
  if (grain === 'month') return `${MON[m - 1]} ${y}`;
  const e = addDays(iso, 6).split('-').map(Number);
  return `${d} ${MON[m - 1]} – ${e[2]} ${MON[e[1] - 1]} ${String(e[0]).slice(2)}`;
};

export async function drawCohort(view, wh) {
  view.innerHTML = `
    <div class="filters">
      <label class="small">Group customers by <select id="cg"><option value="month">Month of first bill</option><option value="week">Week of first bill</option></select></label>
      <label class="small">Show <select id="cs"><option value="pct">% who came back</option><option value="n">Customers who came back</option><option value="a">₹ they spent</option></select></label>
      <label class="small" id="crange"></label>
      <label class="small"><input type="checkbox" id="cc"> Chronic customers only</label>
      <button class="btn ghost small" id="cdl">Download Excel</button>
    </div>
    <div id="cout"><div class="loading">Loading…</div></div>`;
  const out = $('#cout', view);
  const setRange = () => {
    $('#crange', view).innerHTML = opts.grain === 'week'
      ? `Weeks <select id="cr">${[13, 26, 52].map((n) => `<option value="${n}" ${opts.weeks === n ? 'selected' : ''}>last ${n}</option>`).join('')}</select>`
      : `Months <select id="cr">${[[0, 'all'], [6, 'last 6'], [12, 'last 12'], [24, 'last 24']].map(([n, l]) => `<option value="${n}" ${opts.months === n ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    $('#cr', view).onchange = (e) => { if (opts.grain === 'week') opts.weeks = Number(e.target.value); else opts.months = Number(e.target.value); load(); };
  };
  $('#cg', view).value = opts.grain; $('#cs', view).value = opts.show; $('#cc', view).checked = opts.chronic;
  $('#cg', view).onchange = (e) => { opts.grain = e.target.value; setRange(); load(); };
  $('#cs', view).onchange = (e) => { opts.show = e.target.value; paint(); };
  $('#cc', view).onchange = (e) => { opts.chronic = e.target.checked; load(); };
  setRange();

  let data = null, rows = [], maxK = 0, lastP = null;

  async function load() {
    out.innerHTML = '<div class="loading">Loading…</div>';
    const status = await sb.rpc('sales_status').then(check).catch(() => []);
    const last = status.find((s) => String(s.warehouse_id) === String(wh))?.last_date;
    let from = null;
    if (last) {
      if (opts.grain === 'week') from = addDays(weekStart(last), -7 * (opts.weeks - 1));
      else if (opts.months) from = addMonths(monthStart(last), -(opts.months - 1));
    }
    try {
      data = await sb.rpc('customer_cohort', { p_warehouse_id: Number(wh), p_grain: opts.grain, p_from: from, p_chronic: opts.chronic }).then(check);
    } catch (e) { out.innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
    shape(); paint();
  }

  function shape() {
    const g = data.grain, by = new Map();
    lastP = data.last ? (g === 'week' ? weekStart(data.last) : monthStart(data.last)) : null;
    for (const [c, k, n, a] of data.cells) {
      if (!by.has(c)) by.set(c, { c, size: 0, first: 0, k: {} });
      const r = by.get(c);
      if (k === 0) { r.size = Number(n); r.first = Number(a); } else r.k[k] = { n: Number(n), a: Number(a) };
    }
    rows = [...by.values()];
    const periodsBetween = (c) => (g === 'week' ? Math.round((Date.parse(lastP) - Date.parse(c)) / (7 * 86400000))
      : (Number(lastP.slice(0, 4)) - Number(c.slice(0, 4))) * 12 + Number(lastP.slice(5, 7)) - Number(c.slice(5, 7)));
    rows.forEach((r) => (r.maxK = lastP ? periodsBetween(r.c) : 0));
    maxK = Math.max(0, ...rows.map((r) => r.maxK));
    if (g === 'week') maxK = Math.min(maxK, 26);
  }

  const unit = () => (data.grain === 'week' ? 'Week' : 'Month');
  const cellVal = (r, k) => {
    if (k > r.maxK) return null;
    const x = r.k[k] || { n: 0, a: 0 };
    return { pct: r.size ? (100 * x.n) / r.size : 0, n: x.n, a: x.a };
  };

  function paint() {
    if (!rows.length) {
      out.innerHTML = `<p class="muted">No customers with a mobile number in the uploaded sales for ${esc(warehouseName(wh))}${opts.chronic ? ' whose first bill had a Chronic medicine' : ''}.</p>`;
      return;
    }
    const ks = Array.from({ length: maxK }, (_, i) => i + 1);
    // average over cohorts that have this period complete (weighted by size); a running period is left out
    const avg = ks.map((k) => {
      const rs = rows.filter((r) => k < r.maxK);   // complete periods only
      const size = rs.reduce((s, r) => s + r.size, 0), n = rs.reduce((s, r) => s + (r.k[k]?.n || 0), 0), a = rs.reduce((s, r) => s + (r.k[k]?.a || 0), 0);
      return rs.length ? { pct: size ? (100 * n) / size : 0, n: n / rs.length, a: a / rs.length } : null;
    });
    const fmt = (v) => (v == null ? '' : opts.show === 'pct' ? `${v.pct.toFixed(0)}%` : opts.show === 'n' ? fmtNum(v.n) : `₹${fmtNum(v.a)}`);
    const shade = (v) => (v == null ? '' : `style="background:rgba(37,99,235,${Math.min(0.75, (v.pct / 60) * 0.75).toFixed(2)})${v.pct > 35 ? ';color:#fff' : ''}"`);
    const running = (r, k) => k === r.maxK;
    const total = rows.reduce((s, r) => s + r.size, 0);
    out.innerHTML = `
      <p class="muted small">Each row = customers whose <b>first bill</b> at ${esc(warehouseName(wh))} was in that ${unit().toLowerCase()}.
        ${unit()} 1 = the next ${unit().toLowerCase()}, ${unit()} 2 = the one after, and so on. Each cell shows ${opts.show === 'pct' ? 'what % of them bought again in that ' + unit().toLowerCase() : opts.show === 'n' ? 'how many of them bought again in that ' + unit().toLowerCase() : 'what they spent in that ' + unit().toLowerCase()}.
        Customers are counted by mobile number. Sales uploaded ${fmtDate(data.first)} to ${fmtDate(data.last)}, so the earliest rows include old customers seen for the first time in the uploaded data.
        <i>Italic</i> = ${unit().toLowerCase()} still running (not complete yet).</p>
      <div class="kv">
        <div><span>Customers in these ${data.grain === 'week' ? 'weeks' : 'months'}</span><b>${fmtNum(total)}</b></div>
        ${avg[0] ? `<div><span>Came back next ${unit().toLowerCase()} (average)</span><b>${avg[0].pct.toFixed(0)}%</b></div>` : ''}
        ${avg[2] ? `<div><span>Still buying in ${unit().toLowerCase()} 3 (average)</span><b>${avg[2].pct.toFixed(0)}%</b></div>` : ''}
      </div>
      <div class="scroll"><table class="tbl rep cohort">
        <tr><th>First ${unit().toLowerCase()}</th><th class="num">New customers</th><th class="num">₹ in first ${unit().toLowerCase()}</th>
          ${ks.map((k) => `<th class="num">${unit()} ${k}</th>`).join('')}</tr>
        ${rows.map((r) => `<tr><td><b>${esc(label(r.c, data.grain))}</b></td><td class="num">${fmtNum(r.size)}</td><td class="num">₹${fmtNum(r.first)}</td>
          ${ks.map((k) => { const v = cellVal(r, k); return `<td class="num${running(r, k) ? ' running' : ''}" ${shade(v)}>${fmt(v)}</td>`; }).join('')}</tr>`).join('')}
        <tr class="avg"><td><b>Average</b></td><td class="num">${fmtNum(total / rows.length)}</td><td class="num">₹${fmtNum(rows.reduce((s, r) => s + r.first, 0) / rows.length)}</td>
          ${avg.map((v) => `<td class="num" ${shade(v)}>${fmt(v)}</td>`).join('')}</tr>
      </table></div>`;
  }

  $('#cdl', view).onclick = () => {
    if (!data) return;
    const ks = Array.from({ length: maxK }, (_, i) => i + 1);
    const sheet = (key) => rows.map((r) => {
      const o = { [`First ${unit().toLowerCase()}`]: label(r.c, data.grain), 'New customers': r.size, '₹ in first': r.first };
      ks.forEach((k) => { const v = cellVal(r, k); o[`${unit()} ${k}`] = v == null ? '' : key === 'pct' ? Number(v.pct.toFixed(1)) : v[key]; });
      return o;
    });
    downloadExcel(`Customer cohort ${warehouseName(wh)} by ${data.grain}${opts.chronic ? ' chronic' : ''}.xlsx`,
      { '% came back': sheet('pct'), 'Customers came back': sheet('n'), '₹ spent': sheet('a') });
  };

  load();
}
