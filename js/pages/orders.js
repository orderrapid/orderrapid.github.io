import { historyLink } from './history.js';
import { drawSheetSummary } from './sheetsum.js';
import { drawBounce } from './bounce.js';
import { drawLessQty } from './lessqty.js';
import { sb, check, state, rememberWarehouse, warehouseName, isRole } from '../db.js';
import { esc, $, $$, fmtDate, fmtDateTime, fmtNum, toast, confirmBox, promptBox, warehouseOptions, downloadExcel, todayISO, readExcel } from '../ui.js';
import { orderQty, daysOnShelf, GROUP_ORDER } from '../analysis.js';
import { levelsStatus, recalculate, loadSettings } from '../levels.js';
import { orderSheetFlags, bnsLabel } from '../bns.js';
import { fmtH } from '../tat.js';
import { rankOptions, offText, detailText, pausedNow, pauseLabel } from '../distopts.js';

const SHOW = 500;   // rows drawn per tab; the download has everything
export const METHODS = [['call', 'Call'], ['pharmarack', 'Pharmarack'], ['excel', 'Excel sheet shared'], ['software', 'Distributor software'], ['other', 'Other']];
const methodLabel = (o) => o.method === 'other' && o.method_note ? `Other: ${o.method_note}` : (METHODS.find(([v]) => v === o.method) || [, o.method])[1];

const TABS = [
  ['order', 'Order Sheet'],
  ['checked', 'No order needed'],
  ['decide', 'New – Decide'],
  ['over', 'Too Much Stock'],
  ['notorder', 'Not Ordering'],
  ['slow', 'Slow Medicines'],
  ['short', 'Short in market'],
  ['late', 'Not arrived (24 h)'],
  ['history', 'Orders placed'],
  ['sheetsum', 'Sheet summary'],
  ['bounce', 'Medicine bounce'],
  ['lessqty', 'Less than needed'],
];

