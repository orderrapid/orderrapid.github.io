// Medicine history: search a medicine and see everything that happened to it.
import { sb, check, warehouseName, rememberWarehouse } from '../db.js';
import { esc, $, $$, fmtDate, fmtDateTime, fmtNum, downloadExcel, todayISO } from '../ui.js';

const isoDaysAgo = (n) => new Date(Date.now() + 330 * 60000 - n * 86400000).toISOString().slice(0, 10);
const METHOD = { call: 'Call', pharmarack: 'Pharmarack', excel: 'Excel sheet shared', software: 'Distributor software', other: 'Other' };
const KINDS = [['sale', 'Sales'], ['purchase', 'Purchases'], ['return', 'Returns'], ['order', 'Orders'], ['arrived', 'Arrived'], ['bounced', 'Bounced'],
  ['stock', 'Stock counts'], ['admin_sheet', 'Admin sheet'], ['cust_bounce', 'Customer bounce'], ['short', 'Short in market'], ['blocked', 'Blocked'], ['discontinued', 'Discontinued']];
const BOUNCE_REASON = { first_enquiry: 'First Time Enquiry', our_mistake: 'Our Mistake', stock_out: 'Sudden Stock out', slow: 'Very Slow Moving Item',
  jit: 'JIT', available: 'Already available', others: 'Others', short: 'Short in market', monopoly: 'Monopolic Item' };
const BOUNCE_TYPE = { non_medicine: 'Non Medicine', acute: 'Acute', chronic: 'Chronic' };
const KIND_LABEL = Object.fromEntries(KINDS.map(([k, l]) => [k, l.replace(/s$/, '')]));
const PERIODS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last 1 year'], [0, 'All history']];

export function historyLink(itemId, name, wh) {
  return `<a class="medlink" href="#/history?id=${itemId}${wh ? `&wh=${wh}` : ''}" title="See the history of this medicine">${esc(name)}</a>`;
}

