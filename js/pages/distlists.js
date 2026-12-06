// Distributor lists: import a distributor's stock list / product list in their own
// format, and map each of their medicines to our item once.
import { sb, check, role } from '../db.js';
import { esc, $, $$, toast, confirmBox, fmtDate, fmtDateTime, fmtNum, readExcel, downloadExcel } from '../ui.js';
import { readDistPdf } from '../pdflist.js';

const PAGE = 50;
const FILTERS = [['tomap', 'To map'], ['strong', 'Sure suggestions'], ['likely', 'Suggestions to check'], ['nosugg', 'No suggestion'],
  ['mapped', 'Mapped'], ['skip', 'Not in our list'], ['all', 'All']];

export default {
  title: 'Distributor lists',
  roles: ['admin', 'manager', 'purchase'],
  async render(el) {
    el.classList.add('wide-page');
    const isAdmin = role() === 'admin';
    const canWrite = ['admin', 'manager', 'purchase'].includes(role());
    let dists = [], status = [], parsed = null, file = null;
    const cur = { d: null, filter: 'tomap', q: '', offset: 0 };

    el.innerHTML = `
      <h1>Distributor lists</h1>
      <div class="card">
        <h3 style="margin-top:0">Lists uploaded</h3>
        <div id="st"><div class="loading">Loading…</div></div>
      </div>
      <div class="card">
        <h3 style="margin-top:0">Upload a distributor's list</h3>
        <div class="filters">
          <label class="small">Distributor <select id="dsel"><option value="">Choose…</option></select></label>
        </div>
        <label class="drop" id="drop"><input type="file" id="file" accept=".xlsx,.xls,.csv,.pdf" hidden>
          <b>Upload the list exactly as the distributor sent it (PDF or Excel)</b>
          <span class="muted">Their stock report (with quantity) or their product list / order form. Medicines already mapped are matched automatically;
            only new ones need mapping. ${isAdmin ? '' : 'A distributor\'s first list is imported by Admin.'}</span></label>
        <div id="work"></div>
      </div>
      <div class="card" id="mapcard" style="display:none">
        <div class="filters" style="justify-content:space-between">
          <h3 style="margin:0" id="maptitle"></h3>
          <div><button class="btn ghost small" id="mdl">Download Excel</button></div>
        </div>
        <p class="muted small">Left: the distributor's medicine. Right: our item. Check each suggestion and press <b>✓</b>, or <b>Search</b> our item list and pick the right one.
          <b>Not in our list</b> = we don't keep this medicine. Each medicine is mapped once; later lists use the same mapping.</p>
        <div class="tabs-inline" id="ftabs"></div>
        <div class="filters">
          <input id="mq" placeholder="Search their medicine or company" style="min-width:260px">
          <span id="bulk"></span>
        </div>
        <div id="mlist"></div>
      </div>`;

    const dsel = $('#dsel', el);

    async function loadStatus() {
      [dists, status] = await Promise.all([
        sb.from('distributors').select('id, name').order('name').then(check),
        sb.rpc('dist_list_status').then(check),
      ]);
      const has = new Set(status.map((s) => s.distributor_id));
      const keep = dsel.value;
      dsel.innerHTML = '<option value="">Choose…</option>'
        + (status.length ? `<optgroup label="Have a list">${dists.filter((d) => has.has(d.id)).map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</optgroup>` : '')
        + (isAdmin ? `<optgroup label="No list yet">${dists.filter((d) => !has.has(d.id)).map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</optgroup>` : '');
      dsel.value = keep;
      $('#st', el).innerHTML = status.length ? `<div class="scroll"><table class="tbl">
        <tr><th>Distributor</th><th>List date</th><th>Type</th><th>Uploaded</th><th class="num">Medicines</th><th class="num">Mapped</th>
          <th class="num">Not in our list</th><th class="num">To map</th><th></th></tr>
        ${status.map((s) => {
          const age = s.list_date ? Math.round((Date.now() - Date.parse(s.list_date)) / 86400000) : null;
          return `<tr><td><b>${esc(s.name)}</b></td>
            <td>${s.list_date ? `${fmtDate(s.list_date)}${age > 3 ? ` <span class="pill failed">${age} days old</span>` : ''}` : '<span class="muted">no date</span>'}</td>
            <td>${s.has_stock ? 'Stock (with qty)' : 'Product list'}</td>
            <td class="small">${fmtDateTime(s.uploaded_at)}<br><span class="muted">${esc(s.by || '')}${s.new ? ` · ${fmtNum(s.new)} new` : ''}</span></td>
            <td class="num">${fmtNum(s.total)}</td><td class="num">${fmtNum(s.mapped)}</td><td class="num">${fmtNum(s.skip)}</td>
            <td class="num">${s.to_map ? `<b class="bounce-text">${fmtNum(s.to_map)}</b>` : '<span class="up">0</span>'}</td>
            <td><button class="btn small ${s.to_map ? 'primary' : 'ghost'} open" data-d="${s.distributor_id}">${s.to_map ? 'Map medicines' : 'View'}</button></td></tr>`;
        }).join('')}</table></div>`
        : `<p class="muted">No distributor lists yet. ${isAdmin ? 'Upload the first list of a distributor below.' : 'Admin imports the first list of each distributor.'}</p>`;
      $$('#st .open', el).forEach((b) => (b.onclick = () => openMap(Number(b.dataset.d))));
    }

    // ---------------- upload ----------------
    const fileInput = $('#file', el), drop = $('#drop', el);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) handle(e.dataTransfer.files[0]); };
    fileInput.onchange = () => { if (fileInput.files[0]) handle(fileInput.files[0]); fileInput.value = ''; };

    async function handle(f) {
      const work = $('#work', el);
      if (!dsel.value) { work.innerHTML = '<div class="note error">Choose the distributor first, then upload their list.</div>'; return; }
      file = f;
      const status1 = (m) => (work.innerHTML = `<div class="loading">${esc(m)}</div>`);
      try {
        parsed = /\.pdf$/i.test(f.name) ? await readDistPdf(f, status1) : await readExcel(f, 'distlist', status1);
      } catch (e) { work.innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
      const dn = dists.find((d) => String(d.id) === dsel.value)?.name || '';
      const first = !status.some((s) => String(s.distributor_id) === dsel.value);
      const withQty = parsed.rows.filter((r) => r.q !== null).length;
      work.innerHTML = `
        <div class="kv">
          <div><span>Distributor</span><b>${esc(dn)}</b></div>
          <div><span>Medicines</span><b>${fmtNum(parsed.rows.length)}</b></div>
          <div><span>Companies</span><b>${fmtNum(parsed.companies)}</b></div>
          <div><span>Type</span><b>${parsed.hasStock ? `Stock list (${fmtNum(withQty)} with qty)` : 'Product list (no stock qty)'}</b></div>
        </div>
        <div class="filters"><label class="small">Date of the list <input type="date" id="ldate" value="${parsed.date || ''}"></label>
          <span class="small muted">${parsed.date ? 'read from the file' : 'not in the file — please fill it in'}</span></div>
        ${first ? `<div class="note">This is the first list for ${esc(dn)}. After saving, the team maps each medicine once.</div>` : ''}
        <p class="muted small">First rows as read — check that the name, pack and quantity are in the right place:</p>
        <div class="scroll"><table class="tbl"><tr><th>Company</th><th>Medicine</th><th>Pack</th><th class="num">Qty</th><th class="num">Rate</th></tr>
          ${parsed.rows.slice(0, 8).map((r) => `<tr><td class="small">${esc(r.c || '')}</td><td>${esc(r.n)}</td><td>${esc(r.p)}</td>
            <td class="num">${r.q ?? ''}</td><td class="num">${r.r ?? ''}</td></tr>`).join('')}</table></div>
        <div class="row"><button class="btn primary" id="save">Save list</button><button class="btn ghost" id="cancel">Cancel</button></div>`;
      $('#cancel', work).onclick = () => (work.innerHTML = '');
      $('#save', work).onclick = async (e) => {
        e.target.disabled = true; e.target.textContent = 'Saving…';
        try {
          const r = await sb.rpc('import_dist_list', { p_distributor_id: Number(dsel.value), p_list_date: $('#ldate', work).value || null,
            p_has_stock: parsed.hasStock, p_file: file.name, p_format: parsed.format, p_rows: parsed.rows }).then(check);
          work.innerHTML = `<div class="note ok">Saved ${fmtNum(r.rows)} medicines (${fmtNum(r.new)} new).
            ${r.to_map ? `${fmtNum(r.to_map)} still to map, ${fmtNum(r.strong)} with a sure suggestion.` : 'Everything is mapped.'}</div>`;
          await loadStatus();
          openMap(Number(dsel.value));
        } catch (err) { e.target.disabled = false; e.target.textContent = 'Save list'; toast(err.message, 'error'); }
      };
    }

    // ---------------- mapping ----------------
    function openMap(d) {
      cur.d = d; cur.offset = 0; cur.q = ''; $('#mq', el).value = '';
      const s = status.find((x) => x.distributor_id === d);
      cur.filter = s && s.to_map ? (s.strong ? 'strong' : 'tomap') : 'mapped';
      $('#mapcard', el).style.display = '';
      $('#mapcard', el).scrollIntoView({ behavior: 'smooth', block: 'start' });
      loadMap();
    }
    let qTimer = null;
    $('#mq', el).oninput = (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { cur.q = e.target.value.trim(); cur.offset = 0; loadMap(); }, 300); };

    async function loadMap() {
      const s = status.find((x) => x.distributor_id === cur.d) || {};
      $('#maptitle', el).textContent = `${s.name || ''}: ${fmtNum(s.mapped || 0)} mapped · ${fmtNum(s.skip || 0)} not in our list · ${fmtNum(s.to_map || 0)} to map`;
      const counts = { tomap: s.to_map, strong: s.strong, mapped: s.mapped, skip: s.skip, all: s.total };
      $('#ftabs', el).innerHTML = FILTERS.map(([k, l]) => `<button class="tab ${cur.filter === k ? 'on' : ''}" data-f="${k}">${l}${counts[k] != null ? ` <span class="count">${fmtNum(counts[k])}</span>` : ''}</button>`).join('');
      $$('#ftabs .tab', el).forEach((b) => (b.onclick = () => { cur.filter = b.dataset.f; cur.offset = 0; loadMap(); }));
      $('#bulk', el).innerHTML = canWrite && s.strong ? `<button class="btn small primary" id="accS">✓ Accept all ${fmtNum(s.strong)} sure suggestions</button>` : '';
      if ($('#accS', el)) $('#accS', el).onclick = async () => {
        if (!(await confirmBox({ title: 'Accept sure suggestions', html: `Map ${fmtNum(s.strong)} medicines to the suggested item? Sure = same name, strength and pack. You can still change any of them later from the Mapped tab.`, ok: 'Accept all' }))) return;
        const n = await sb.rpc('accept_dist_suggestions', { p_distributor_id: cur.d, p_level: 'strong' }).then(check);
        toast(`${fmtNum(n)} medicines mapped`); await refresh();
      };
      const box = $('#mlist', el);
      box.innerHTML = '<div class="loading">Loading…</div>';
      let page;
      try { page = await sb.rpc('dist_items_page', { p_distributor_id: cur.d, p_filter: cur.filter, p_q: cur.q || null, p_offset: cur.offset, p_limit: PAGE }).then(check); }
      catch (e) { box.innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
      if (!page.rows.length) { box.innerHTML = `<p class="muted">Nothing here${cur.q ? ' for this search' : ''}.</p>`; return; }
      const pageSugg = page.rows.filter((r) => r.sugg).map((r) => r.id);
      box.innerHTML = `
        ${canWrite && pageSugg.length && cur.filter === 'likely' ? `<p><button class="btn small ghost" id="accP">✓ Accept the ${pageSugg.length} suggestions on this page</button>
          <span class="muted small">only after checking them</span></p>` : ''}
        <div class="scroll"><table class="tbl maptbl">
          <tr><th>Their medicine</th><th>Pack</th><th class="num">Stock</th><th>Our item</th><th></th></tr>
          ${page.rows.map(rowHtml).join('')}</table></div>
        <div class="filters"><span class="muted small">${fmtNum(cur.offset + 1)}–${fmtNum(cur.offset + page.rows.length)} of ${fmtNum(page.total)}</span>
          ${cur.offset ? '<button class="btn small ghost" id="prev">← Previous</button>' : ''}
          ${cur.offset + PAGE < page.total ? '<button class="btn small ghost" id="next">Next →</button>' : ''}</div>`;
      if ($('#prev', box)) $('#prev', box).onclick = () => { cur.offset -= PAGE; loadMap(); };
      if ($('#next', box)) $('#next', box).onclick = () => { cur.offset += PAGE; loadMap(); };
      if ($('#accP', box)) $('#accP', box).onclick = async () => {
        const n = await sb.rpc('accept_dist_suggestions', { p_distributor_id: cur.d, p_level: 'all', p_ids: pageSugg }).then(check);
        toast(`${fmtNum(n)} medicines mapped`); await refresh();
      };
      $$('tr[data-id]', box).forEach((tr) => wireRow(tr, page.rows.find((r) => String(r.id) === tr.dataset.id), page.latest));
    }

    const itemTxt = (i) => `${esc(i.name)} <span class="muted">${esc(i.pack || '')}</span>`;
    function rowHtml(r) {
      let ours = '<span class="muted">—</span>';
      if (r.status === 'mapped' && r.item) ours = `<span class="up">✓</span> ${itemTxt(r.item)}<div class="small muted">by ${esc(r.by || '')}</div>`;
      else if (r.status === 'skip') ours = `<span class="muted">Not in our list</span><div class="small muted">by ${esc(r.by || '')}</div>`;
      else if (r.sugg) ours = `<span class="pill ${r.sugg.level === 'strong' ? 'done' : ''}">${r.sugg.level === 'strong' ? 'sure' : 'check'}</span> ${itemTxt(r.sugg)}`;
      const btns = !canWrite ? '' : r.status === 'new'
        ? `${r.sugg ? '<button class="btn small primary acc" title="Accept suggestion">✓</button>' : ''}<button class="btn small ghost srch">Search</button><button class="btn small ghost skip">Not in our list</button>`
        : '<button class="btn small ghost srch">Change</button><button class="btn small ghost undo">Undo</button>';
      return `<tr data-id="${r.id}"><td><b>${esc(r.name)}</b>${r.company ? `<div class="small muted">${esc(r.company)}</div>` : ''}</td>
        <td>${esc(r.pack)}</td><td class="num">${r.qty != null ? fmtNum(r.qty) : ''}${r.rate ? `<div class="small muted">₹${fmtNum(r.rate, 2)}</div>` : ''}</td>
        <td>${ours}</td><td class="nowrap">${btns}</td></tr>`;
    }

    async function map(id, itemId, skip = false) {
      await sb.rpc('map_dist_item', { p_id: id, p_item_id: itemId, p_skip: skip }).then(check);
    }
    async function refresh() { await loadStatus(); await loadMap(); }

    function wireRow(tr, r) {
      const act = async (fn) => { try { await fn(); tr.style.opacity = 0.4; await refresh(); } catch (e) { toast(e.message, 'error'); } };
      if ($('.acc', tr)) $('.acc', tr).onclick = () => act(() => map(r.id, r.sugg.id));
      if ($('.skip', tr)) $('.skip', tr).onclick = () => act(() => map(r.id, null, true));
      if ($('.undo', tr)) $('.undo', tr).onclick = () => act(() => map(r.id, null, false));
      if ($('.srch', tr)) $('.srch', tr).onclick = () => {
        const next = tr.nextElementSibling;
        if (next && next.classList.contains('srow')) { next.remove(); return; }
        const first = r.name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/);
        const guess = [first[0], (first.slice(1).find((w) => /\d/.test(w)) || '').match(/\d+(?:\.\d+)?/)?.[0] || ''].join(' ').trim();   // brand + strength: "LMWX 60MG INJ" → "LMWX 60"
        const sr = document.createElement('tr'); sr.className = 'srow';
        sr.innerHTML = `<td colspan="5"><div class="filters"><input class="sq" value="${esc(guess)}" placeholder="Type our medicine name" style="min-width:280px">
          <span class="small muted">Their medicine: <b>${esc(r.name)}</b> ${esc(r.pack)}</span></div><div class="sres"></div></td>`;
        tr.after(sr);
        const run = async () => {
          const q = $('.sq', sr).value.trim(), res = $('.sres', sr);
          if (q.length < 2) { res.innerHTML = '<p class="muted small">Type at least 2 letters.</p>'; return; }
          res.innerHTML = '<div class="loading">Searching…</div>';
          const items = await sb.rpc('search_items_map', { p_distributor_id: cur.d, p_q: q }).then(check);
          res.innerHTML = items.length ? `<table class="tbl">${items.map((i) => `<tr><td>${itemTxt(i)}${i.status !== 'active' ? ' <span class="pill">discontinued</span>' : ''}
              <div class="small muted">${esc(i.mfr || '')}</div></td>
              <td class="small">${i.bought ? '<span class="pill done">bought from this distributor</span> ' : ''}${i.last_sale ? `sold ${fmtDate(i.last_sale)}` : '<span class="muted">no sale in 6 months</span>'}</td>
              <td><button class="btn small primary pick" data-i="${i.id}">Pick</button></td></tr>`).join('')}</table>`
            : '<p class="muted small">No item found. Try fewer letters (e.g. only the brand name).</p>';
          $$('.pick', res).forEach((b) => (b.onclick = () => act(() => map(r.id, Number(b.dataset.i)))));
        };
        let t = null; $('.sq', sr).oninput = () => { clearTimeout(t); t = setTimeout(run, 300); };
        $('.sq', sr).focus(); run();
      };
    }

    $('#mdl', el).onclick = async () => {
      const s = status.find((x) => x.distributor_id === cur.d); if (!s) return;
      const all = [];
      for (let off = 0; ; off += 200) {
        const p = await sb.rpc('dist_items_page', { p_distributor_id: cur.d, p_filter: 'all', p_q: null, p_offset: off, p_limit: 200 }).then(check);
        all.push(...p.rows); if (p.rows.length < 200) break;
      }
      downloadExcel(`Mapping ${s.name}.xlsx`, { Mapping: all.map((r) => ({ Company: r.company || '', 'Their medicine': r.name, 'Their pack': r.pack,
        Stock: r.qty ?? '', Rate: r.rate ?? '', Status: r.status === 'mapped' ? 'Mapped' : r.status === 'skip' ? 'Not in our list' : 'To map',
        'Our item': r.item?.name || '', 'Our pack': r.item?.pack || '', 'Suggested': r.sugg ? `${r.sugg.name} (${r.sugg.pack})` : '', 'Mapped by': r.by || '' })) });
    };

    await loadStatus();
  },
};