export default {
  title: 'Orders',
  roles: ['admin', 'purchase', 'manager'],
  async render(el) {
    const canPlace = isRole('admin', 'purchase');
    el.classList.add('wide-page');
    el.innerHTML = `
      <h1>Orders</h1>
      <div class="card">
        <div class="form-row">
          <label class="field"><span>Warehouse</span>
            <select id="wh">${warehouseOptions(state.warehouses, state.warehouseId)}</select></label>
          <div class="field status-box" id="fresh"></div>
          <button class="btn ghost small" id="recalc" title="Work out Min / Max again from the latest sales">Recalculate</button>
        </div>
        <div id="alerts"></div>
      </div>
      <div class="card">
        <div class="tabs-inline" id="tabs">${TABS.map(([k, l]) => `<button class="tab" data-t="${k}">${l} <span class="count" data-c="${k}"></span></button>`).join('')}</div>
        <div id="view"><div class="loading">Loading…</div></div>
      </div>`;

    const whSel = $('#wh', el);
    const hl = (id, name) => (id ? historyLink(id, name, whSel.value).replace('<a ', '<a target="_blank" ') : esc(name));
    let rows = [], cfg = {}, tab = 'order', stockAt = null, extra = new Map();
    try { const t = sessionStorage.getItem('ordersTab'); if (t) { tab = t; sessionStorage.removeItem('ordersTab'); } } catch { /* storage blocked */ }
    // extra: medicines added by hand to the order (item_id -> qty)
    const qtyEdits = new Map(), unticked = new Set(), userTicked = new Set();
    let flags = { mode: 'warn', days: 30, flags: new Map(), blocks: new Map() };
    let shortList = [], adminLines = [], dupOf = {}, notArrived = null;
    // Order Sheet tags: Urgent / Regular / Rare / Check Duplicate, and where the line came from
    let tagFilter = '', srcFilter = '', distFilter = '', sheetFilter = '';   // sheetFilter: '' all, 'app' app suggestions only, or an Admin sheet upload id   // distFilter: '' all, 'none' no distributor yet, or a distributor id
    const TAG_LABEL = { urgent: 'Urgent', regular: 'Regular', rare: 'Rare', dup: 'Check Duplicate' };
    const TAG_ORDER = { urgent: 0, regular: 1, rare: 2, dup: 3 };
    const grpFilter = new Set();   // Order Sheet group filter (empty = all)
    const attr = { category: '', ailment: '', manufacturer: '', brand: '' };   // Order Sheet detail filters
    const ATTR_LABEL = { category: 'Category', ailment: 'Ailment', manufacturer: 'Manufacturer', brand: 'Brand' };
    const attrOk = (r) => Object.entries(attr).every(([k, v]) => !v || (r[k] || '(not set)') === v);
    let more = false, dists = [], distTat = {};
    // 'YYYY-MM-DDTHH:MM' in local time, for <input type=datetime-local>
    const localInput = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
    const distChoice = new Map();   // item_id -> distributor chosen on this screen
    const methodChoice = new Map(); // distributor_id -> { m: how the order is placed, note }
    const delivChoice = new Map();  // distributor_id -> { eta: same|next, delivery, pilot, morning }
    let callingDist = '', callingVia = '';  // Order Sheet: the distributor being called now (typed qty goes to him)
    // where to buy: options from the distributor lists, the team's shared choices for today, who is calling whom
    let optsOf = {}, picks = new Map(), callingNow = [], listStat = [], pollT = null, canDup = false;
    const dupOk = new Set();   // "Order anyway" on a duplicate warning (this visit)
    try { more = localStorage.getItem('orderMoreCols') === '1'; } catch { /* ignore */ }

    whSel.onchange = () => { rememberWarehouse(whSel.value); callingDist = ''; distFilter = ''; extra.clear(); qtyEdits.clear(); unticked.clear(); userTicked.clear(); distChoice.clear(); load(); };
    $('#recalc', el).onclick = () => load(true);
    $$('#tabs .tab', el).forEach((b) => (b.onclick = () => { tab = b.dataset.t; draw(); }));

    let loadSeq = 0, sheetSince = null;   // a newer load (e.g. another warehouse chosen) wins over a slower older one
    async function load(force = false) {
      const seq = ++loadSeq;
      const view = $('#view', el);
      view.innerHTML = '<div class="loading">Loading…</div>';
      $('#alerts', el).innerHTML = '';
      const wh = whSel.value;
      cfg = await loadSettings();
      let st = await levelsStatus(wh);
      if (st.salesUpTo && (st.stale || force)) {
        try {
          await recalculate(wh, (m) => { view.innerHTML = `<div class="loading">${esc(m)} (${esc(warehouseName(wh))})</div>`; });
          st = await levelsStatus(wh);
        } catch (e) {
          $('#alerts', el).innerHTML = `<div class="note error">Could not recalculate: ${esc(e.message)}</div>`;
        }
      }
      // when this sheet was read (database clock): Place order checks nobody ordered the same medicines since
      const since = await sb.rpc('server_now').then(check).catch(() => null);
      const [sheet, up, fl, sl, al, dc, na, oo] = await Promise.all([
        sb.rpc('order_sheet', { p_warehouse_id: Number(wh) }).then(check),
        sb.from('stock_uploads').select('created_at, file_name').eq('warehouse_id', Number(wh))
          .order('created_at', { ascending: false }).limit(1).then(check),
        orderSheetFlags(wh, cfg),
        sb.rpc('short_list', { p_warehouse_id: Number(wh), p_days: 14 }).then(check).catch(() => []),
        sb.rpc('admin_order_open', { p_warehouse_id: Number(wh) }).then(check).catch(() => []),
        sb.rpc('dup_candidates', { p_warehouse_id: Number(wh) }).then(check).catch(() => ({})),
        sb.rpc('not_arrived', { p_warehouse_id: Number(wh) }).then(check).catch(() => null),   // also settles arrivals from purchases
        sb.rpc('on_order', { p_warehouse_id: Number(wh) }).then(check).catch(() => []),        // for Admin lines not in the stock file
      ]);
      if (seq !== loadSeq) return;
      sheetSince = since;
      notArrived = na;
      adminLines = al; dupOf = dc;
      flags = fl;
      shortList = sl;
      const shortOf = new Map(sl.filter((x) => x.status !== 'ordered').map((x) => [x.item_id, x]));
      // levels saved before Sold 7d / 60d existed: work them out once more
      const withLevels = sheet.filter((r) => r.grp !== 'Not sold');
      if (!force && withLevels.length && withLevels.every((r) => r.qty_7 == null)) return load(true);
      stockAt = up[0]?.created_at || null;
      const stockFile = up[0]?.file_name || '';
      // confirmed duplicates ("same medicine"): their stock counts for this one too (converted by pack: 57 × 15 tab = 85 × 10 tab)
      const packN = (p) => { const m = String(p || '').match(/(\d+(?:\.\d+)?)/); return m ? Number(m[1]) : null; };
      const dupStockFor = (id, pack) => (dupOf[id] || []).filter((d) => d.status === 'same' && Number(d.qty) > 0)
        .reduce((s, d) => { const a = packN(d.pack), b = packN(pack); return s + (a && b ? Number(d.qty) * a / b : Number(d.qty)); }, 0);
      rows = sheet.map((r) => {
        const counted = r.closing === null ? (r.stock_flag === 'No conversion' ? null : 0) : Number(r.closing);
        // supplied quantities received after the stock upload count as stock
        const recv = Number(r.recv_after_stock || 0);
        const closing = counted === null ? null : counted + recv;
        const open = Number(r.open_qty || 0);
        const bounced = Number(r.bounce_qty || 0) > 0;
        const level = { can_order: r.can_order, min_stock: r.min_stock, max_stock: r.max_stock, grp: r.grp };
        const dupAdd = closing === null ? 0 : Math.floor(dupStockFor(r.item_id, r.pack_size));
        return {
          ...r, counted, recv, closing, open, bounced, dupAdd,
          // discontinued for this warehouse (Duplicate Items list): never suggested
          suggested: closing === null || r.disc ? 0 : orderQty(level, closing + dupAdd, open, cfg),
          shelfDays: closing === null ? null : daysOnShelf(closing, Number(r.per_day || 0)),
          orderedToday: Number(r.today_qty || 0) > 0 && !bounced,
          bns: flags.flags.get(r.item_id) || null,      // bought often, hardly selling
          short: shortOf.get(r.item_id) || null,         // marked short in market / found again
          blocked: flags.blocks.get(r.item_id) || null,  // blocked by Admin: can't be ordered
        };
      });
      // Admin's order sheet: its qty replaces the app's; medicines not in the stock file are added
      const byId = new Map(rows.map((r) => [r.item_id, r]));
      const ooOf = new Map((oo || []).map((x) => [x.item_id, x]));
      for (const a of adminLines) {
        let r = byId.get(a.item_id);
        const sh = a.sheet || {}, n = (v) => (v === null || v === undefined ? null : Number(v));
        if (!r) {
          // not in the stock file: the app's own figures if it has them, else the figures from Admin's sheet
          const strips = a.strips != null ? Number(a.strips) : n(sh.closing);
          r = { item_id: a.item_id, name: a.name, pack_size: a.pack_size, grp: a.grp || 'Not sold', category: a.category, ailment: a.ailment,
            brand: a.brand, manufacturer: a.manufacturer, chronic: a.chronic,
            min_stock: a.min_stock ?? n(sh.min) ?? 0, max_stock: a.max_stock ?? n(sh.max) ?? 0,
            per_day: a.per_day ?? (n(sh.s30) != null ? n(sh.s30) / 30 : null),
            qty_7: a.qty_7 ?? n(sh.s7), qty_30: a.qty_30 ?? n(sh.s30), qty_60: a.qty_60, qty_90: a.qty_90, last_sold: a.last_sold,
            counted: strips, recv: 0, closing: strips, open: Number(ooOf.get(a.item_id)?.open_qty || 0), adminOnly: true, suggested: 0,
            today_qty: ooOf.get(a.item_id)?.today_qty, orderedToday: Number(ooOf.get(a.item_id)?.today_qty || 0) > 0,
            last_order_at: ooOf.get(a.item_id)?.last_at, last_order_by: ooOf.get(a.item_id)?.last_by, last_order_distributor: ooOf.get(a.item_id)?.last_distributor,
            last_order_no: ooOf.get(a.item_id)?.last_order_no, last_received: ooOf.get(a.item_id)?.last_received,
            stockFromSheet: a.strips == null && sh.closing != null,
            bns: flags.flags.get(a.item_id) || null, short: shortOf.get(a.item_id) || null, blocked: flags.blocks.get(a.item_id) || null };
          rows.push(r); byId.set(a.item_id, r);
        }
        r.admin = a; r.appSuggested = r.suggested; r.suggested = Number(a.qty);
        // uploaded after today's order (e.g. more for a scheme): don't treat it as already ordered
        if (r.orderedToday && r.last_order_at && Date.parse(a.at) > Date.parse(r.last_order_at)) { r.orderedToday = false; unticked.delete(r.item_id); }
      }
      // duplicates worth a note: confirmed ones, old "same name & pack" ones, and possible ones where the other entry has stock
      rows.forEach((r) => {
        const rel = (dupOf[r.item_id] || []).filter((d) => d.status === 'same' || d.kind === 'code' || Number(d.qty) > 0);
        r.dupWith = rel.length ? rel : null; r.tag = tagOf(r);
      });
      // blocked: always unticked. Buying-not-selling: unticked only if Admin chose "Warn and untick".
      // Check Duplicate: unticked until someone checks it.
      rows.forEach((r) => {
        if (r.blocked) { unticked.add(r.item_id); userTicked.delete(r.item_id); }
        else if (r.bns && flags.mode === 'untick' && !userTicked.has(r.item_id)) unticked.add(r.item_id);
        else if (r.short?.status === 'short' && !userTicked.has(r.item_id)) unticked.add(r.item_id);
        // Check Duplicate: unticked until checked — unless it is an Admin line the app flagged on its own
        else if (r.tag === 'dup' && (!r.admin || r.admin.tag === 'dup') && !userTicked.has(r.item_id)) unticked.add(r.item_id);
      });
      // already ordered today: unticked unless someone ticked it on purpose
      rows.forEach((r) => { if (r.orderedToday && !userTicked.has(r.item_id)) unticked.add(r.item_id); });

      await loadWhere(wh);
      if (seq !== loadSeq) return;
      // freshness box
      $('#fresh', el).innerHTML = st.run
        ? `<span class="label">Min / Max from sales up to</span><span class="value">${fmtDate(st.run.sales_up_to)}</span>
           <span class="hint">Sales Min / Max calculated ${fmtDateTime(st.run.computed_at)}</span>`
        : `<span class="label">No sales uploaded yet for ${esc(warehouseName(wh))}</span>`;
      const alerts = [];
      if (!stockAt) alerts.push(`No stock uploaded for ${esc(warehouseName(wh))} yet. <a href="#/stock">Upload stock</a> — the full stock, or just the medicines that sold — and this screen tells you which of them to order.`);
      else {
        const old = new Date(stockAt).toDateString() !== new Date().toDateString();
        alerts.push(`<span class="info">Checking <b>${fmtNum(rows.length)}</b> medicines from the stock upload of <b>${fmtDateTime(stockAt)}</b>${stockFile ? ` (${esc(stockFile)})` : ''}:
          <b>${fmtNum(rows.filter((r) => r.suggested > 0).length)}</b> to order, <b>${fmtNum(rows.filter((r) => !(r.suggested > 0)).length)}</b> no order needed.
          Medicines not in that file are not checked.</span>${old ? '<br><b>This upload is not from today.</b> Upload a fresh stock file to check the latest.' : ''}`);
      }
      const noConv = rows.filter((r) => r.closing === null && r.can_order).length;
      if (noConv) alerts.push(`<b>${noConv}</b> medicine(s) have stock but no loose-to-strip conversion, so they are left out of the order. ${isRole('admin', 'manager') ? '<a href="#/items">Fix in Item master</a>' : 'Ask the Admin or Manager to fix them in Item master.'}`);
      $('#alerts', el).innerHTML = alerts.map((a) => `<div class="note ${a.startsWith('<span class="info">') && !a.includes('not from today') ? '' : 'warn'}">${a}</div>`).join('');
      draw();
    }

    // options per medicine (distributor lists) + today's shared choices + who is calling
    async function loadWhere(wh) {
      const ids = rows.filter((r) => r.suggested > 0 || extra.has(r.item_id)).map((r) => r.item_id);
      const [op, pk, ls] = await Promise.all([
        ids.length ? sb.rpc('order_dist_options', { p_item_ids: ids }).then(check).catch(() => ({})) : {},
        sb.rpc('order_picks_get', { p_warehouse_id: Number(wh) }).then(check).catch(() => null),
        sb.rpc('dist_list_status').then(check).catch(() => []),
        sb.rpc('dup_checkers').then(check).catch(() => null),
      ]).then((a) => { canDup = !!a[3]?.me; return a; });
      optsOf = op || {}; listStat = ls || [];
      setPicks(pk);
    }
    function setPicks(pk) {
      if (!pk) return false;
      const before = JSON.stringify([...picks.entries()]) + JSON.stringify(callingNow);
      picks = new Map((pk.picks || []).map((x) => [Number(x.item_id), { d: x.d, nohave: (x.nohave || []).map(Number), by: x.by }]));
      callingNow = pk.calling || [];
      return before !== JSON.stringify([...picks.entries()]) + JSON.stringify(callingNow);
    }

    // ------------------------------------------------------------------
    const pick = {
      order: () => rows.filter((r) => r.suggested > 0 || extra.has(r.item_id))
        .sort((a, b) => (TAG_ORDER[a.tag] ?? 9) - (TAG_ORDER[b.tag] ?? 9) || (GROUP_ORDER[a.grp] ?? 9) - (GROUP_ORDER[b.grp] ?? 9) || (b.qty_30 || 0) - (a.qty_30 || 0)),
      decide: () => rows.filter((r) => !r.disc && r.grp === 'New' && !r.can_order && /decide by hand/.test(r.why || ''))
        .sort((a, b) => (a.days_since ?? 999) - (b.days_since ?? 999)),
      over: () => rows.filter((r) => r.closing > 0 && r.shelfDays > (cfg.expiry_warning_days || 60))
        .sort((a, b) => b.shelfDays - a.shelfDays),
      notorder: () => rows.filter((r) => r.disc || (!r.can_order && !/decide by hand/.test(r.why || '')))
        .sort((a, b) => (a.days_since ?? 9999) - (b.days_since ?? 9999)),
      slow: () => rows.filter((r) => (r.grp || '').startsWith('Slow')).sort((a, b) => (b.qty_90 || 0) - (a.qty_90 || 0)),
      short: () => shortList.filter((x) => x.status !== 'ordered'),
      late: () => notArrived?.lines || [],
      checked: () => rows.filter((r) => !(r.suggested > 0) && !extra.has(r.item_id))
        .sort((a, b) => reasonOrder(a) - reasonOrder(b) || a.name.localeCompare(b.name)),
    };

    // ordered on an earlier day and not received yet (only for Admin sheet lines — app suggestions already subtract it)
    const onOrderOld = (r) => !!r.admin && !r.orderedToday && Number(r.open || 0) > 0 && r.last_order_at && Date.parse(r.last_order_at) < Date.parse(`${todayISO()}T00:00:00+05:30`);
    const dayWord = (t) => { const d = Math.round((Date.parse(`${todayISO()}T00:00:00+05:30`) - Date.parse(`${new Date(Date.parse(t) + 330 * 60000).toISOString().slice(0, 10)}T00:00:00+05:30`)) / 864e5);
      return d === 1 ? 'yesterday' : `${d} days ago (${fmtDate(t)})`; };
    const grpCell = (r) => `${esc(r.grp)}${r.growing ? '<div><span class="pill done">Growing</span></div>' : ''}${r.chronic
      ? `<div><span class="pill chronic" title="Marked Chronic in the item master">${r.grp === 'New' && Number(r.total_bills || 0) < 2 ? 'Chronic – stocked after 1st sale' : 'Chronic'}</span></div>` : ''}`;
    const todayNote = (r) => r.bounced
      ? `<div class="bounce-note">Bounced by ${esc(r.bounce_dist || 'distributor')}${r.bounce_at ? ` (${fmtDateTime(r.bounce_at)})` : ''} – ${fmtNum(r.bounce_qty, 2)} strips not supplied. Order from another distributor.</div>`
      : onOrderOld(r)
      ? `<div class="onorder-note">🟠 <b>Ordered ${dayWord(r.last_order_at)} ${fmtDateTime(r.last_order_at).split(', ')[1] || ''} — ${fmtNum(r.open, 2)} strips</b>${r.last_order_by ? ` · ${esc(r.last_order_by)}` : ''}${r.last_order_distributor ? ` · ${esc(r.last_order_distributor)}` : ''}${r.last_order_no ? ` · ${esc(r.last_order_no)}` : ''} · <b>not received yet</b></div>`
      : r.orderedToday
      ? `<div class="today-note">Ordered today ${fmtDateTime(r.last_order_at).split(', ')[1] || ''} – ${fmtNum(r.today_qty, 2)} strips${r.last_order_by ? ` (${esc(r.last_order_by)})` : ''}${r.last_order_distributor ? `, ${esc(r.last_order_distributor)}` : ''}${r.last_order_no ? ` · ${esc(r.last_order_no)}` : ''} · ${r.last_received ? 'received' : 'on order'}</div>` : '';
    const dupNote = (r) => {
      const same = r.dupWith.filter((d) => d.status === 'same'), maybe = r.dupWith.filter((d) => d.status !== 'same');
      const canDecide = canDup;   // Admin + the people Admin chose (Item master → Duplicates)
      const st = (d) => (d.qty === null || d.qty === undefined ? '' : Number(d.qty) > 0 ? ` — <b>${fmtNum(d.qty)} in stock</b>` : ' — 0 in stock');
      let h = '';
      if (same.length) h += `<div class="dup-note sure">⚠️ <b>Same medicine as</b> ${same.map((d) => `${esc(d.name)} <span class="muted">${esc(d.pack || '')}</span>${st(d)}`).join(', ')}
        ${r.admin && canPlace ? ' <button class="linkbtn arm">Remove from order</button> <button class="linkbtn dupok">Order anyway</button>' : r.dupAdd ? ' · <span class="small">its stock is counted in the suggestion</span>' : ''}</div>`;
      for (const d of maybe.slice(0, 2)) h += `<div class="dup-note">Please check duplicate name: <b>${esc(d.name)}</b> <span class="muted">${esc(d.pack || '')}</span>${st(d)}
        ${canDecide ? ` <button class="linkbtn dupyes" data-o="${d.id}">✔ Same medicine</button> <button class="linkbtn dupno" data-o="${d.id}">✗ Different</button>` : ''}</div>`;
      return h;
    };
    const flagNote = (r) => (r.blocked
      ? `<div class="bounce-note">Blocked by Admin${r.blocked.reason ? `: ${esc(r.blocked.reason)}` : ''} — can't be ordered here</div>` : '')
      + (r.bns ? `<div><span class="pill failed" title="See Purchases → Buying, not selling">${esc(bnsLabel(r.bns, flags.days))}</span></div>` : '')
      + (r.admin ? `<div class="admin-note">${r.admin.sheet_no ? `<span class="chip small sheetno${Date.parse(r.admin.at) < Date.now() - 864e5 ? ' old' : ''}" title="Admin sheet number">${esc(r.admin.sheet_no)}</span> ` : ''}${r.admin.is_pending ? `<span class="chip small pend">Pending ${fmtNum(r.admin.qty)}</span>` : r.adminOnly || !r.appSuggested ? '<b>Added by Admin</b>' : `<b>Admin: ${fmtNum(r.admin.qty)}</b> (app: ${fmtNum(r.appSuggested)})`}${r.admin.sheet?.s15 != null ? ` · 15 days sale ${fmtNum(r.admin.sheet.s15)}` : ''}${r.admin.note ? ` — ${esc(r.admin.note)}` : ''}${isRole('admin') ? ' <button type="button" class="linkbtn inline arm">remove</button>' : ''}</div>` : '')
      + (r.dupWith && !dupOk.has(r.item_id) ? dupNote(r) : '')
      + (r.short?.status === 'found'
        ? `<div class="found-note"><b>Available — order now.</b> Found by ${esc(r.short.found_by || '')}</div>`
        : r.short ? `<div class="short-note">Marked short ${fmtDateTime(r.short.last_mark)} by ${esc(r.short.by || '')} (Pharmarack ✓ Retailer Shakti ✓)${r.short.days > 1 ? ` · <b>${r.short.days} days</b>` : ''}${r.short.note ? ` — ${esc(r.short.note)}` : ''}</div>` : '');
    const stockCell = (r) => r.adminOnly && r.closing === null ? '<span class="muted">not in stock file</span>'
      : r.stockFromSheet ? `${fmtNum(r.closing, 2)} <div class="small muted">from Admin sheet</div>` : r.closing === null ? '<span class="pill warn">No conversion</span>'
      : r.recv > 0 ? `${fmtNum(r.closing, 2)}<div class="small muted" title="counted + received after the stock upload">${fmtNum(r.counted, 2)} + ${fmtNum(r.recv, 2)} recd</div>` : fmtNum(r.closing, 2);
    const GROUP_KEYS = ['Fast', 'Average', 'New', 'Slow (Regular)', 'Slow (Irregular)', 'Rare'];
    const grpKey = (g) => (GROUP_KEYS.includes(g) ? g : 'Other');

    function draw() {
      $$('#tabs .tab', el).forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
      for (const k of Object.keys(pick)) { const n = pick[k]().length; const c = $(`[data-c="${k}"]`, el); if (c) c.textContent = n ? `(${fmtNum(n)})` : ''; }
      const view = $('#view', el);
      if (tab === 'history') return drawHistory(view);
      if (tab === 'sheetsum') return drawSheetSummary(view);
      if (tab === 'bounce') return drawBounce(view);
      if (tab === 'lessqty') return drawLessQty(view);
      if (tab === 'short') return drawShort(view);
      if (tab === 'late') return drawLate(view);
      if (tab === 'order') return drawOrder(view);
      const list = pick[tab]();
      const cols = {
        checked: [['Medicine', (r) => hl(r.item_id, r.name) + todayNote(r) + flagNote(r)], ['Pack', (r) => esc(r.pack_size)], ['Reason', (r) => esc(reason(r))],
          ['Group', grpCell], ['Stock', stockCell], ['On order', (r) => r.open ? fmtNum(r.open, 2) : ''],
          ['Min', (r) => r.can_order ? fmtNum(r.min_stock) : ''], ['Max', (r) => r.can_order ? fmtNum(r.max_stock) : ''],
          ['Sold 30d', (r) => fmtNum(r.qty_30, 2)], ['Last sold', (r) => fmtDate(r.last_sold)]],
        decide: [['Medicine', (r) => hl(r.item_id, r.name) + flagNote(r)], ['Pack', (r) => esc(r.pack_size)], ['Days selling', (r) => fmtNum(r.days_selling)],
          ['Bills (360d)', (r) => fmtNum(r.total_bills)], ['Customers 30d', (r) => fmtNum(r.cust_30)], ['Normal sale', (r) => fmtNum(r.normal_sale, 1)],
          ['Sold 30d', (r) => fmtNum(r.qty_30, 2)], ['Stock', stockCell], ['Last sold', (r) => fmtDate(r.last_sold)], ['Days since', (r) => fmtNum(r.days_since)]],
        over: [['Medicine', (r) => hl(r.item_id, r.name)], ['Pack', (r) => esc(r.pack_size)], ['Group', grpCell], ['Stock', stockCell],
          ['Strips/day', (r) => fmtNum(r.per_day, 3)], ['Days on shelf', (r) => r.shelfDays === 999 ? 'Not selling' : fmtNum(r.shelfDays)],
          ['Max', (r) => fmtNum(r.max_stock)], ['Sold 90d', (r) => fmtNum(r.qty_90, 2)], ['Last sold', (r) => fmtDate(r.last_sold)]],
        notorder: [['Medicine', (r) => hl(r.item_id, r.name)], ['Pack', (r) => esc(r.pack_size)], ['Why', (r) => r.disc ? '<span class="pill failed">Discontinued</span> Duplicate Items list' : esc(r.why || 'Not sold in the last year')],
          ['Stock', stockCell], ['Last sold', (r) => fmtDate(r.last_sold)], ['Days since', (r) => fmtNum(r.days_since)]],
        slow: [['Medicine', (r) => hl(r.item_id, r.name)], ['Pack', (r) => esc(r.pack_size)], ['Group', grpCell], ['Weeks sold (of 13)', (r) => fmtNum(r.weeks_sold)],
          ['Normal sale', (r) => fmtNum(r.normal_sale, 1)], ['Min', (r) => fmtNum(r.min_stock)], ['Max', (r) => fmtNum(r.max_stock)],
          ['Stock', stockCell], ['Sold 90d', (r) => fmtNum(r.qty_90, 2)], ['Why', (r) => esc(r.why)]],
      }[tab];
      const addBtn = tab === 'decide' && canPlace;
      view.innerHTML = `
        <div class="row"><input type="search" id="q" placeholder="Search medicine…">
          <button class="btn ghost small" id="dl">Download Excel</button></div>
        ${tab === 'decide' ? '<p class="muted small">New medicines with only one sale so far. The numbers can\'t tell a chronic patient from a one-off; you can. Add the ones you want to stock to today\'s order.</p>' : ''}
        ${tab === 'checked' ? '<p class="muted small">Every medicine from the stock upload that does not need ordering now, and why.</p>' : ''}
        ${tab === 'over' ? `<p class="muted small">Stock on the shelf that will last more than ${cfg.expiry_warning_days || 60} days at the current selling rate.</p>` : ''}
        <div class="scroll"><table class="tbl" id="t">
          <tr>${cols.map(([h]) => `<th>${h}</th>`).join('')}${addBtn ? '<th></th>' : ''}</tr>
        </table></div><p class="muted small" id="more"></p>`;
      const paint = () => {
        const q = $('#q', view).value.trim().toLowerCase();
        const shown = list.filter((r) => !q || r.name.toLowerCase().includes(q));
        $('#t', view).innerHTML = `<tr>${cols.map(([h]) => `<th>${h}</th>`).join('')}${addBtn ? '<th></th>' : ''}</tr>` +
          shown.slice(0, SHOW).map((r) => `<tr data-id="${r.item_id}">${cols.map(([, f]) => `<td>${f(r)}</td>`).join('')}
            ${addBtn ? `<td>${extra.has(r.item_id) ? '<span class="pill done">Added</span>' : '<button class="btn ghost small add">+ Add to order</button>'}</td>` : ''}</tr>`).join('');
        $('#more', view).textContent = shown.length > SHOW ? `Showing ${SHOW} of ${fmtNum(shown.length)}. Search, or download for the full list.` : '';
        $$('button.add', view).forEach((b) => (b.onclick = () => {
          const r = rows.find((x) => x.item_id === Number(b.closest('tr').dataset.id));
          extra.set(r.item_id, Math.max(Math.ceil(Number(r.normal_sale || 1)), 1));
          toast(`${r.name} added to the Order Sheet`); paint();
        }));
      };
      $('#q', view).oninput = paint;
      $('#dl', view).onclick = () => downloadExcel(`${TABS.find((t) => t[0] === tab)[1]} - ${warehouseName(whSel.value)}.xlsx`,
        { Sheet: list.map((r) => Object.fromEntries(cols.map(([h, f]) => [h, plain(f(r))]))) });
      paint();
    }

    // ---------------- Order Sheet ----------------
    // Order Sheet: a medicine is ordered only when a qty is typed for it
    const lessWhy = new Map();   // item_id → need_less | dist_short
    function finalQty(r) { return qtyEdits.has(r.item_id) ? qtyEdits.get(r.item_id) : 0; }
    const qtyNote = (r, q) => {
      const sg = Number(r.suggested) || 0;
      if (!(q > 0) || q === sg) return ['', ''];
      if (!sg) return ['qwarn', 'not suggested — check'];
      if (q >= sg * 2) return ['qwarn', `${fmtNum(q / sg, 1)}× suggested — check`];
      if (q <= sg / 2) return ['qwarn', `much less than suggested (${fmtNum(sg)})`];
      return ['qdiff', q > sg ? `more than suggested (${fmtNum(sg)})` : `less than suggested (${fmtNum(sg)})`];
    };

    async function drawOrder(view) {
      const all0 = pick.order();
      const all1 = all0.filter(attrOk);
      const tagCounts = {}, srcCounts = { app: 0, admin: 0 };
      all1.forEach((r) => { tagCounts[r.tag] = (tagCounts[r.tag] || 0) + 1; srcCounts[r.admin ? 'admin' : 'app']++; });
      // Admin sheets with open lines (newest first) for the Sheet filter
      const sheets = [...new Map(all1.filter((r) => r.admin?.upload_id).map((r) => [r.admin.upload_id, { id: r.admin.upload_id, no: r.admin.sheet_no, at: r.admin.at }])).values()]
        .map((x) => ({ ...x, n: all1.filter((r) => r.admin?.upload_id === x.id).length })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const onOrdN = all1.filter((r) => onOrderOld(r)).length;
      if (sheetFilter && !['app', 'onorder'].includes(sheetFilter) && !sheets.some((x) => String(x.id) === sheetFilter)) sheetFilter = '';
      if (sheetFilter === 'onorder' && !onOrdN) sheetFilter = '';
      const all = all1.filter((r) => (!tagFilter || r.tag === tagFilter) && (!srcFilter || (srcFilter === 'admin') === !!r.admin)
        && (!sheetFilter || (sheetFilter === 'app' ? !r.admin : sheetFilter === 'onorder' ? onOrderOld(r) : String(r.admin?.upload_id) === sheetFilter)));
      const onOrdHere = sheetFilter === 'onorder' ? 0 : all.filter((r) => onOrderOld(r)).length;
      [dists, distTat] = await Promise.all([
        sb.from('distributors').select('id, name, disc_pct, disc_approx, regular_only, priority, paused, paused_till, paused_reason').eq('active', true).order('name').then(check),
        sb.rpc('distributor_tat', { p_warehouse_id: Number(whSel.value) }).then(check).catch(() => ({})),   // usual delivery time
      ]);
      const distById = new Map(dists.map((d) => [d.id, d]));
      // ranked options for a medicine (cached until the qty changes: a scheme needs enough qty)
      const rankCache = new Map();
      const rankFor = (r) => {
        if (!rankCache.has(r.item_id)) rankCache.set(r.item_id, rankOptions(optsOf[r.item_id], distById,
          { qty: finalQty(r) || r.suggested, closing: r.closing, max: r.max_stock, type: r.admin?.sheet?.mt || r.grp }, picks.get(r.item_id)?.nohave || []));
        return rankCache.get(r.item_id);
      };
      // distributor: chosen here > chosen by the team today > Admin's suggestion > best option > the one last used
      // (never the one that just bounced it, never a paused one)
      const okD = (id) => id && !pausedNow(distById.get(Number(id)));
      const distOf = (r) => distChoice.has(r.item_id) ? distChoice.get(r.item_id)
        : picks.get(r.item_id)?.d ? picks.get(r.item_id).d
        : okD(r.admin?.distributor_id) ? r.admin.distributor_id
        : rankFor(r).list[0]?.id ? rankFor(r).list[0].id
        : (r.bounced && r.usual_distributor_id === r.bounce_dist_id) || !okD(r.usual_distributor_id) ? '' : r.usual_distributor_id;
      const inGrp = all.filter((r) => !grpFilter.size || grpFilter.has(grpKey(r.grp)));
      const distCounts = new Map();
      inGrp.forEach((r) => { const d = String(distOf(r) || 'none'); distCounts.set(d, (distCounts.get(d) || 0) + 1); });
      if (distFilter && !distCounts.has(distFilter)) distFilter = '';
      const list = inGrp.filter((r) => !distFilter || String(distOf(r) || 'none') === distFilter);
      const optsFor = (k) => [...new Set(all0.map((r) => r[k] || '(not set)'))].sort((a, b) => a.localeCompare(b));
      const grpCounts = {};
      all.forEach((r) => { const k = grpKey(r.grp); grpCounts[k] = (grpCounts[k] || 0) + 1; });
      const leftOut = rows.filter((r) => r.orderedToday && r.suggested === 0 && !extra.has(r.item_id));
      const distOpts = (sel) => `<option value="">Choose…</option>${dists.map((d) => `<option value="${d.id}" ${String(d.id) === String(sel ?? '') ? 'selected' : ''}>${esc(d.name)}${pausedNow(d) ? ' · paused' : ''}${distTat[d.id] ? ` · avg ${fmtH(distTat[d.id].hours)}` : ''}</option>`).join('')}${canPlace ? '<option value="new">+ Add distributor…</option>' : ''}`;
      const dn = (id) => dists.find((d) => String(d.id) === String(id))?.name || 'Unknown distributor';
      const SHOW_OPTS = 4;
      const whereBox = (r) => {
        const rk = rankFor(r), cur = String(distOf(r) || ''), L = rk.list;
        const shownL = L.slice(0, SHOW_OPTS);
        if (cur && !shownL.some((o) => String(o.id) === cur)) { const c = L.find((o) => String(o.id) === cur); if (c) shownL.push(c); }
        const best = L[0];
        return `<div class="dopts">${shownL.map((o) => `<button type="button" class="dopt ${String(o.id) === cur ? 'on' : ''}" data-d="${o.id}" title="${o.auto ? 'Matched by name — not checked by the team yet' : ''}${o.listDate ? ` · list ${fmtDate(o.listDate)}` : ''}">
            <span class="dn">${esc(o.name)}</span><span class="doff ${o === best && L.length > 1 && o.off !== null ? 'best' : ''}">${esc(offText(o))}${o === best && L.length > 1 && o.off !== null ? ' · best' : ''}</span>
            <span class="ddet">${esc(detailText(o))}</span></button>`).join('')}
          ${L.length > shownL.length ? `<div class="small muted">+${L.length - shownL.length} more — see the dropdown</div>` : ''}
          ${!L.length ? `<div class="small warn-text">Not in any distributor list · <a href="#" class="rsk">Retailer Shakti</a>${r.usual_distributor_id ? ` · last bought from ${esc(dn(r.usual_distributor_id))}` : r.last_order_distributor ? ` · last ordered from ${esc(r.last_order_distributor)}` : ''}</div>` : ''}
          ${callingDist && cur === String(callingDist) && canPlace ? `<button type="button" class="linkbtn nohave" data-d="${cur}">✗ ${esc(dn(cur))} doesn't have</button>` : ''}
          ${rk.noHave.length ? `<div class="small muted">Said no today: ${esc(rk.noHave.join(', '))}</div>` : ''}
          ${rk.paused.length ? `<div class="small muted">${rk.paused.map((d) => `${esc(d.name)} hidden — paused (${esc(pauseLabel(d))})`).join(' · ')}</div>` : ''}
          ${rk.regHidden ? `<div class="small muted">${rk.regHidden} regular-only distributor${rk.regHidden > 1 ? 's' : ''} hidden (${esc(r.admin?.sheet?.mt || r.grp || 'not a regular item')})</div>` : ''}</div>`;
      };
      // save the choice for the whole team (today); much cheaper option skipped → ask why
      const persistPick = (r, d, extraArgs = {}) => sb.rpc('order_pick_set', { p_warehouse_id: Number(whSel.value), p_item_id: r.item_id, p_distributor_id: d ? Number(d) : null, ...extraArgs })
        .then(({ error }) => { if (error) toast(error.message, 'error'); });
      async function choose(r, d, { undo = false } = {}) {
        const prev = String(distOf(r) || ''), rk = rankFor(r), best = rk.list[0], po = rk.list.find((o) => String(o.id) === String(d));
        let reason = null;
        if (!undo && best && po && best !== po && best.off !== null && !best.atLeast && po.off !== null && best.off - po.off > 5) {
          let pickR = '';
          const onR = (e) => { if (e.target.id === 'skR') pickR = e.target.value; if (e.target.id === 'skO') pickR = `Other: ${e.target.value}`; };
          document.addEventListener('change', onR); document.addEventListener('input', onR);
          const ok = await confirmBox({ title: 'Cheaper option skipped — why?', ok: `Choose ${po.name}`,
            html: `<p><b>${esc(r.name)}</b>: ${esc(best.name)} gives <b>${esc(offText(best))}</b>, ${esc(po.name)} gives ${esc(offText(po))}.</p>
              <label class="field"><span>Reason</span><select id="skR"><option value="">Choose…</option>${['No stock', 'Scheme over', 'Not answering', 'Urgent', 'Rate changed'].map((x) => `<option>${x}</option>`).join('')}</select></label>
              <label class="field"><span>Other reason</span><input id="skO" placeholder="optional"></label>` });
          document.removeEventListener('change', onR); document.removeEventListener('input', onR);
          if (!ok) { paint(); return; }
          if (!pickR.trim() || pickR === 'Other: ') { toast('Choose a reason', 'error'); paint(); return; }
          reason = pickR;
        }
        distChoice.set(r.item_id, d ? Number(d) : '');
        picks.set(r.item_id, { ...(picks.get(r.item_id) || { nohave: [] }), d: d ? Number(d) : null });
        persistPick(r, d, reason ? { p_reason: reason, p_best_id: best.id, p_best_off: best.off, p_pick_off: po.off } : {});
        if (distFilter && prev === distFilter && String(d) !== distFilter) {
          toast(`${r.name} moved to ${dn(d)}`, 'ok', { label: 'Undo', fn: () => choose(r, prev, { undo: true }) });
          drawOrder(view);
        } else if (undo) drawOrder(view); else { paint(); summary(); }
      }
      // "Star doesn't have": goes to the next best option
      async function noHave(r, d) {
        const rest = rankFor(r).list.filter((o) => String(o.id) !== String(d));
        const next = rest[0]?.id || '';
        const pk = picks.get(r.item_id) || { nohave: [] };
        picks.set(r.item_id, { ...pk, d: next || null, nohave: [...new Set([...(pk.nohave || []), Number(d)])] });
        distChoice.set(r.item_id, next);
        rankCache.delete(r.item_id);
        persistPick(r, next, { p_nohave: Number(d) });
        toast(next ? `${r.name}: ${dn(d)} doesn't have — moved to ${dn(next)}` : `${r.name}: ${dn(d)} doesn't have — no other list has it`, 'ok');
        drawOrder(view);
      }
      // call lists: one chip per distributor (Calling now)
      const drawCalls = () => {
        const box = $('#calls', view); if (!box) return;
        const others = new Map(callingNow.filter((c) => !c.mine).map((c) => [String(c.d), c]));
        const ent = [...distCounts.entries()].filter(([d]) => d !== 'none')
          .sort((a, b) => (distById.get(Number(a[0]))?.priority ?? 999) - (distById.get(Number(b[0]))?.priority ?? 999) || b[1] - a[1] || dn(a[0]).localeCompare(dn(b[0])));
        box.innerHTML = `<span class="small muted">Call lists:</span>
          <button class="chip ${distFilter ? '' : 'on'}" data-cd="">All <span>${fmtNum(inGrp.length)}</span></button>
          ${ent.map(([d, n]) => `<button class="chip ${distFilter === d ? 'on' : ''}" data-cd="${d}">${esc(dn(d))} <span>${fmtNum(n)}</span>${others.has(d) ? `<em class="calling-by">📞 ${esc(others.get(d).by || '')}</em>` : ''}</button>`).join('')}
          ${distCounts.get('none') ? `<button class="chip ${distFilter === 'none' ? 'on' : ''}" data-cd="none">No distributor yet <span>${fmtNum(distCounts.get('none'))}</span></button>` : ''}`;
        $$('.chip[data-cd]', box).forEach((b) => (b.onclick = () => setCalling(b.dataset.cd)));
      };
      // chip (filter = true): show only his list and call him. "Calling now" dropdown (filter = false): call him, list unchanged.
      async function setCalling(d, { filter = true } = {}) {
        if (filter) distFilter = d || '';
        if (!canPlace || !d || d === 'none') {
          if (!filter || !d) {   // stop calling only from the dropdown; "All" keeps the call going
            if (!filter && callingDist) { callingDist = ''; sb.rpc('work_switch_end', { p_kind: 'ordering', p_end: 'cancelled' }).then(() => {}, () => {}); sb.rpc('order_calling_set', { p_warehouse_id: Number(whSel.value), p_distributor_id: null }).then(() => {}, () => {}); }
          }
          return filter ? drawOrder(view) : (drawCallbar(), $('#callD', view)?.classList.add('empty'));
        }
        if (String(d) === String(callingDist)) return filter ? drawOrder(view) : undefined;
        const { data: other } = await sb.rpc('order_calling_set', { p_warehouse_id: Number(whSel.value), p_distributor_id: Number(d) });
        if (other?.by && !(await confirmBox({ title: `${other.by} is calling ${dn(d)}`, ok: 'Call anyway', cancel: 'Leave it',
          html: `<p><b>${esc(other.by)}</b> opened ${esc(dn(d))}'s list at ${fmtDateTime(other.at).split(', ')[1] || ''}. Calling again may order the same medicines twice.</p>` }))) {
          sb.rpc('order_calling_set', { p_warehouse_id: Number(whSel.value), p_distributor_id: callingDist ? Number(callingDist) : null }).then(() => {}, () => {});
          if (filter) { distFilter = ''; drawOrder(view); } else if ($('#callD', view)) $('#callD', view).value = callingDist;
          return;
        }
        callingDist = d;
        sb.rpc('work_switch', { p_kind: 'ordering', p_label: dn(d) }).then(() => {}, () => {});
        if (callingVia) methodChoice.set(String(d), { ...(methodChoice.get(String(d)) || {}), m: callingVia });
        if (filter) drawOrder(view); else { $('#callD', view)?.classList.remove('empty'); drawCallbar(); }
      }
      // distributor lists of today: fresh / old / none / paused
      const drawLists = () => {
        const box = $('#lists', view); if (!box) return;
        const st = new Map(listStat.map((s) => [s.distributor_id, s]));
        const track = dists.filter((d) => st.has(d.id) || d.priority != null).sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999) || a.name.localeCompare(b.name));
        if (!track.length) { box.innerHTML = ''; return; }
        const today = todayISO();
        const ageOf = (s) => (s?.list_date || s?.uploaded_at ? Math.round((Date.parse(today) - Date.parse(String(s.list_date || s.uploaded_at).slice(0, 10))) / 864e5) : null);
        const fresh = track.filter((d) => !pausedNow(d) && ageOf(st.get(d.id)) !== null && ageOf(st.get(d.id)) <= 1).length;
        box.innerHTML = `<div class="dlists"><b>Distributor lists:</b> ${fresh} of ${track.filter((d) => !pausedNow(d)).length} fresh
          ${track.map((d) => { const s = st.get(d.id), a = ageOf(s), p = pausedNow(d);
            const c = p ? 'grey' : a === null ? 'red' : a <= 1 ? 'green' : a <= 2 ? 'amber' : 'red';
            return `<span class="dl ${c}" title="${p ? `Paused: ${esc(pauseLabel(d))}` : s ? `List of ${fmtDate(s.list_date || s.uploaded_at)}` : 'No list uploaded'}"><i></i>${esc(d.name)}${p ? ' · paused' : a === null ? ' · no list' : a > 1 ? ` · ${a} days old` : ''}</span>`; }).join('')}
          ${isRole('admin', 'purchase', 'manager') ? ' <a href="#/distlists" class="small">Upload a list</a>' : ''}</div>`;
      };
      // calling one distributor: fill the suggested qty for his whole list and place
      const drawCallbar = () => {
        const box = $('#callbar', view); if (!box) return;
        if (!canPlace || !callingDist) { box.innerHTML = ''; return; }
        const mine = inGrp.filter((r) => String(distOf(r)) === String(callingDist));
        box.innerHTML = `<div class="note callbar">📞 Calling <b>${esc(dn(callingDist))}</b> — ${fmtNum(mine.length)} medicine(s) on his list. Type the qty he gives (any line you type goes to him), tap another distributor on a line to move it,
          or ${mine.length ? `<button class="btn primary small" id="ordAll">✔ Ordered from ${esc(dn(callingDist))} — use suggested qty</button>` : ''}
          ${distFilter !== String(callingDist) ? `<button class="btn ghost small" id="onlyHis">Show only his list</button>` : ''}</div>`;
        if ($('#onlyHis', box)) $('#onlyHis', box).onclick = () => { distFilter = String(callingDist); drawOrder(view); };
        if ($('#ordAll', box)) $('#ordAll', box).onclick = () => {
          let n = 0;
          mine.forEach((r) => { if (!r.blocked && !(finalQty(r) > 0) && Number(r.suggested) > 0) { qtyEdits.set(r.item_id, Number(r.suggested)); distChoice.set(r.item_id, Number(callingDist)); n++; } });
          if (!mine.some((r) => finalQty(r) > 0)) return toast('Nothing to order in this list', 'error');
          paint(); summary();
          if (n) toast(`Suggested qty filled for ${n} medicine(s)`);
          $('#place', view)?.click();
        };
      };
      view.innerHTML = `
        <div class="chips tags" id="tagf">
          <button class="chip ${tagFilter ? '' : 'on'}" data-tag="">All <span>${fmtNum(all1.length)}</span></button>
          ${Object.keys(TAG_LABEL).map((k) => `<button class="chip tag-${k} ${tagFilter === k ? 'on' : ''}" data-tag="${k}">${TAG_LABEL[k]} <span>${fmtNum(tagCounts[k] || 0)}</span></button>`).join('')}
          <span class="sep"></span>
          <button class="chip ${srcFilter === 'app' ? 'on' : ''}" data-src="app">From app <span>${fmtNum(srcCounts.app)}</span></button>
          <button class="chip ${srcFilter === 'admin' ? 'on' : ''}" data-src="admin">From Admin <span>${fmtNum(srcCounts.admin)}</span></button>
          ${isRole('admin') ? `<button class="btn ghost small" id="aoUp">Upload order sheet</button>${adminLines.length ? '<button class="btn ghost small" id="aoClr">Remove all Admin lines</button>' : ''}` : ''}
        </div>
        <div class="chips" id="grps">
          <button class="chip ${grpFilter.size ? '' : 'on'}" data-g="">All <span>${fmtNum(all.length)}</span></button>
          ${[...GROUP_KEYS, 'Other'].filter((g) => grpCounts[g]).map((g) => `<button class="chip ${grpFilter.has(g) ? 'on' : ''}" data-g="${esc(g)}">${esc(g)} <span>${fmtNum(grpCounts[g])}</span></button>`).join('')}
        </div>
        <div class="filters" id="attrs">
          ${Object.keys(attr).map((k) => `<select data-k="${k}" class="${attr[k] ? 'set' : ''}"><option value="">All ${ATTR_LABEL[k].toLowerCase()}s</option>
            ${optsFor(k).map((v) => `<option ${attr[k] === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`).join('')}
          ${sheets.length ? `<select id="sheetF" class="${sheetFilter ? 'set' : ''}" title="Order from one Admin sheet">
            <option value="">All sheets</option><option value="app" ${sheetFilter === 'app' ? 'selected' : ''}>App suggestions only</option>
            ${onOrdN ? `<option value="onorder" ${sheetFilter === 'onorder' ? 'selected' : ''}>🟠 Already on order (${fmtNum(onOrdN)})</option>` : ''}
            ${sheets.map((x) => `<option value="${x.id}" ${sheetFilter === String(x.id) ? 'selected' : ''}>${esc(x.no || 'Sheet')} · ${fmtDateTime(x.at)} · ${fmtNum(x.n)} left</option>`).join('')}</select>` : ''}
          ${Object.values(attr).some(Boolean) || distFilter ? '<button class="btn ghost small" id="clrA">Clear filters</button>' : ''}
        </div>
        <div id="lists"></div>
        <div class="chips calls" id="calls"></div>
        <div id="callbar"></div>
        <div class="row">
          <input type="search" id="q" placeholder="Search in this list…">
          <div class="add-box"><input type="search" id="addq" placeholder="+ Add another medicine…" autocomplete="off"><div id="addres" class="add-res"></div></div>
          <label class="switch"><input type="checkbox" id="moreCols" ${more ? 'checked' : ''}> Show more columns</label>
          ${canPlace ? `<span class="setall calling"><b>Calling now:</b> <select id="callD" class="${callingDist ? '' : 'empty'}">${distOpts(callingDist).replace('<option value="">Choose…</option>', '<option value="">Choose the distributor…</option>')}</select>
            <select id="callVia"><option value="">via…</option>${[['call', 'Call'], ['pharmarack', 'Pharmarack'], ['excel', 'Excel sheet shared'], ['software', 'Distributor software'], ['other', 'Other']].map(([v, l]) => `<option value="${v}" ${callingVia === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <span class="muted small">then type the qty he gives</span></span>` : ''}
        </div>
        ${onOrdHere ? `<div class="note warn onorder-bar">🟠 <b>${fmtNum(onOrdHere)}</b> Admin line(s) here were <b>ordered on an earlier day and not received yet</b> — check the orange note before ordering again. <a href="#" id="onoShow">Show them</a></div>` : ''}
        ${leftOut.length ? `<details class="note"><summary><b>${leftOut.length}</b> medicine(s) were ordered earlier today and are already covered — not suggested again</summary>
          <table class="tbl compact">${leftOut.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.pack_size)}</td><td>${todayNote(r)}</td></tr>`).join('')}</table></details>` : ''}
        <div class="scroll"><table class="tbl order" id="t"></table></div>
        <p class="muted small" id="more"></p>
        <div class="order-bar">
          <div id="sum"></div>
          ${canPlace ? `<input id="note" placeholder="Note (optional)">
          <button class="btn primary" id="place">Place order</button>` : '<span class="muted small">Only Admin or Purchase Team can place orders.</span>'}
          <button class="btn ghost" id="dl">Download Excel</button>
        </div>`;

      const paint = () => {
        const q = $('#q', view).value.trim().toLowerCase();
        const shown = list.filter((r) => !q || r.name.toLowerCase().includes(q));
        const M = more;   // extra columns switched on?
        $('#t', view).innerHTML = `<tr>
          <th>Medicine</th><th>Group</th>
          ${M ? '<th>Category</th><th>Manufacturer</th><th>Trend</th><th class="num">Per day</th><th class="num">Normal sale</th><th class="num">Weeks /13</th>' : ''}
          <th class="num">Min</th><th class="num">Max</th><th class="num">Stock</th><th class="num">On order</th><th class="num">Suggested</th><th class="num">Order qty (type)</th>
          ${canPlace ? '<th>Distributor</th>' : ''}
          ${M ? '<th class="num">Shelf days</th>' : ''}
          <th class="num">Sold 7d</th><th class="num">Sold 30d</th><th class="num">Sold 60d</th>${M ? '<th class="num">Sold 90d</th>' : ''}<th>Last sold</th></tr>` +
          shown.slice(0, SHOW).map((r) => { const q = finalQty(r), [qc, qn] = qtyNote(r, q); return `<tr data-id="${r.item_id}" class="${r.orderedToday ? 'ordered' : ''} ${q > 0 ? 'typed' : ''} ${qc}">
            <td class="med ${r.bounced ? 'bounced' : ''}"><b>${hl(r.item_id, r.name)}</b> <span class="muted">${esc(r.pack_size)}</span>${extra.has(r.item_id) && !r.suggested ? ' <span class="pill">added</span>' : ''}
              ${r.warning ? ` <span class="pill warn">${esc(r.warning)}</span>` : ''}${todayNote(r)}${flagNote(r)}${r.short?.status !== 'short' ? '<button type="button" class="linkbtn mshort">Short in market?</button>' : ''}
              ${r.odd_note && /check/i.test(r.odd_note) ? `<div class="small muted">${esc(r.odd_note)}</div>` : ''}</td>
            <td class="nowrap"><span class="pill tag-${r.tag}">${TAG_LABEL[r.tag]}</span><div>${grpCell(r)}</div></td>
            ${M ? `<td class="small">${esc(r.category || '')}</td><td class="small">${esc(r.manufacturer || '')}</td><td class="small">${esc(r.speed || '')}</td><td class="num">${fmtNum(r.per_day, 2)}</td><td class="num">${fmtNum(r.normal_sale, 1)}</td><td class="num">${fmtNum(r.weeks_sold)}</td>` : ''}
            <td class="num">${fmtNum(r.min_stock)}</td><td class="num">${fmtNum(r.max_stock)}</td><td class="num">${stockCell(r)}</td>
            <td class="num">${r.open ? fmtNum(r.open, 2) : ''}</td>
            <td class="num sugg">${r.suggested ? fmtNum(r.suggested) : '<span class="muted">—</span>'}</td>
            <td class="num"><input type="number" class="qty" min="0" step="1" inputmode="numeric" value="${q > 0 ? q : ''}" placeholder="—" ${r.blocked ? 'disabled title="Blocked by Admin"' : ''}><div class="qnote small">${esc(qn)}</div></td>
            ${canPlace ? `<td><select class="dist ${distOf(r) ? '' : 'empty'}">${distOpts(distOf(r))}</select>${r.admin?.distributor_id ? (String(distOf(r)) === String(r.admin.distributor_id)
              ? '<div class="small muted">Admin suggested</div>' : `<div class="small warn-text">changed · Admin suggested ${esc(distName0(r.admin.distributor_id))}</div>`) : ''}${whereBox(r)}</td>` : ''}
            ${M ? `<td class="num">${r.shelfDays === null || r.shelfDays === 999 ? '—' : fmtNum(r.shelfDays)}</td>` : ''}
            <td class="num">${fmtNum(r.qty_7, 2)}</td><td class="num">${fmtNum(r.qty_30, 2)}</td><td class="num">${fmtNum(r.qty_60, 2)}</td>
            ${M ? `<td class="num">${fmtNum(r.qty_90, 2)}</td>` : ''}<td class="nowrap">${fmtDate(r.last_sold)}</td></tr>`; }).join('');
        $('#more', view).textContent = shown.length > SHOW ? `Showing ${SHOW} of ${fmtNum(shown.length)} — use search to find the rest; every medicine with a typed qty is included when you place the order.` : '';
        // typing a qty selects the medicine and gives it the distributor being called
        $$('input.qty', view).forEach((inp) => {
          const upd = () => {
            const tr = inp.closest('tr'), id = Number(tr.dataset.id), r = rows.find((x) => x.item_id === id);
            const v = Math.max(Math.round(Number(inp.value) || 0), 0);
            if (v > 0) {
              qtyEdits.set(id, v);
              if (callingDist && String(distOf(r)) !== String(callingDist)) { distChoice.set(id, Number(callingDist)); persistPick(r, callingDist); const sel = tr.querySelector('select.dist'); if (sel) { sel.value = String(callingDist); sel.classList.remove('empty'); } }
            } else qtyEdits.delete(id);
            rankCache.delete(id);
            const [qc, qn] = qtyNote(r, v);
            tr.classList.toggle('typed', v > 0); tr.classList.toggle('qwarn', qc === 'qwarn'); tr.classList.toggle('qdiff', qc === 'qdiff');
            tr.querySelector('.qnote').textContent = qn;
            summary();
          };
          inp.oninput = upd; inp.onchange = upd;
          inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const all = $$('input.qty:not([disabled])', view), i = all.indexOf(inp); (all[i + 1] || inp).focus(); all[i + 1]?.select(); } };
        });
        $$('button.mshort', view).forEach((b) => (b.onclick = () => markShort(rows.find((x) => x.item_id === Number(b.closest('tr').dataset.id)))));
        $$('button.dopt', view).forEach((b) => (b.onclick = () => choose(rows.find((x) => x.item_id === Number(b.closest('tr').dataset.id)), b.dataset.d)));
        $$('button.nohave', view).forEach((b) => (b.onclick = () => noHave(rows.find((x) => x.item_id === Number(b.closest('tr').dataset.id)), b.dataset.d)));
        $$('a.rsk', view).forEach((a) => (a.onclick = (e) => {
          e.preventDefault();
          const r = rows.find((x) => x.item_id === Number(a.closest('tr').dataset.id));
          navigator.clipboard?.writeText(r.name).then(() => toast(`"${r.name}" copied — paste it in Retailer Shakti's search`), () => {});
          window.open('https://retailershakti.com/', '_blank', 'noopener');
        }));
        const dupDecide = async (b, st) => {
          const r = rows.find((x) => x.item_id === Number(b.closest('tr').dataset.id));
          try { await sb.rpc('dup_decide', { p_a: r.item_id, p_b: Number(b.dataset.o), p_status: st }).then(check); toast(st === 'same' ? 'Marked same medicine — stock counted together' : 'Marked different'); load(); }
          catch (e) { toast(e.message, 'error'); }
        };
        $$('button.dupyes', view).forEach((b) => (b.onclick = () => dupDecide(b, 'same')));
        $$('button.dupno', view).forEach((b) => (b.onclick = () => dupDecide(b, 'different')));
        $$('button.dupok', view).forEach((b) => (b.onclick = () => { dupOk.add(Number(b.closest('tr').dataset.id)); paint(); }));
        $$('button.arm', view).forEach((b) => (b.onclick = async () => {
          const r = rows.find((x) => x.item_id === Number(b.closest('tr').dataset.id));
          try { await sb.rpc('remove_admin_lines', { p_warehouse_id: Number(whSel.value), p_ids: [r.admin.id] }).then(check); toast('Admin line removed'); load(); }
          catch (e) { toast(e.message, 'error'); }
        }));
        $$('input.tick', view).forEach((cb) => (cb.onchange = () => {
          const id = Number(cb.closest('tr').dataset.id);
          if (cb.checked) { unticked.delete(id); userTicked.add(id); } else { unticked.add(id); userTicked.delete(id); }
          cb.closest('tr').classList.toggle('off', !cb.checked); summary();
        }));
        $$('select.dist', view).forEach((sel) => (sel.onchange = async () => {
          const id = Number(sel.closest('tr').dataset.id);
          if (sel.value === 'new') {
            const d = await addDistributor();
            if (!d) { sel.value = distOf(rows.find((r) => r.item_id === id)) || ''; return; }
            distChoice.set(id, d.id); paint(); summary(); return;
          }
          distChoice.set(id, sel.value ? Number(sel.value) : '');
          persistPick(rows.find((x) => x.item_id === id), sel.value);
          sel.classList.toggle('empty', !sel.value); summary();
          if (distFilter) { drawOrder(view); return; }
          { const tr0 = sel.closest('tr'), r0 = rows.find((x) => x.item_id === id), box0 = tr0.querySelector('.dopts'); if (box0) { box0.outerHTML = whereBox(r0); $$('button.dopt', tr0).forEach((b) => (b.onclick = () => choose(r0, b.dataset.d))); } }
          const r = rows.find((x) => x.item_id === id), note = sel.parentElement.querySelector('div');
          if (r?.admin?.distributor_id && note) {
            const same = String(sel.value) === String(r.admin.distributor_id);
            note.className = same ? 'small muted' : 'small warn-text';
            note.textContent = same ? 'Admin suggested' : `changed · Admin suggested ${distName0(r.admin.distributor_id)}`;
          }
        }));
        if ($('#all', view)) $('#all', view).onchange = (e) => {
          // "tick all" leaves out medicines already ordered today; tick those one by one
          list.forEach((r) => { if (!e.target.checked || r.blocked) unticked.add(r.item_id); else if ((!r.orderedToday && !(r.bns && flags.mode === 'untick')) || userTicked.has(r.item_id)) unticked.delete(r.item_id); });
          paint(); summary();
        };
      };
      const chosen = () => all0.filter((r) => !r.blocked && finalQty(r) > 0);
      const byDistributor = () => {
        const groups = new Map();
        for (const r of chosen()) {
          const d = distOf(r) || '';
          if (!groups.has(d)) groups.set(d, []);
          groups.get(d).push(r);
        }
        return groups;
      };
      const summary = () => {
        const c = chosen();
        const g = byDistributor();
        const missing = (g.get('') || []).length;
        const pb = $('#place', view);
        const ds = [...g.keys()].filter(Boolean);
        if (pb) pb.textContent = c.length ? `Place order${ds.length === 1 ? ` to ${dn(ds[0])}` : ''} (${fmtNum(c.length)})` : 'Place order';
        $('#sum', view).innerHTML = `${distFilter ? `<span class="pill">${distFilter === 'none' ? 'No distributor yet' : esc(dn(distFilter))} only</span> ` : ''}<b>${fmtNum(c.length)}</b> typed · <b>${fmtNum(c.reduce((a, r) => a + finalQty(r), 0))}</b> strips
          ${canPlace ? `· <b>${[...g.keys()].filter(Boolean).length}</b> distributor(s)${missing ? ` · <span class="warn-text">${missing} without distributor</span>` : ''}` : ''}`;
      };
      $('#q', view).oninput = paint;
      $$('#attrs select', view).forEach((sel) => (sel.onchange = () => { attr[sel.dataset.k] = sel.value; drawOrder(view); }));
      if ($('#clrA', view)) $('#clrA', view).onclick = () => { Object.keys(attr).forEach((k) => (attr[k] = '')); distFilter = ''; drawOrder(view); };
      if ($('#sheetF', view)) $('#sheetF', view).onchange = (e) => { sheetFilter = e.target.value; drawOrder(view); };
      if ($('#onoShow', view)) $('#onoShow', view).onclick = (e) => { e.preventDefault(); sheetFilter = 'onorder'; drawOrder(view); };
      $$('#tagf .chip[data-tag]', view).forEach((b) => (b.onclick = () => { tagFilter = b.dataset.tag; drawOrder(view); }));
      $$('#tagf .chip[data-src]', view).forEach((b) => (b.onclick = () => { srcFilter = srcFilter === b.dataset.src ? '' : b.dataset.src; drawOrder(view); }));
      if ($('#aoUp', view)) $('#aoUp', view).onclick = () => uploadAdminSheet();
      if ($('#aoClr', view)) $('#aoClr', view).onclick = async () => {
        if (!(await confirmBox({ title: 'Remove all Admin lines?', html: `<p>${adminLines.length} line(s) from your order sheets for ${esc(warehouseName(whSel.value))} will be removed. The app's own suggestions stay.</p>`, ok: 'Remove', danger: true }))) return;
        try { await sb.rpc('remove_admin_lines', { p_warehouse_id: Number(whSel.value), p_ids: null }).then(check); toast('Removed'); load(); }
        catch (e) { toast(e.message, 'error'); }
      };
      $$('#grps .chip', view).forEach((b) => (b.onclick = () => {
        const g = b.dataset.g;
        if (!g) grpFilter.clear(); else grpFilter.has(g) ? grpFilter.delete(g) : grpFilter.add(g);
        drawOrder(view);
      }));
      $('#moreCols', view).onchange = (e) => {
        more = e.target.checked;
        try { localStorage.setItem('orderMoreCols', more ? '1' : ''); } catch { /* ignore */ }
        paint();
      };

      async function addDistributor() {
        const name = await promptBox({ title: 'Add distributor', label: 'Distributor name', ok: 'Add' });
        if (!name?.trim()) return null;
        try {
          const [d] = await sb.from('distributors').insert({ name: name.trim() }).select().then(check);
          dists.push(d); dists.sort((a, b) => a.name.localeCompare(b.name));
          return d;
        } catch (e) { toast(/duplicate/.test(e.message) ? 'That distributor already exists' : e.message, 'error'); return null; }
      }

      if (canPlace) {
        if ($('#callD', view)) $('#callD', view).onchange = async (e) => {
          if (e.target.value === 'new') { const d = await addDistributor(); if (!d) { e.target.value = callingDist; return; } callingDist = String(d.id); drawOrder(view); return; }
          // same as tapping the distributor's call list: shows only his medicines; time counts in Team time
          setCalling(e.target.value, { filter: false });
        };
        if ($('#callVia', view)) $('#callVia', view).onchange = (e) => {
          callingVia = e.target.value;
          if (callingDist && callingVia) methodChoice.set(String(callingDist), { ...(methodChoice.get(String(callingDist)) || {}), m: callingVia });
        };
        if ($('#distAll', view)) $('#distAll', view).onchange = async (e) => {
          let v = e.target.value;
          if (v === 'new') { const d = await addDistributor(); if (!d) { e.target.value = ''; return; } v = String(d.id); }
          if (!v) return;
          const c = chosen();
          c.forEach((r) => distChoice.set(r.item_id, Number(v)));
          toast(`${dists.find((d) => String(d.id) === v)?.name} set for ${c.length} ticked medicine(s)`);
          drawOrder(view);
        };
      }

      // add a medicine by hand
      let t;
      $('#addq', view).oninput = (e) => {
        clearTimeout(t);
        const q = e.target.value.trim();
        if (q.length < 2) { $('#addres', view).innerHTML = ''; return; }
        t = setTimeout(async () => {
          const found = await sb.from('items').select('id, name, pack_size').ilike('name', `%${q}%`).eq('status', 'active').order('name').limit(15).then(check);
          $('#addres', view).innerHTML = found.map((f) => `<button data-id="${f.id}">${esc(f.name)} <span class="muted">${esc(f.pack_size)}</span></button>`).join('') || '<div class="muted small">No match</div>';
          $$('#addres button', view).forEach((b) => (b.onclick = () => {
            const id = Number(b.dataset.id), f = found.find((x) => x.id === id);
            if (flags.blocks.has(id)) { toast(`${f.name} is blocked by Admin for this warehouse`, 'error'); return; }
            if (!rows.find((r) => r.item_id === id)) rows.push({ item_id: id, name: f.name, pack_size: f.pack_size, grp: 'Not sold', suggested: 0, closing: 0, open: 0 });
            extra.set(id, 1); unticked.delete(id);
            $('#addq', view).value = ''; $('#addres', view).innerHTML = '';
            drawOrder(view); toast(`${f.name} added`);
          }));
        }, 300);
      };

      const distName = (id) => dists.find((d) => String(d.id) === String(id))?.name || 'No distributor';
      const sheetFor = (when, dname, lines, no = '') => [[`${no ? `PO No. ${no}` : 'Order'} — ${warehouseName(whSel.value)} — ${when} — ${dname}`], [],
        ['Medicine Name', 'Pack Size', 'Qty (strips)', 'Sheet no'], ...lines.map((r) => [r.name, r.pack_size, finalQty(r), r.admin?.sheet_no || ''])];

      // Download without placing: one sheet per distributor
      $('#dl', view).onclick = () => {
        if (!chosen().length) return toast('Type the order qty for the medicines first', 'error');
        const when = fmtDateTime(new Date());
        const sheets = {};
        for (const [d, lines] of byDistributor()) sheets[distName(d).slice(0, 31)] = sheetFor(when, distName(d), lines);
        downloadExcel(`Order ${warehouseName(whSel.value)} ${when.replace(/[,:]/g, '')}.xlsx`, sheets);
      };

      if (canPlace) {
        $('#place', view).onclick = async () => {
          const c = chosen();
          if (!c.length) return toast('Type the order qty for the medicines first', 'error');
          const groups = byDistributor();
          if (groups.has('')) return toast(`Choose a distributor for ${groups.get('').length} medicine(s) — choose "Calling now" or the distributor on the line`, 'error');
          // any qty different from the suggestion: check once before saving. Less than needed: say why (need less / distributor had less → rest stays pending)
          const diff = c.filter((r) => Number(finalQty(r)) !== Number(r.suggested || 0));
          const lessOf = (r) => Number(r.suggested || 0) > 0 && Number(finalQty(r)) < Number(r.suggested);
          if (diff.length) {
            const onWhy = (e) => { if (e.target.matches?.('input.why')) lessWhy.set(Number(e.target.dataset.id), e.target.value); };
            document.addEventListener('change', onWhy);
            const okQ = await confirmBox({ title: 'Check these quantities', ok: 'Yes, these are right', cancel: 'Go back and fix', wide: true,
              html: `<p>${diff.length} medicine(s) are different from the suggested qty:</p><div class="scroll" style="max-height:55vh"><table class="tbl compact"><tr><th>Medicine</th><th class="num">Needed</th><th class="num">You typed</th><th></th></tr>
              ${diff.map((r) => { const q = finalQty(r), [qc, qn] = qtyNote(r, q), w = lessWhy.get(r.item_id) || '', dn0 = esc(distName(distOf(r)));
                return `<tr class="${qc}"><td>${esc(r.name)} <span class="muted small">${esc(r.pack_size)}</span></td><td class="num">${r.suggested ? fmtNum(r.suggested) : '—'}</td><td class="num"><b>${fmtNum(q)}</b></td><td class="small">${esc(qn)}
                ${lessOf(r) ? `<div class="whybox"><label class="check"><input type="radio" class="why" name="why${r.item_id}" data-id="${r.item_id}" value="need_less" ${w === 'need_less' ? 'checked' : ''}> We need only ${fmtNum(q)}</label>
                  <label class="check"><input type="radio" class="why" name="why${r.item_id}" data-id="${r.item_id}" value="dist_short" ${w === 'dist_short' ? 'checked' : ''}> ${dn0} has only ${fmtNum(q)} — keep <b>${fmtNum(r.suggested - q)}</b> pending</label></div>` : ''}</td></tr>`; }).join('')}</table></div>
              ${diff.some(lessOf) ? '<p class="muted small">Pending qty stays on the Order Sheet so it can be ordered from another distributor.</p>' : ''}` });
            document.removeEventListener('change', onWhy);
            if (!okQ) return;
            const noWhy = diff.filter((r) => lessOf(r) && !lessWhy.get(r.item_id));
            if (noWhy.length) return toast(`Less than needed: choose "We need only…" or "distributor has only…" for ${noWhy.slice(0, 3).map((r) => r.name).join(', ')}${noWhy.length > 3 ? '…' : ''}`, 'error');
          }
          const again = c.filter((r) => r.orderedToday), againOld = c.filter((r) => onOrderOld(r));
          // expected delivery (Same day / Next day, compulsory) and who brings it, per distributor
          let pilots = [];
          try { pilots = (await sb.rpc('ops_pilots').then(check)) || []; } catch { pilots = []; }
          const wh = Number(whSel.value);
          const lateNow = new Date().getHours() >= 20;
          [...groups.keys()].forEach((d) => { if (!delivChoice.has(String(d))) delivChoice.set(String(d), { eta: '', delivery: 'distributor', pilot: '', morning: lateNow }); });
          const deliv = delivChoice;
          const pilotOpts = [...pilots].sort((a, b) => (b.area === wh) - (a.area === wh)).map((p) => `<option value="p:${p.id}">Our delivery boy: ${esc(p.name)}${p.area && p.area !== wh ? ` (${esc(warehouseName(p.area))})` : ''}</option>`).join('');
          const onExp = (e) => {
            const d = e.target.dataset?.d;
            if (e.target.matches?.('select.eta')) deliv.get(d).eta = e.target.value;
            if (e.target.matches?.('select.dlv')) {
              const v = e.target.value, x = deliv.get(d);
              if (v.startsWith('p:')) { x.delivery = 'pilot'; x.pilot = v.slice(2); } else { x.delivery = 'distributor'; x.pilot = ''; }
              const m = e.target.parentElement.querySelector('.mrn'); if (m) m.style.display = x.delivery === 'pilot' ? '' : 'none';
            }
            if (e.target.matches?.('input.mrn-c')) deliv.get(d).morning = e.target.checked;
            if (e.target.matches?.('select.meth, input.meth-note')) {
              const cur = methodChoice.get(d) || {};
              if (e.target.matches('select.meth')) {
                cur.m = e.target.value;
                const n = e.target.parentElement.querySelector('.meth-note'); if (n) n.style.display = cur.m === 'other' ? '' : 'none';
              } else cur.note = e.target.value;
              methodChoice.set(d, cur);
            }
          };
          document.addEventListener('input', onExp); document.addEventListener('change', onExp);
          const ok = await confirmBox({
            title: 'Place these orders?', wide: true,
            html: `<p><b>${fmtNum(c.length)}</b> medicines for <b>${esc(warehouseName(whSel.value))}</b>, split into <b>${groups.size}</b> order(s):</p>
                   <table class="tbl compact"><tr><th>Distributor</th><th class="num">Medicines</th><th class="num">Strips</th><th>Expected delivery</th><th>Delivery</th><th>How placed</th></tr>
                   ${[...groups].map(([d, lines]) => `<tr><td>${esc(distName(d))}${distTat[d] ? `<div class="small muted">usually ${fmtH(distTat[d].hours)}</div>` : ''}</td><td class="num">${lines.length}</td>
                   <td class="num">${fmtNum(lines.reduce((a, r) => a + finalQty(r), 0))}</td>
                   <td><select class="eta" data-d="${d}"><option value="">Choose…</option><option value="same" ${deliv.get(String(d)).eta === 'same' ? 'selected' : ''}>Same day</option><option value="next" ${deliv.get(String(d)).eta === 'next' ? 'selected' : ''}>Next day</option></select></td>
                   <td><select class="dlv" data-d="${d}"><option value="distributor">Distributor delivers</option>${pilotOpts.replace(`value="p:${deliv.get(String(d)).pilot}"`, `value="p:${deliv.get(String(d)).pilot}" selected`)}</select>
                     <label class="check small mrn" style="display:${deliv.get(String(d)).delivery === 'pilot' ? '' : 'none'};margin-top:4px"><input type="checkbox" class="mrn-c" data-d="${d}" ${deliv.get(String(d)).morning ? 'checked' : ''}> Pick up tomorrow morning</label></td>
                   <td><select class="meth" data-d="${d}"><option value="">Choose…</option>${METHODS.map(([v, l]) => `<option value="${v}" ${methodChoice.get(String(d))?.m === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
                     <input class="meth-note small" data-d="${d}" placeholder="Other: how?" value="${esc(methodChoice.get(String(d))?.note || '')}" style="display:${methodChoice.get(String(d))?.m === 'other' ? '' : 'none'};margin-top:4px"></td></tr>`).join('')}</table>
                   <p class="muted small">Choose when the distributor will deliver (Same day = by 9 pm), who brings it, and how each order is placed.</p>
                   ${again.length ? `<div class="note warn"><b>${again.length}</b> of these were already ordered today:
                     ${again.slice(0, 8).map((r) => esc(r.name)).join(', ')}${again.length > 8 ? '…' : ''}. Order them again?</div>` : ''}
                   ${againOld.length ? `<div class="note warn">⚠ <b>${againOld.length}</b> already ordered on an earlier day and <b>not received yet</b>:
                     ${againOld.slice(0, 8).map((r) => `${esc(r.name)} (${fmtNum(r.open, 2)} on order${r.last_order_distributor ? `, ${esc(r.last_order_distributor)}` : ''})`).join(', ')}${againOld.length > 8 ? '…' : ''}. Order more?</div>` : ''}
                   <p class="muted small">Saved with your name and the time, so a later order today won't suggest the same medicines again.</p>`,
            ok: 'Place orders',
          });
          document.removeEventListener('input', onExp); document.removeEventListener('change', onExp);
          if (!ok) return;
          const noEta = [...groups.keys()].filter((d) => !deliv.get(String(d)).eta);
          if (noEta.length) return toast(`Choose the expected delivery (Same day / Next day) for ${noEta.map((d) => distName(d)).join(', ')}`, 'error');
          const missing = [...groups.keys()].filter((d) => !methodChoice.get(String(d))?.m);
          if (missing.length) return toast(`Choose how the order was placed for ${missing.map((d) => distName(d)).join(', ')}`, 'error');
          if ([...groups.keys()].some((d) => methodChoice.get(String(d)).m === 'other' && !(methodChoice.get(String(d)).note || '').trim())) return toast('For "Other", write how the order was placed', 'error');
          $('#place', view).disabled = true;
          try {
            const send = (lines, force) => sb.rpc('place_orders', {
              p_warehouse_id: Number(whSel.value), p_note: $('#note', view).value,
              p_lines: lines.map((r) => ({ item_id: r.item_id, qty: finalQty(r), suggested: r.suggested || null, distributor_id: Number(distOf(r)), sugg_dist: r.admin?.distributor_id || null,
                reason: Number(r.suggested || 0) > Number(finalQty(r)) ? (lessWhy.get(r.item_id) || null) : null })),
              p_methods: Object.fromEntries([...groups.keys()].map((d) => { const x = deliv.get(String(d));
                return [String(d), { m: methodChoice.get(String(d)).m, note: methodChoice.get(String(d)).note || '', eta: x.eta, delivery: x.delivery, pilot: x.pilot || null, morning: x.delivery === 'pilot' && x.morning }]; })),
              ...(sheetSince ? { p_since: sheetSince, p_force: force } : {}),
            }).then(check);
            let res = await send(c, false);
            // someone else ordered some of these after this sheet was opened: ask first, nothing placed yet
            if (res && !Array.isArray(res) && res.already) {
              const al = res.already, ids = new Set(al.map((x) => x.item_id));
              let choice = 'drop';
              const onDup = (e) => { if (e.target.name === 'dupc') choice = e.target.value; };
              document.addEventListener('change', onDup);
              const ok2 = await confirmBox({ title: 'Already ordered by someone else', wide: true, ok: 'Continue', cancel: 'Go back',
                html: `<p><b>${ids.size}</b> of these medicines were ordered for <b>${esc(warehouseName(whSel.value))}</b> after you opened this Order Sheet:</p>
                  <div class="modal-scroll"><table class="tbl compact"><tr><th>Medicine</th><th>Ordered by</th><th>When</th><th>To</th><th class="num">Qty</th><th>PO No.</th></tr>
                  ${al.map((x) => `<tr><td>${esc(x.name)} <span class="muted small">${esc(x.pack || '')}</span></td><td>${esc(x.by || '')}</td><td>${fmtDateTime(x.at)}</td>
                    <td>${esc(x.distributor || '')}</td><td class="num">${fmtNum(x.qty)}</td><td>${esc(x.order_no || '')}</td></tr>`).join('')}</table></div>
                  <label class="check" style="margin-top:10px"><input type="radio" name="dupc" value="drop" checked> <b>Remove them and place the rest</b> (${fmtNum(c.length - c.filter((r) => ids.has(r.item_id)).length)} medicines)</label>
                  <label class="check"><input type="radio" name="dupc" value="force"> Order them again anyway (e.g. the first order bounced, or a scheme)</label>` });
              document.removeEventListener('change', onDup);
              if (!ok2) { $('#place', view).disabled = false; ids.forEach((id) => { unticked.add(id); userTicked.delete(id); }); load(); return; }
              if (choice === 'force') res = await send(c, true);
              else {
                const rest = c.filter((r) => !ids.has(r.item_id));
                ids.forEach((id) => { unticked.add(id); userTicked.delete(id); });
                if (!rest.length) { toast('Nothing left to place — all of them were already ordered'); $('#place', view).disabled = false; load(); return; }
                groups.clear();
                for (const r of rest) { const d = distOf(r) || ''; if (!groups.has(d)) groups.set(d, []); groups.get(d).push(r); }
                c.splice(0, c.length, ...rest);
                res = await send(rest, true);
              }
            }
            const when = fmtDateTime(new Date());
            const noOf = Object.fromEntries(res.map((x) => [String(x.distributor_id), x.order_no]));
            const placed = [...groups].map(([d, lines]) => { const x = deliv.get(String(d)), pl = pilots.find((p) => p.id === x.pilot);
              return { d, lines, no: noOf[String(d)] || '', sheet: sheetFor(when, distName(d), lines, noOf[String(d)]), pilot: x.delivery === 'pilot' ? pl : null, morning: x.morning, eta: x.eta }; });
            extra.clear(); qtyEdits.clear(); unticked.clear(); userTicked.clear(); distChoice.clear(); methodChoice.clear(); delivChoice.clear();
            if (callingDist) { callingDist = ''; distFilter = ''; sb.rpc('order_calling_set', { p_warehouse_id: Number(whSel.value), p_distributor_id: null }).then(() => {}, () => {}); }
            showPlaced(placed, when, res.length);
            sb.rpc('work_switch_end', { p_kind: 'ordering', p_end: 'placed' }).then(async ({ data }) => {
              const p = (data || [])[0];
              if (p && (await confirmBox({ title: `Resume ${p.title}?`, html: '<p class="small">It was paused while you placed the order.</p>', ok: 'Resume', cancel: 'Not now' }))) {
                const r = await sb.rpc('work_resume', { p_id: p.id }); if (r.error) toast(r.error.message.replace(/^BUSY:\d+:/, 'Finish first: '), 'error'); else toast('Resumed');
              }
            }, () => {});
            load();
          } catch (e) { toast(e.message, 'error'); $('#place', view).disabled = false; }
        };
      }
      paint(); summary(); drawLists(); drawCalls(); drawCallbar();
      // other people's choices / calls: refresh every minute while the Order Sheet is open
      clearInterval(pollT);
      pollT = setInterval(async () => {
        if (!document.body.contains(view) || tab !== 'order') { clearInterval(pollT); return; }
        const pk = await sb.rpc('order_picks_get', { p_warehouse_id: Number(whSel.value) }).then(check).catch(() => null);
        if (setPicks(pk) && !document.activeElement?.matches?.('input, select, textarea')) drawOrder(view);
      }, 60000);
    }

    // after placing: one Excel per distributor, downloaded by button
    function showPlaced(placed, when, n) {
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.innerHTML = `<div class="modal"><h3>${n} order(s) placed</h3>
        <p class="muted small">Download each distributor's Excel and send it to them.</p>
        <table class="tbl compact">${placed.map((p, i) => `<tr><td><b>${esc(p.no)}</b></td><td>${esc(distName0(p.d))}</td><td class="num">${p.lines.length} medicines</td>
          <td><button class="btn primary small" data-i="${i}">Download Excel</button>
          ${p.pilot ? `<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/${p.pilot.mobile ? '91' + p.pilot.mobile : ''}?text=${encodeURIComponent(`🛵 New pickup (stock order)\n${p.no} · ${distName0(p.d)} · ${p.lines.length} medicines\n${p.morning ? 'Pick up tomorrow morning (from 9 am)\n' : ''}Open Rio Purchase App → Pickups`)}">💬 WhatsApp ${esc(p.pilot.name)}</a>` : ''}</td></tr>`).join('')}</table>
        <div class="modal-actions"><button class="btn ghost" data-a="close">Done</button></div></div>`;
      document.body.appendChild(wrap);
      wrap.addEventListener('click', (e) => {
        const i = e.target.closest('[data-i]')?.dataset.i;
        if (i !== undefined) {
          const p = placed[Number(i)];
          downloadExcel(fileName(p.no, distName0(p.d)), { Order: p.sheet });
          e.target.textContent = 'Downloaded ✓';
        }
        if (e.target.closest('[data-a="close"]')) wrap.remove();
      });
    }
    const distName0 = (id) => dists.find((d) => String(d.id) === String(id))?.name || 'No distributor';

    // Urgent / Regular / Rare / Check Duplicate (Admin's tag in the uploaded sheet wins)
    function tagOf(r) {
      if (r.admin?.tag) return r.admin.tag;
      if (r.dupWith || r.bns || r.disc) return 'dup';
      if (r.bounced || r.short?.status === 'found') return 'urgent';
      const perDay = Number(r.per_day || 0);
      if (['Fast', 'Average'].includes(r.grp) && r.closing != null
          && (r.closing <= 0 || (perDay > 0 && r.closing / perDay < Number(cfg.urgent_days || 2)))) return 'urgent';
      if (r.adminOnly) return 'regular';
      if (!r.grp || ['Rare', 'Slow (Irregular)', 'New', 'Not sold'].includes(r.grp)) return 'rare';
      return 'regular';
    }

    // Admin's own order sheet: first-time medicines, more qty for a scheme …
    function uploadAdminSheet() {
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.innerHTML = `<div class="modal wide"><h3>Upload order sheet — ${esc(warehouseName(whSel.value))}</h3>
        <p class="muted small">Columns: <b>Medicine Name, Pack Size, Closing Stock (Strip), Min, Max, Qty to Order, 7 Days Sale, 15 Days Sale, 30 Days Sale, Tag</b>.
          Only Medicine Name, Pack Size and Qty to Order are required. Tag = Urgent / Regular / Rare / Check Duplicate (the app decides if blank).
          Optional extra columns: Distributor Suggested (pre-selected for the team), Note (shown to the team).<br>
          Lines with Qty to Order 0 or blank are skipped. Your qty replaces the app's; new medicines are added. Your stock, Min / Max and sales
          are shown where the app has none of its own. Lines stay on the Order Sheet until they are ordered, or you remove them.</p>
        <p class="small"><a href="#" id="aoSample">Download sample format</a></p>
        <label class="drop"><input type="file" id="aoFile" accept=".xlsx,.xls,.csv" hidden><b>Choose the Excel file</b></label>
        <div id="aoWork"></div>
        <div class="modal-actions"><button type="button" class="btn ghost" data-a="no">Close</button></div></div>`;
      document.body.appendChild(wrap);
      $('[data-a="no"]', wrap).onclick = () => wrap.remove();
      $('#aoSample', wrap).onclick = (e) => { e.preventDefault(); downloadExcel('Admin_order_sheet_sample.xlsx', { Order: [
        ['Medicine Name', 'Pack Size', 'Closing Stock (Strip)', 'Min', 'Max', 'Qty to Order', '7 Days Sale', '15 Days Sale', '30 Days Sale', 'Tag', 'Distributor Suggested', 'Note'],
        ['Naxdom 500 Tablet', '10 Tablet', 0, 4, 8, 8, 2, 4, 7, 'Urgent'],
        ['Dolo 650 Tablet', '15 Tablet', 40, 60, 90, 50, 25, 48, 95, 'Regular'],
        ['Liv 52 DS Tablet', '60 Tablet', 1, 1, 2, 1, 0, 1, 1, 'Rare'],
        ['Telma 40mg Tab', '15 Tab', 3, 5, 8, 5, 2, 3, 6, 'Check Duplicate'],
        ['Pan 40 Tablet', '15 Tablet', 30, 20, 30, 0, 10, 18, 35, '']] }); };
      $('#aoFile', wrap).onchange = async (e) => {
        const file = e.target.files[0]; if (!file) return;
        const work = $('#aoWork', wrap);
        work.innerHTML = '<div class="progress-line">Reading…</div>';
        let parsed;
        try { parsed = await readExcel(file, 'adminorder'); }
        catch (err) { work.innerHTML = `<div class="note error">${esc(err.message)}</div>`; return; }
        // one sheet per area: pick the sheet for this warehouse ("GC" = Gaur City), else ask
        const all = parsed.sheets?.length ? parsed.sheets : [parsed];
        if (all.length > 1) {
          const nm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
          const wn = nm(warehouseName(whSel.value)), wi = wn.split(' ').map((w) => w[0]).join(''), wc = wn.replace(/ /g, '');
          const fits = all.filter((s) => { const sn = nm(s.sheet), sc = sn.replace(/ /g, ''); return sc && (sc === wc || sc === wi || wc.includes(sc) || sc.includes(wc)); });
          const pre = fits.length === 1 ? fits[0] : null;
          const chosen = await new Promise((res) => {
            work.innerHTML = `<div class="note"><b>This file has ${all.length} sheets.</b> Which one is for <b>${esc(warehouseName(whSel.value))}</b>?
              <div class="row" style="margin-top:6px"><select id="aoSh"><option value="">Choose the sheet…</option>${all.map((s, i) => `<option value="${i}" ${s === pre ? 'selected' : ''}>${esc(s.sheet)} · ${fmtNum(s.rows.length)} to order</option>`).join('')}</select>
              <button class="btn primary small" id="aoShGo">Use this sheet</button></div></div>`;
            $('#aoShGo', work).onclick = () => { const v = $('#aoSh', work).value; if (v === '') { toast('Choose the sheet', 'error'); return; } res(all[Number(v)]); };
          });
          parsed = chosen;
        }
        const tags = {}; parsed.rows.forEach((x) => { const k = x.t || '(app decides)'; tags[k] = (tags[k] || 0) + 1; });
        work.innerHTML = `<div class="kv"><div><span>Sheet</span><b>${esc(parsed.sheet)}</b></div><div><span>Medicines</span><b>${fmtNum(parsed.rows.length)}</b></div>
            <div><span>Strips</span><b>${fmtNum(parsed.rows.reduce((t, x) => t + x.q, 0))}</b></div></div>
          <p class="small">Other columns found: <b>${parsed.found.length ? parsed.found.map((f) => ({ tag: 'Tag', dist: 'Distributor Suggested', note: 'Note', closing: 'Closing Stock', mt: 'Med Type', min: 'Min', max: 'Max', s7: '7 Days Sale', s15: '15 Days Sale', s30: '30 Days Sale' })[f]).join(', ') : 'none'}</b>
            · Tags: ${Object.entries(tags).map(([k, n]) => `${esc(k)} ${n}`).join(', ')}</p>
          ${parsed.skipped ? `<p class="small muted">${fmtNum(parsed.skipped)} line(s) with Qty to Order 0 or blank skipped.</p>` : ''}
          <div id="aoOld"></div>
          <div class="row"><button class="btn primary" id="aoGo" ${parsed.rows.length ? '' : 'disabled'}>Add to ${esc(warehouseName(whSel.value))} Order Sheet</button></div>`;
        sb.rpc('admin_open_sheets', { p_warehouse_id: Number(whSel.value) }).then(({ data }) => {
          const old = (data || []).filter((x) => x.open > 0), box = $('#aoOld', wrap);
          if (!old.length || !box) return;
          box.innerHTML = `<div class="note warn"><b>${old.map((x) => `${esc(x.sheet_no)} (${fmtNum(x.open)} open)`).join(', ')}</b> still ${old.length === 1 ? 'has' : 'have'} medicines not ordered yet.
            <label class="check"><input type="radio" name="aoRep" value="1" checked> Replace them with this sheet (recommended)</label>
            <label class="check"><input type="radio" name="aoRep" value="0"> Keep them — the team can still order from the older sheet</label></div>`;
        }, () => {});
        $('#aoGo', wrap).onclick = async () => {
          $('#aoGo', wrap).disabled = true;
          try {
            const rep = $('input[name=aoRep]:checked', wrap)?.value !== '0';
            const r = await sb.rpc('import_admin_order', { p_warehouse_id: Number(whSel.value), p_file: file.name, p_rows: parsed.rows, p_replace: rep }).then(check);
            wrap.remove();
            toast(`Sheet ${r.sheet_no}: ${r.lines} medicine(s) added${r.replaced || r.old_removed ? ` · ${(r.replaced || 0) + (r.old_removed || 0)} older open line(s) replaced` : ''}${r.new_items ? ` · ${r.new_items} new to the item master` : ''}`);
            srcFilter = ''; tagFilter = ''; distFilter = ''; sheetFilter = String(r.upload_id);
            load();
          } catch (err) { toast(err.message, 'error'); $('#aoGo', wrap).disabled = false; }
        };
      };
    }

    // ---------------- Not arrived within 24 h ----------------
    function drawLate(view) {
      if (!notArrived) { view.innerHTML = '<div class="note">Not available yet — the database update for automatic arrivals has not been run.</div>'; return; }
      const L = notArrived.lines, upto = notArrived.upto?.[whSel.value];
      const now = Date.now();
      view.innerHTML = `
        <p class="muted small">Medicines ordered more than <b>${fmtH(Number(notArrived.hours))}</b> ago with nothing in the purchases yet, oldest first.
          Arrivals are worked out from the purchase report (same distributor + medicine after the order). After ${notArrived.days} days with nothing, a medicine is marked bounced.
          <br><b>Based on purchases uploaded up to ${upto ? fmtDateTime(upto) : '— (no purchases uploaded)'}</b> — anything that came in after that still shows here until the next purchase upload.</p>
        <div class="row"><button class="btn ghost small" id="ldl">Download Excel</button></div>
        ${L.length ? `<div class="scroll"><table class="tbl">
          <tr><th>Medicine</th><th class="num">Qty</th><th>Distributor</th><th>PO No.</th><th>Ordered by</th><th>Ordered</th><th>Expected</th><th class="num">Waiting</th></tr>
          ${L.map((x) => `<tr class="${(now - Date.parse(x.placed)) / 3600000 > 48 ? 'bounced-row' : ''}"><td><b>${hl(x.item_id, x.name)}</b> <span class="muted">${esc(x.pack)}</span></td>
            <td class="num">${fmtNum(x.qty, 2)}</td><td>${esc(x.dist || '')}</td><td>${esc(x.no || '')}</td><td>${esc(x.by || '')}</td>
            <td class="nowrap">${fmtDateTime(x.placed)}</td><td class="nowrap">${x.expected ? fmtDateTime(x.expected) : '—'}</td>
            <td class="num"><b>${fmtH((now - Date.parse(x.placed)) / 3600000)}</b></td></tr>`).join('')}
        </table></div>` : '<p class="muted">Everything ordered more than 24 h ago has arrived (as far as the uploaded purchases show). 👍</p>'}`;
      $('#ldl', view).onclick = () => downloadExcel(`Not arrived ${warehouseName(whSel.value)} ${todayISO()}.xlsx`, {
        'Not arrived': L.map((x) => ({ 'Medicine Name': x.name, 'Pack Size': x.pack, Qty: Number(x.qty), Distributor: x.dist || '', 'PO No.': x.no || '',
          'Ordered by': x.by || '', Ordered: fmtDateTime(x.placed), Expected: x.expected ? fmtDateTime(x.expected) : '',
          'Waiting (h)': +((now - Date.parse(x.placed)) / 3600000).toFixed(1) })) });
    }

    // ---------------- Short in market ----------------
    // Only after checking BOTH Pharmarack and Retailer Shakti
    function markShort(r) {
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.innerHTML = `<form class="modal"><h3>Short in market — ${esc(r.name)} <span class="muted">${esc(r.pack_size || '')}</span></h3>
        <p>Before marking it short, check <b>both</b>:</p>
        <label class="switch"><input type="checkbox" name="ph"> Checked on <b>Pharmarack</b> — not available</label>
        <label class="switch"><input type="checkbox" name="rs"> Checked on <b>Retailer Shakti</b> — not available</label>
        <label class="field"><span>Note (optional)</span><input name="note" placeholder="e.g. company stock out till 30 Nov" autocomplete="off"></label>
        <p class="muted small">It stays on the Order Sheet (unticked) with your name, so it is checked again tomorrow. Admin or Manager may mark it found.</p>
        <div class="modal-actions"><button type="button" class="btn ghost" data-a="no">Cancel</button><button class="btn primary" disabled>Mark short in market</button></div></form>`;
      document.body.appendChild(wrap);
      const f = $('form', wrap), go = $('button.primary', f);
      const upd = () => { go.disabled = !(f.ph.checked && f.rs.checked); };
      f.ph.onchange = upd; f.rs.onchange = upd;
      $('[data-a="no"]', f).onclick = () => wrap.remove();
      f.onsubmit = async (e) => {
        e.preventDefault();
        try {
          await sb.rpc('mark_short', { p_warehouse_id: Number(whSel.value), p_item_id: r.item_id, p_pharmarack: f.ph.checked, p_rs: f.rs.checked, p_note: f.note.value }).then(check);
          wrap.remove(); toast(`${r.name} marked short in market`);
          userTicked.delete(r.item_id); unticked.add(r.item_id);
          load();
        } catch (err) { toast(err.message, 'error'); }
      };
    }

    function drawShort(view) {
      const canFind = isRole('admin', 'manager');
      const st = { short: '<span class="pill warn">Short</span>', found: '<span class="pill done">Found — order it</span>', ordered: '<span class="pill">Ordered</span>' };
      view.innerHTML = `
        <p class="muted small">Medicines marked "short in market" in the last 14 days (after checking Pharmarack and Retailer Shakti).
          ${canFind ? 'If you find one available, click <b>Found — order it</b>: it goes back on the Order Sheet, ticked, with a note to the team.' : ''}
          A medicine leaves this list once it is ordered again.</p>
        <div class="row"><button class="btn ghost small" id="sdl">Download Excel</button></div>
        ${shortList.length ? `<div class="scroll"><table class="tbl">
          <tr><th>Medicine</th><th>Group</th><th class="num">Sold 30d</th><th>Last marked short</th><th class="num">Days</th><th>Note</th><th>Status</th>${canFind ? '<th></th>' : ''}</tr>
          ${shortList.map((x) => `<tr data-id="${x.item_id}" class="${x.status === 'ordered' ? 'off' : ''}">
            <td><b>${hl(x.item_id, x.name)}</b> <span class="muted">${esc(x.pack)}</span></td><td>${esc(x.grp || '')}</td><td class="num">${fmtNum(x.qty_30, 2)}</td>
            <td class="nowrap">${fmtDateTime(x.last_mark)}<div class="small muted">${esc(x.marked_by || x.by || '')}</div></td>
            <td class="num">${x.days > 1 ? `<b class="bounce-text">${x.days}</b>` : x.days}</td><td class="small">${esc(x.note || '')}</td>
            <td>${st[x.status]}${x.status === 'found' ? `<div class="small">${esc(x.found_by || '')}</div>` : x.status === 'ordered' ? `<div class="small muted">${fmtDateTime(x.ordered_at)}</div>` : ''}</td>
            ${canFind ? `<td>${x.status === 'short' ? '<button class="btn small sfound">Found — order it</button>' : ''}</td>` : ''}</tr>`).join('')}
        </table></div>` : '<p class="muted">Nothing marked short in market in the last 14 days.</p>'}`;
      $('#sdl', view).onclick = () => downloadExcel(`Short in market ${warehouseName(whSel.value)} ${todayISO()}.xlsx`, {
        Short: shortList.map((x) => ({ 'Medicine Name': x.name, 'Pack Size': x.pack, Group: x.grp || '', 'Sold 30d': Number(x.qty_30 || 0),
          'Last marked short': fmtDateTime(x.last_mark), 'Marked by': x.marked_by || x.by || '', Days: x.days, Note: x.note || '',
          Status: { short: 'Short', found: 'Found — order it', ordered: 'Ordered' }[x.status], 'Found by': x.found_by || '',
          Ordered: x.ordered_at ? fmtDateTime(x.ordered_at) : '' })) });
      $$('button.sfound', view).forEach((b) => (b.onclick = async () => {
        const x = shortList.find((y) => y.item_id === Number(b.closest('tr').dataset.id));
        const note = await promptBox({ title: `Found — ${x.name}`, label: 'Where is it available? (shown to the team)', value: 'Available on Retailer Shakti', ok: 'Save' });
        if (note === null || note === undefined) return;
        try {
          await sb.rpc('mark_found', { p_warehouse_id: Number(whSel.value), p_item_id: x.item_id, p_note: note }).then(check);
          toast('Marked found — it is back on the Order Sheet');
          unticked.delete(x.item_id);
          await load(); tab = 'short'; draw();
        } catch (e) { toast(e.message, 'error'); }
      }));
    }

    // ---------------- Orders placed ----------------
    async function drawHistory(view) {
      view.innerHTML = '<div class="loading">Loading…</div>';
      const H = drawHistory.f || (drawHistory.f = { from: isoDaysAgo(14), to: todayISO(), status: 'all', dist: '', by: '', q: '' });
      const [orders, dl, people] = await Promise.all([
        sb.from('orders').select('*').eq('warehouse_id', Number(whSel.value))
          .gte('placed_at', `${H.from}T00:00:00+05:30`).lte('placed_at', `${H.to}T23:59:59+05:30`)
          .order('placed_at', { ascending: false }).limit(1000).then(check),
        sb.from('distributors').select('id, name, merged_into').order('name').then(check).then((r) => r.filter((d) => !d.merged_into)),
        isRole('admin') ? sb.from('profiles').select('user_id, full_name').then(check) : Promise.resolve([]),
      ]);
      // bounced lines per order, for the status and the bounce report
      const ids = orders.map((o) => o.id);
      const lines = ids.length ? await fetchLines(ids) : [];
      const byOrder = new Map();
      lines.forEach((l) => { if (!byOrder.has(l.order_id)) byOrder.set(l.order_id, []); byOrder.get(l.order_id).push(l); });
      const bouncedLines = (o) => (byOrder.get(o.id) || []).filter((l) => l.bounced);

      const dn = Object.fromEntries(dl.map((d) => [d.id, d.name]));
      const pn = Object.fromEntries(people.map((p) => [p.user_id, p.full_name]));
      const nameOf = (o) => pn[o.placed_by] || (o.placed_by === state.profile.user_id ? state.profile.full_name : '');
      const hrs = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600000;
      const clock = (iso) => fmtDateTime(iso);
      const status = (o) => o.cancelled_at ? '<span class="pill failed">Cancelled</span>'
        : o.received_at ? `<span class="pill done">${(byOrder.get(o.id) || []).length && bouncedLines(o).length === (byOrder.get(o.id) || []).length && !(byOrder.get(o.id) || []).some((l) => +l.arrived_qty > 0 || +l.supplied_qty > 0) ? 'Bounced — nothing arrived' : bouncedLines(o).length ? 'Part received' : 'Received'}</span>${o.received_source === 'purchase upload' ? '<div class="small muted">bill no. matched in purchase upload</div>' : o.received_source === 'auto' ? '<div class="small muted">matched from purchases</div>' : ''}
            ${o.arrived_at ? `<div class="small">Arrived ${clock(o.arrived_at)} · TAT ${fmtH(Math.max(0, hrs(o.placed_at, o.arrived_at)))}${o.expected_at && Date.parse(o.arrived_at) > Date.parse(o.expected_at) ? ` <span class="bounce-text">(late ${fmtH(hrs(o.expected_at, o.arrived_at))})</span>` : ''}</div>` : o.received_source === 'auto' ? '' : '<div class="small muted">no arrival time</div>'}`
        : `<span class="pill running">On order</span>${(() => { const ls = byOrder.get(o.id) || []; const got = ls.filter((l) => l.recv_at || Number(l.arrived_qty) > 0).length;
            return got ? `<div class="small">${got} of ${ls.length} medicine(s) arrived</div>` : ''; })()}${o.expected_at ? (Date.parse(o.expected_at) < Date.now()
            ? `<div class="small bounce-text"><b>Expected ${clock(o.expected_at)} · ${fmtH(hrs(o.expected_at, new Date().toISOString()))} late</b></div>`
            : `<div class="small muted">Expected ${clock(o.expected_at)}</div>`) : ''}`;
      const refs = (o) => o.invoice_no ? `<b>Inv ${esc(o.invoice_no)}</b><div class="small muted">${fmtDate(o.invoice_date)}${o.challan_no ? ` · Challan ${esc(o.challan_no)}` : ''}${o.invoice_auto ? ' · from purchase bill' : ''}</div>`
        : o.challan_no ? `Challan ${esc(o.challan_no)}<div class="small warn-text">Invoice pending</div>` : '<span class="small warn-text">No invoice / challan yet</span>';
      const canRefs = isRole('admin', 'purchase');
      const byIds = [...new Set(orders.map((o) => o.placed_by))];

      view.innerHTML = `
        <div class="filters">
          <input type="search" id="hq" placeholder="PO No. / invoice / challan…" value="${esc(H.q)}">
          <select id="hs">
            ${[['all', 'All statuses'], ['open', 'On order'], ['received', 'Received'], ['cancelled', 'Cancelled'], ['pending', 'Invoice pending'], ['bounce', 'Has bounces']]
              .map(([v, l]) => `<option value="${v}" ${H.status === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <select id="hd"><option value="">All distributors</option>${dl.map((d) => `<option value="${d.id}" ${String(H.dist) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
          <select id="hm"><option value="">Any way placed</option>${[...METHODS, ['none', 'Not recorded']].map(([v, l]) => `<option value="${v}" ${H.m === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <select id="hb"><option value="">Placed by anyone</option>${byIds.map((u) => `<option value="${u}" ${H.by === u ? 'selected' : ''}>${esc(pn[u] || (u === state.profile.user_id ? state.profile.full_name : 'Team member'))}</option>`).join('')}</select>
          <label class="small">From <input type="date" id="hf" value="${H.from}"></label>
          <label class="small">To <input type="date" id="ht" value="${H.to}"></label>
          <button class="btn ghost small" id="brep">Bounce report</button>
          <button class="btn ghost small" id="hxl">Download Excel</button>
        </div>
        <p class="muted small">Orders count as "on order" for ${cfg.order_open_days || 2} day(s), or until received.</p>
        <div id="hl"></div><div id="lines"></div>`;

      const shown = () => orders.filter((o) => {
        const q = H.q.trim().toLowerCase();
        if (q && ![o.order_no, o.invoice_no, o.challan_no].some((x) => (x || '').toLowerCase().includes(q))) return false;
        if (H.dist && String(o.distributor_id) !== String(H.dist)) return false;
        if (H.by && o.placed_by !== H.by) return false;
        if (H.m && (H.m === 'none' ? !!o.method : o.method !== H.m)) return false;
        switch (H.status) {
          case 'open': return !o.cancelled_at && !o.received_at;
          case 'received': return !!o.received_at && !o.cancelled_at;
          case 'cancelled': return !!o.cancelled_at;
          case 'pending': return !o.cancelled_at && !o.invoice_no;
          case 'bounce': return bouncedLines(o).length > 0;
          default: return true;
        }
      });
      const paint = () => {
        const list = shown();
        $('#hl', view).innerHTML = list.length ? `<div class="scroll"><table class="tbl">
          <tr><th>PO No.</th><th>Placed</th><th>By</th><th>Distributor</th><th class="num">Medicines</th><th class="num">Strips</th><th>Challan / Invoice</th><th>Status</th><th></th></tr>
          ${list.map((o) => {
            const bl = bouncedLines(o);
            return `<tr data-id="${o.id}"><td class="nowrap"><b>${esc(o.order_no || '')}</b>${o.note ? `<div class="small muted">${esc(o.note)}</div>` : ''}</td>
            <td class="nowrap">${fmtDateTime(o.placed_at)}</td><td>${esc(nameOf(o))}</td><td><b>${esc(dn[o.distributor_id] || '—')}</b>${o.method ? `<div class="small muted">via ${esc(methodLabel(o))}</div>` : ''}</td>
            <td class="num">${fmtNum(o.lines)}</td><td class="num">${fmtNum(o.total_qty, 2)}</td><td>${refs(o)}</td>
            <td>${status(o)}${bl.length ? `<div class="small bounce-text">${bl.length} bounced</div>` : ''}</td>
            <td class="nowrap"><button class="btn ghost small view">Lines</button>
            ${canRefs && !o.cancelled_at ? `<button class="btn ghost small refs">${o.invoice_no || o.challan_no ? 'Edit invoice' : 'Add challan / invoice'}</button>` : ''}
            ${!o.cancelled_at ? `<button class="btn ghost small recv">${o.received_at ? 'Edit received' : 'Receive'}</button>` : ''}
            ${!o.cancelled_at && !o.received_at ? '<button class="btn ghost small canc">Cancel</button>' : ''}</td></tr>`;
          }).join('')}
          </table></div><p class="muted small">${fmtNum(list.length)} order(s)</p>` : '<p class="muted">No orders match.</p>';
        wire();
      };
      const reload = () => drawHistory(view);
      $('#hq', view).oninput = (e) => { H.q = e.target.value; paint(); };
      $('#hs', view).onchange = (e) => { H.status = e.target.value; paint(); };
      $('#hd', view).onchange = (e) => { H.dist = e.target.value; paint(); };
      $('#hb', view).onchange = (e) => { H.by = e.target.value; paint(); };
      $('#hm', view).onchange = (e) => { H.m = e.target.value; paint(); };
      $('#hf', view).onchange = (e) => { H.from = e.target.value || isoDaysAgo(14); reload(); };
      $('#ht', view).onchange = (e) => { H.to = e.target.value || todayISO(); reload(); };
      $('#brep', view).onclick = () => bounceReport();
      // every order shown (with the filters) + every medicine line
      $('#hxl', view).onclick = () => {
        const list = shown(); if (!list.length) return toast('No orders to download', 'error');
        const st = (o) => (o.cancelled_at ? 'Cancelled' : o.received_at ? 'Received' : 'On order');
        const oById = new Map(list.map((o) => [o.id, o]));
        downloadExcel(`Orders placed ${warehouseName(whSel.value)} ${H.from} to ${H.to}.xlsx`, {
          Orders: list.map((o) => ({ 'PO No.': o.order_no || '', Placed: fmtDateTime(o.placed_at), By: nameOf(o), Distributor: dn[o.distributor_id] || '',
            'How placed': o.method ? methodLabel(o) : '', Medicines: Number(o.lines) || 0, Strips: Number(o.total_qty) || 0, 'Same / next day': o.eta === 'same' ? 'Same day' : o.eta === 'next' ? 'Next day' : '',
            Expected: o.expected_at ? fmtDateTime(o.expected_at) : '', Status: st(o), Received: o.received_at ? fmtDateTime(o.received_at) : '', Arrived: o.arrived_at ? fmtDateTime(o.arrived_at) : '',
            Invoice: o.invoice_no || '', Challan: o.challan_no || '', 'Sheet no': o.sheet_nos || '', Note: o.note || '' })),
          Medicines: lines.filter((l) => oById.has(l.order_id)).map((l) => { const o = oById.get(l.order_id);
            return { 'PO No.': o.order_no || '', Placed: fmtDateTime(o.placed_at), By: nameOf(o), Distributor: dn[o.distributor_id] || '', Medicine: l.name, Pack: l.pack_size,
              'Needed (suggested)': l.suggested_qty == null ? '' : Number(l.suggested_qty), Ordered: Number(l.qty), 'Less — why': l.less_reason === 'dist_short' ? 'Distributor had less' : l.less_reason === 'need_less' ? 'Need only this' : '',
              Supplied: l.supplied_qty == null ? '' : Number(l.supplied_qty), Bounced: l.bounced ? 'Yes' : '', Arrived: l.arrived_qty == null ? '' : Number(l.arrived_qty),
              'Arrived at': l.arrived_at ? fmtDateTime(l.arrived_at) : '', 'Sheet no': l.sheet_no || '', Status: st(o) }; }),
        });
      };

      const orderOf = (b) => orders.find((x) => String(x.id) === b.closest('tr').dataset.id);
      function wire() {
        $$('button.view', view).forEach((b) => (b.onclick = () => showLines(orderOf(b))));
        $$('button.refs', view).forEach((b) => (b.onclick = () => editRefs(orderOf(b))));
        $$('button.recv', view).forEach((b) => (b.onclick = () => receive(orderOf(b))));
        $$('button.canc', view).forEach((b) => (b.onclick = async () => {
          if (!(await confirmBox({ title: 'Cancel this order?', html: '<p>Its medicines will no longer count as on order.</p>', ok: 'Cancel order', cancel: 'Keep', danger: true }))) return;
          await sb.rpc('set_order_status', { p_order_id: Number(b.closest('tr').dataset.id), p_status: 'cancelled' }).then(check);
          toast('Order cancelled'); afterChange();
        }));
      }
      const afterChange = () => load().then(() => { tab = 'history'; draw(); });

      const titleOf = (o) => `Order ${o.order_no || ''} — ${warehouseName(whSel.value)} — ${fmtDateTime(o.placed_at)} — ${dn[o.distributor_id] || ''}${o.invoice_no ? ` — Invoice ${o.invoice_no}` : o.challan_no ? ` — Challan ${o.challan_no}` : ''}`;
      async function showLines(o) {
        const ls = byOrder.get(o.id) || [];
        const levels = await groupsFor(ls.map((l) => l.item_id));
        let g = '';
        const paintLines = () => {
          const sl = ls.filter((l) => !g || grpKey(levels[l.item_id] || '') === g);
          $('#ltab', view).innerHTML = `<tr><th>Medicine</th><th>Pack</th><th>Group</th><th class="num">Ordered</th><th class="num">Supplied</th><th class="num">Suggested</th></tr>
            ${sl.map((l) => `<tr class="${l.bounced ? 'bounced-row' : ''}"><td>${hl(l.item_id, l.name)}</td><td>${esc(l.pack_size)}</td><td>${esc(levels[l.item_id] || '')}</td>
              <td class="num">${fmtNum(l.qty, 2)}</td><td class="num">${l.supplied_qty == null ? (Number(l.arrived_qty) ? fmtNum(l.arrived_qty, 2) : '<span class="muted">waiting</span>') : fmtNum(l.supplied_qty, 2)}${l.bounced ? ' <span class="pill failed">bounced</span>' : ''}
                ${Number(l.arrived_qty) > Number(l.qty) ? `<div class="small">+${fmtNum(l.arrived_qty - l.qty, 2)} extra</div>` : ''}
                ${l.arrived_at ? `<div class="small muted">arrived ${fmtDateTime(l.arrived_at)} · ${fmtH(Math.max(0, (Date.parse(l.arrived_at) - Date.parse(o.placed_at)) / 3600000))}</div>` : ''}
                ${l.other_dist_id ? `<div class="small">bought from ${esc(dn[l.other_dist_id] || 'another distributor')}</div>` : ''}</td>
              <td class="num">${fmtNum(l.suggested_qty, 2)}</td></tr>`).join('')}`;
        };
        const gs = [...new Set(ls.map((l) => grpKey(levels[l.item_id] || '')))];
        $('#lines', view).innerHTML = `<h3>${esc(titleOf(o))}</h3>
          <div class="row"><select id="lg"><option value="">All groups</option>${gs.map((x) => `<option>${esc(x)}</option>`).join('')}</select>
          <button class="btn ghost small" id="dlo">Download Excel</button></div><table class="tbl compact" id="ltab"></table>`;
        $('#lg', view).onchange = (e) => { g = e.target.value; paintLines(); };
        $('#dlo', view).onclick = () => downloadExcel(fileName(o.order_no, dn[o.distributor_id]),
          { Order: [[titleOf(o)], [], ['Medicine Name', 'Pack Size', 'Qty (strips)', 'Supplied'], ...ls.map((l) => [l.name, l.pack_size, Number(l.qty), l.supplied_qty == null ? '' : Number(l.supplied_qty)])] });
        paintLines();
        $('#lines', view).scrollIntoView({ behavior: 'smooth' });
      }

      // Receive: supplied quantity per line; 0 = bounced
      function receive(o) {
        const ls = byOrder.get(o.id) || [];
        const wrap = document.createElement('div');
        wrap.className = 'modal-wrap';
        wrap.innerHTML = `<form class="modal wide"><h3>Receive ${esc(o.order_no || '')} — ${esc(dn[o.distributor_id] || '')}</h3>
          <p class="muted small">Change <b>Supplied</b> for anything that didn't come in full. Tick <b>Bounced</b> if it didn't come at all.
            Bounced medicines go straight back on the Order Sheet so you can order them from another distributor.</p>
          <div class="scroll modal-scroll"><table class="tbl compact"><tr><th>Medicine</th><th class="num">Ordered</th><th class="num">Supplied</th><th>Bounced</th></tr>
          ${ls.map((l) => `<tr data-i="${l.item_id}"><td>${esc(l.name)} <span class="muted">${esc(l.pack_size)}</span></td><td class="num">${fmtNum(l.qty, 2)}</td>
            <td class="num"><input type="number" class="sup" min="0" max="${l.qty}" step="any" value="${l.supplied_qty == null ? Number(l.qty) : Number(l.supplied_qty)}"></td>
            <td><input type="checkbox" class="bnc" ${l.supplied_qty != null && Number(l.supplied_qty) === 0 ? 'checked' : ''}></td></tr>`).join('')}</table></div>
          <label class="field inline"><span>Goods arrived at</span><input type="datetime-local" name="arr" value="${localInput(o.arrived_at || Date.now())}" max="${localInput(Date.now() + 600000)}" required></label>
          <p class="muted small">Change it if the goods came earlier than now — Turn Around Time uses this.</p>
          <div class="modal-actions"><button type="button" class="btn ghost" data-a="no">Cancel</button><button class="btn primary">Save — received</button></div></form>`;
        document.body.appendChild(wrap);
        $$('input.bnc', wrap).forEach((cb) => (cb.onchange = () => {
          const tr = cb.closest('tr'), inp = $('input.sup', tr);
          inp.value = cb.checked ? 0 : (ls.find((l) => String(l.item_id) === tr.dataset.i)?.qty || 0);
        }));
        $$('input.sup', wrap).forEach((inp) => (inp.oninput = () => { $('input.bnc', inp.closest('tr')).checked = Number(inp.value) === 0; }));
        $('[data-a="no"]', wrap).onclick = () => wrap.remove();
        $('form', wrap).onsubmit = async (e) => {
          e.preventDefault();
          const payload = $$('tr[data-i]', wrap).map((tr) => ({ item_id: Number(tr.dataset.i), supplied: Math.max(Number($('input.sup', tr).value) || 0, 0) }));
          try {
            const arr = $('form', wrap).arr.value;
            await sb.rpc('receive_order', { p_order_id: o.id, p_lines: payload, p_source: 'manual', p_arrived_at: arr ? new Date(arr).toISOString() : null }).then(check);
            const b = payload.filter((p) => p.supplied < Number(ls.find((l) => l.item_id === p.item_id)?.qty || 0)).length;
            wrap.remove(); toast(b ? `Received. ${b} line(s) bounced or short — they are back on the Order Sheet.` : 'Received');
            afterChange();
          } catch (err) { toast(err.message, 'error'); }
        };
      }

      function editRefs(o) {
        const wrap = document.createElement('div');
        wrap.className = 'modal-wrap';
        wrap.innerHTML = `<form class="modal"><h3>Challan / Invoice — ${esc(o.order_no || '')}</h3>
          <p class="muted small">${esc(dn[o.distributor_id] || '')}, ${fmtDateTime(o.placed_at)}, ${fmtNum(o.lines)} medicines. Enter the challan no. now if the invoice isn't ready; add the invoice no. later.
            When the purchase file with this bill no. is uploaded, the order is received automatically and anything missing from the bill is marked bounced.</p>
          <label class="field"><span>Challan no.</span><input name="c" value="${esc(o.challan_no || '')}" autocomplete="off"></label>
          <label class="field"><span>Invoice no.</span><input name="i" value="${esc(o.invoice_no || '')}" autocomplete="off"></label>
          <label class="field"><span>Invoice date</span><input name="d" type="date" value="${o.invoice_date || todayISO()}"></label>
          ${!o.received_at ? `<label class="field"><span>Expected delivery</span><input name="x" type="datetime-local" value="${o.expected_at ? localInput(o.expected_at) : ''}"></label>` : ''}
          <div class="modal-actions"><button type="button" class="btn ghost" data-a="no">Cancel</button><button class="btn primary">Save</button></div></form>`;
        document.body.appendChild(wrap);
        const f = $('form', wrap);
        f.c.focus();
        $('[data-a="no"]', wrap).onclick = () => wrap.remove();
        f.onsubmit = async (e) => {
          e.preventDefault();
          try {
            await sb.rpc('set_order_refs', { p_order_id: o.id, p_challan: f.c.value, p_invoice: f.i.value, p_invoice_date: f.i.value.trim() ? f.d.value : null }).then(check);
            if (f.x && f.x.value !== (o.expected_at ? localInput(o.expected_at) : '')) {
              const x = f.x.value ? new Date(f.x.value).toISOString() : null;
              await sb.rpc('set_order_expected', { p_order_id: o.id, p_expected: x }).then(check);
              o.expected_at = x;
            }
            Object.assign(o, { challan_no: f.c.value.trim() || null, invoice_no: f.i.value.trim() || null, invoice_date: f.i.value.trim() ? f.d.value : null });
            wrap.remove(); toast('Saved'); paint();
          } catch (err) { toast(err.message, 'error'); }
        };
      }

      // Bounces per distributor for the chosen dates
      function bounceReport() {
        const stats = new Map();
        for (const o of orders) {
          if (o.cancelled_at || !o.received_at) continue;
          const s = stats.get(o.distributor_id) || { orders: 0, lines: 0, strips: 0, bLines: 0, bStrips: 0 };
          const ls = byOrder.get(o.id) || [];
          s.orders++; s.lines += ls.length;
          ls.forEach((l) => { s.strips += Number(l.qty); if (l.bounced) { s.bLines++; s.bStrips += Number(l.qty) - Number(l.supplied_qty || 0); } });
          stats.set(o.distributor_id, s);
        }
        const rowsB = [...stats].map(([d, s]) => ({ d, ...s, pct: s.lines ? (100 * s.bLines) / s.lines : 0 })).sort((a, b) => b.pct - a.pct);
        $('#lines', view).innerHTML = `<h3>Bounce report — ${fmtDate(H.from)} to ${fmtDate(H.to)} (received orders)</h3>
          ${rowsB.length ? `<table class="tbl compact"><tr><th>Distributor</th><th class="num">Orders</th><th class="num">Lines</th><th class="num">Bounced lines</th><th class="num">Bounce %</th><th class="num">Strips not supplied</th></tr>
          ${rowsB.map((r) => `<tr><td>${esc(dn[r.d] || '—')}</td><td class="num">${r.orders}</td><td class="num">${r.lines}</td><td class="num">${r.bLines}</td>
            <td class="num"><b class="${r.pct >= 10 ? 'bounce-text' : ''}">${r.pct.toFixed(1)}%</b></td><td class="num">${fmtNum(r.bStrips, 2)}</td></tr>`).join('')}</table>`
          : '<p class="muted">No received orders in these dates.</p>'}`;
        $('#lines', view).scrollIntoView({ behavior: 'smooth' });
      }
      paint();
    }

    async function fetchLines(ids) {
      const out = [];
      for (let i = 0; i < ids.length; i += 150) {
        const part = await sb.from('order_lines').select('order_id, item_id, qty, suggested_qty, supplied_qty, bounced, arrived_qty, arrived_at, recv_at, other_dist_id, auto, sheet_no, less_reason').in('order_id', ids.slice(i, i + 150)).then(check);
        out.push(...part);
      }
      const itemIds = [...new Set(out.map((l) => l.item_id))];
      const names = {};
      for (let i = 0; i < itemIds.length; i += 300) {
        const it = await sb.from('items').select('id, name, pack_size').in('id', itemIds.slice(i, i + 300)).then(check);
        it.forEach((x) => (names[x.id] = x));
      }
      return out.map((l) => ({ ...l, name: names[l.item_id]?.name || '', pack_size: names[l.item_id]?.pack_size || '' }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    async function groupsFor(itemIds) {
      const g = {};
      for (let i = 0; i < itemIds.length; i += 300) {
        const lv = await sb.from('item_levels').select('item_id, grp').eq('warehouse_id', Number(whSel.value)).in('item_id', itemIds.slice(i, i + 300)).then(check);
        lv.forEach((x) => (g[x.item_id] = x.grp));
      }
      return g;
    }

    await load();
  },
};

// "GC-201126-03 M-s Jai Medical Agency.xlsx"
function fileName(no, dist) {
  return `${no || 'Order'} ${String(dist || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim()}.xlsx`;
}

// why a medicine from the stock upload is not on the Order Sheet
function reason(r) {
  if (r.disc) return 'Discontinued (Duplicate Items list) — not ordered';
  if (r.closing === null) return 'No loose-to-strip conversion — fix in Item master';
  if (!r.can_order) return r.why || 'No sales in the last year';
  if (r.open > 0 && r.closing + r.open >= r.min_stock) return `Already on order (${r.open})`;
  if (r.recv > 0 && r.counted < r.min_stock) return `Received after the stock count (+${r.recv}) — now ${r.closing} ≥ Min ${r.min_stock}`;
  return `Enough stock (${r.closing} ≥ Min ${r.min_stock})`;
}
function isoDaysAgo(n) {
  const d = new Date(Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function reasonOrder(r) {
  const t = reason(r);
  return t.startsWith('No loose') ? 0 : t.startsWith('Already') ? 1 : t.startsWith('Enough') ? 2 : 3;
}

// strip HTML for the Excel download
function plain(html) {
  const d = document.createElement('div');
  d.innerHTML = html;
  const t = d.textContent.trim();
  const n = Number(t.replace(/,/g, ''));
  return t !== '' && isFinite(n) && /^[\d,.\-]+$/.test(t) ? n : t;
}