export default {
  title: 'Medicine history',
  roles: ['admin', 'manager', 'purchase'],
  async render(el) {
    el.classList.add('wide-page');
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const H = { id: Number(params.get('id')) || null, wh: params.get('wh') ?? '', days: 30, kinds: new Set(), data: null };
    const whs = await sb.from('warehouses').select('id, name').eq('active', true).order('name').then(check);

    el.innerHTML = `
      <h1>Medicine history</h1>
      <div class="card">
        <div class="filters">
          <div class="search-wrap" style="position:relative;flex:1;min-width:260px">
            <input type="search" id="mq" placeholder="Type a medicine, e.g. dolo 650" autocomplete="off" style="width:100%">
            <div id="mres" class="suggest" hidden></div>
          </div>
          <label class="small">Warehouse <select id="mwh"><option value="">All warehouses</option>${whs.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('')}</select></label>
          <label class="small">Period <select id="mper">${PERIODS.map(([d, l]) => `<option value="${d}">${l}</option>`).join('')}</select></label>
        </div>
      </div>
      <div id="mout"><p class="muted">Search a medicine to see its sales, purchases, orders, arrivals, bounces and stock counts.</p></div>`;
    $('#mwh', el).value = H.wh;
    $('#mper', el).value = String(H.days);
    $('#mwh', el).onchange = (e) => { H.wh = e.target.value; if (H.wh) rememberWarehouse(H.wh); load(); };
    $('#mper', el).onchange = (e) => { H.days = Number(e.target.value); load(); };

    // ---- search
    const mq = $('#mq', el), mres = $('#mres', el);
    let t = null, results = [];
    mq.oninput = () => { clearTimeout(t); t = setTimeout(search, 250); };
    mq.onkeydown = (e) => { if (e.key === 'Enter' && results[0]) { e.preventDefault(); pick(results[0].id); } if (e.key === 'Escape') mres.hidden = true; };
    document.addEventListener('click', (e) => { if (!e.target.closest('.search-wrap')) mres.hidden = true; });
    async function search() {
      const q = mq.value.trim();
      if (q.length < 2) { mres.hidden = true; return; }
      results = await sb.rpc('search_medicines', { p_q: q }).then(check).catch(() => []);
      mres.innerHTML = results.length ? results.map((r) => `<button type="button" data-id="${r.id}"><b>${esc(r.name)}</b> <span class="muted">${esc(r.pack || '')}</span>
          <span class="small muted" style="float:right">${r.sold90 ? `sold ${fmtNum(r.sold90)} in 90 days` : 'no sale in 90 days'}${r.status !== 'active' ? ' · discontinued' : ''}</span></button>`).join('')
        : '<div class="muted small" style="padding:8px">No medicine found. Try fewer letters.</div>';
      mres.hidden = false;
      $$('button', mres).forEach((b) => (b.onclick = () => pick(Number(b.dataset.id))));
    }
    function pick(id) {
      mres.hidden = true; H.id = id;
      history.replaceState(null, '', `#/history?id=${id}${H.wh ? `&wh=${H.wh}` : ''}`);
      load();
    }

    // ---- load + draw
    async function load() {
      if (!H.id) return;
      const out = $('#mout', el);
      out.innerHTML = '<div class="loading">Loading…</div>';
      const from = H.days ? isoDaysAgo(H.days) : '2000-01-01';
      try {
        H.data = await sb.rpc('medicine_history', { p_item_id: H.id, p_warehouse_id: H.wh ? Number(H.wh) : null, p_from: from, p_to: todayISO() }).then(check);
      } catch (e) { out.innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
      mq.value = `${H.data.item.name} ${H.data.item.pack || ''}`.trim();
      draw();
    }

    const money = (n) => (n == null ? '' : `₹${fmtNum(Number(n), 2)}`);
    function line(e) {
      const wh = H.wh ? '' : `<span class="pill">${esc(e.wh)}</span> `;
      switch (e.kind) {
        case 'sale': return { what: 'Sales', det: `${wh}${fmtNum(e.bills)} bill(s) · ${money(e.amount)} <button class="linkbtn bills" data-d="${e.date}" data-w="${e.warehouse_id}">see bills</button>`, qty: `−${fmtNum(e.qty)}`, cls: 'down' };
        case 'purchase': return { what: 'Purchase', det: `${wh}<b>${esc(e.dist)}</b> · Bill ${esc(e.bill)}${e.rate ? ` · ${money(e.rate)} per strip` : ''}${e.grn ? '' : ' <span class="muted small">(no GRN time)</span>'}`, qty: `+${fmtNum(e.qty)}`, cls: 'up' };
        case 'return': return { what: 'Purchase return', det: `${wh}${esc(e.dist)} · Ref ${esc(e.ref || '')} · ${fmtNum(e.loose)} loose`, qty: e.qty != null ? `−${fmtNum(e.qty)}` : '', cls: 'down' };
        case 'order': return { what: 'Order placed', det: `${wh}PO <b>${esc(e.no || '')}</b> · ${esc(e.dist)} · by ${esc(e.by || '?')}${e.method ? ` · via ${esc(e.method === 'other' && e.method_note ? `Other: ${e.method_note}` : METHOD[e.method] || e.method)}` : ''}${e.sugg && e.sugg !== e.dist ? ` · <span class="warn-text">Admin suggested ${esc(e.sugg)}</span>` : ''}${e.cancelled ? ' · <b class="bounce-text">cancelled</b>' : ''}`, qty: fmtNum(e.qty) };
        case 'arrived': return { what: e.late ? 'Arrived (late)' : 'Arrived', det: `${wh}PO ${esc(e.no || '')} · ${esc(e.dist)} · ${fmtNum(e.got)} of ${fmtNum(e.ordered)}${e.hours != null ? ` · ${fmtNum(e.hours, 1)} h after order` : ''}${e.source === 'auto' ? ' · from purchase upload' : e.source ? ' · marked by hand' : ''}`, qty: '', cls: 'up' };
        case 'bounced': return { what: 'Bounced', det: `${wh}PO ${esc(e.no || '')} · ${esc(e.dist)} · ${fmtNum(e.ordered)} ordered${e.other ? ` · <b>bought from ${esc(e.other)}</b>` : ' · nothing came'}`, qty: '', cls: 'down' };
        case 'stock': return { what: 'Stock count', det: `${wh}${fmtNum(e.loose)} loose · ${esc(e.file || '')}`, qty: e.qty != null ? fmtNum(e.qty) : '' };
        case 'admin_sheet': return { what: 'Admin order sheet', det: `${wh}Qty ${fmtNum(e.qty)}${e.tag ? ` · ${esc(e.tag)}` : ''}${e.sugg ? ` · suggested ${esc(e.sugg)}` : ''}${e.note ? ` · "${esc(e.note)}"` : ''} · by ${esc(e.by || '')}${e.done ? ' · ordered' : e.removed ? ' · removed' : ''}`, qty: '' };
        case 'cust_bounce': return { what: 'Customer bounce', det: `${wh}Store did not have it${e.qty != null ? ` · ${fmtNum(e.qty)} asked` : ''}${e.reason ? ` · <b>${esc(BOUNCE_REASON[e.reason] || e.reason)}${e.reason === 'others' && e.other ? `: ${esc(e.other)}` : ''}</b>` : ' · <span class="warn-text">reason not filled</span>'}${e.type ? ` · ${esc(BOUNCE_TYPE[e.type] || e.type)}` : ''}${e.by ? ` · by ${esc(e.by)}` : ''}`, qty: '', cls: 'down' };
        case 'short': return { what: 'Short in market', det: `${wh}${esc(e.kind || '')}${e.note ? ` · ${esc(e.note)}` : ''} · by ${esc(e.by || '')}`, qty: '' };
        case 'blocked': return { what: 'Blocked', det: `${wh}${esc(e.reason || '')} · by ${esc(e.by || '')}`, qty: '' };
        case 'discontinued': return { what: 'Discontinued', det: wh, qty: '' };
        default: return { what: e.kind, det: wh, qty: '' };
      }
    }

    function draw() {
      const { item, summary: s, events } = H.data;
      const counts = Object.fromEntries(KINDS.map(([k]) => [k, events.filter((e) => e.kind === k).length]));
      const shown = events.filter((e) => !H.kinds.size || H.kinds.has(e.kind));
      const lp = s.last_purchase, lb = s.last_bounce;
      $('#mout', el).innerHTML = `
        <div class="card">
          <h2 style="margin:0 0 4px">${esc(item.name)} <span class="muted" style="font-weight:400">${esc(item.pack || '')}</span></h2>
          <p class="small muted" style="margin:0 0 10px">${[item.mfr, item.category, item.chronic ? 'Chronic' : null, item.loose_per_strip ? `${fmtNum(item.loose_per_strip)} per strip` : 'no loose-to-strip conversion', item.status !== 'active' ? 'discontinued' : null].filter(Boolean).map(esc).join(' · ')}</p>
          ${s.warehouses.length ? `<div class="scroll"><table class="tbl compact"><tr><th>Warehouse</th><th class="num">Stock now</th><th class="num">Min</th><th class="num">Max</th><th class="num">Sold 7 d</th><th class="num">Sold 30 d</th><th>Last sold</th><th class="num">On order</th><th></th></tr>
            ${s.warehouses.map((w) => `<tr><td><b>${esc(w.warehouse)}</b></td>
              <td class="num">${w.stock != null ? fmtNum(w.stock) : w.stock_loose != null ? `${fmtNum(w.stock_loose)} loose` : '<span class="muted">—</span>'}${w.counted_at ? `<div class="small muted">${fmtDateTime(w.counted_at)}</div>` : ''}</td>
              <td class="num">${w.min ?? '—'}</td><td class="num">${w.max ?? '—'}</td><td class="num">${w.sold7 != null ? fmtNum(w.sold7) : '—'}</td><td class="num">${w.sold30 != null ? fmtNum(w.sold30) : '—'}</td>
              <td>${w.last_sold ? fmtDate(w.last_sold) : '—'}</td><td class="num">${w.on_order ? fmtNum(w.on_order) : '—'}</td>
              <td class="small">${w.blocked ? `<span class="pill failed">blocked</span> ${esc(w.blocked)}` : ''}${w.discontinued ? '<span class="pill">discontinued</span>' : ''}</td></tr>`).join('')}</table></div>` : ''}
          <div class="kv" style="margin-top:10px">
            <div><span>Last purchase</span><b>${lp ? `${fmtDate(lp.date)} · ${esc(lp.dist)}` : '—'}</b>${lp ? `<span class="small muted">${fmtNum(lp.qty)} strips${lp.rate ? ` · ${money(lp.rate)} per strip` : ''}${H.wh ? '' : ` · ${esc(lp.warehouse)}`}</span>` : ''}</div>
            <div><span>Last bounce</span><b>${lb ? `${fmtDate(lb.at)} · ${esc(lb.dist)}` : '—'}</b>${lb ? `<span class="small muted">PO ${esc(lb.no || '')}${lb.other ? ` · bought from ${esc(lb.other)}` : ''}</span>` : ''}</div>
            <div><span>In distributor lists</span><b>${s.dist_lists.length ? s.dist_lists.map((d) => `${esc(d.dist)}${d.qty != null ? ` (${fmtNum(d.qty)})` : ''}`).join(' · ') : '—'}</b>
              ${s.dist_lists.length ? `<span class="small muted">${s.dist_lists.filter((d) => d.rate).map((d) => `${esc(d.dist)} ${money(d.rate)}`).join(' · ')}</span>` : ''}</div>
          </div>
        </div>
        <div class="card">
          <div class="filters" style="justify-content:space-between">
            <div class="chips">${KINDS.filter(([k]) => counts[k]).map(([k, l]) => `<button class="chip ${H.kinds.has(k) ? 'on' : ''}" data-k="${k}">${l} <span class="count">${fmtNum(counts[k])}</span></button>`).join('')}
              ${H.kinds.size ? '<button class="chip" data-k="">Show all</button>' : ''}</div>
            <button class="btn ghost small" id="mdl">Download Excel</button>
          </div>
          ${shown.length ? `<div class="scroll"><table class="tbl ledger"><tr><th>When</th><th>What</th><th>Details</th><th class="num">Strips</th></tr>
            ${shown.map((e, i) => { const l = line(e); return `<tr data-i="${i}" class="k-${e.kind}"><td class="nowrap">${e.kind === 'sale' ? fmtDate(e.date) : fmtDateTime(e.at)}</td>
              <td><b class="${l.cls === 'up' ? 'up' : l.cls === 'down' && e.kind !== 'sale' ? 'bounce-text' : ''}">${l.what}</b></td><td>${l.det}</td><td class="num">${l.qty}</td></tr>`; }).join('')}</table></div>
            ${events.length >= 3000 ? '<p class="small muted">Showing the latest 3,000 entries. Choose a shorter period to see older ones.</p>' : ''}`
          : `<p class="muted">Nothing in this period${H.wh ? ` for ${esc(warehouseName(H.wh))}` : ''}. Try a longer period or All warehouses.</p>`}
        </div>`;
      $$('.chip', $('#mout', el)).forEach((c) => (c.onclick = () => {
        const k = c.dataset.k;
        if (!k) H.kinds.clear(); else if (H.kinds.has(k)) H.kinds.delete(k); else H.kinds.add(k);
        draw();
      }));
      $$('.bills', $('#mout', el)).forEach((b) => (b.onclick = async () => {
        const tr = b.closest('tr'); const next = tr.nextElementSibling;
        if (next && next.classList.contains('billrow')) { next.remove(); return; }
        const rows = await sb.rpc('medicine_day_bills', { p_item_id: H.id, p_warehouse_id: Number(b.dataset.w), p_date: b.dataset.d }).then(check);
        const r = document.createElement('tr'); r.className = 'billrow';
        r.innerHTML = `<td></td><td colspan="3"><table class="tbl compact">${rows.map((x) => `<tr><td>${esc(x.time ? String(x.time).slice(0, 5) : '')}</td><td>Bill ${esc(x.bill)}</td><td class="num">${fmtNum(x.qty)}</td><td class="num">${money(x.amount)}</td></tr>`).join('')}</table></td>`;
        tr.after(r);
      }));
      $('#mdl', el).onclick = () => downloadExcel(`History ${item.name} ${item.pack || ''}.xlsx`, {
        History: shown.map((e) => { const l = line(e); return { When: e.kind === 'sale' ? e.date : fmtDateTime(e.at), Warehouse: e.wh, What: l.what,
          Details: l.det.replace(/<[^>]+>/g, '').replace(/see bills/, '').replace(/\s+/g, ' ').trim(), Strips: l.qty.replace('−', '-') }; }),
      });
    }

    if (H.id) load(); else mq.focus();
  },
};
