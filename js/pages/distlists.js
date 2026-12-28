// Distributor lists: import a distributor's stock list / product list in their own
// format, and map each of their medicines to our item once.
import { sb, check, role } from '../db.js';
import { esc, $, $$, toast, confirmBox, promptBox, fmtDate, fmtDateTime, fmtNum, readExcel, downloadExcel } from '../ui.js';
import { readDistPdf } from '../pdflist.js';
import { drawDistSettings } from './distsettings.js';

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
    let dists = [], status = [], parsed = null, file = null, hasList = new Set();
    const cur = { d: null, filter: 'tomap', q: '', offset: 0 };

    el.innerHTML = `
      <h1>Distributor lists</h1>
      <div class="card">
        <h3 style="margin-top:0">Distributors — discount, priority, pause</h3>
        <div id="dset"></div>
      </div>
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
      ${isAdmin ? `<div class="card">
        <h3 style="margin-top:0">Import a ready-made mapping (Admin)</h3>
        <label class="drop" id="mdrop"><input type="file" id="mfile" accept=".xlsx,.xls" hidden>
          <b>Upload the mapping Excel</b>
          <span class="muted">One sheet per pairing: Rio ↔ eVital (Rio Catalog ID, Rio name and pack, eVital name and pack), and eVital ↔ a distributor
            (eVital name and pack, their name and pack). Medicines the team already mapped are not changed; a pair whose pack differs becomes a suggestion to check.</span></label>
        <div id="mwork"></div>
      </div>` : ''}
      ${isAdmin ? `<div class="card" id="mergecard">
        <h3 style="margin-top:0">Merge distributors (Admin)</h3>
        <p class="muted small">When one distributor appears under two names — e.g. orders to <b>Retailer Shakti</b> but bills from <b>SASTASUNDAR HEALTHBUDDY LIMITED</b>,
          or two spellings of the same name — join them. All orders, purchase bills, returns, Admin sheet lines and lists move to the name you keep,
          and later files that still use the old name go to the kept one automatically. This cannot be undone.</p>
        <div id="mgsugg"></div>
        <div class="filters">
          <label class="small">Keep <select id="mkeep"><option value="">Choose…</option></select></label>
          <label class="small">Merge into it <select id="mmerge"><option value="">Choose…</option></select></label>
          <button class="btn primary" id="mgo2">Check and merge…</button>
        </div>
        <details id="mgall"><summary>All distributors and how much each is used</summary><div id="mgtab"><div class="loading">Loading…</div></div></details>
      </div>` : ''}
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
    drawDistSettings($('#dset', el), { isAdmin });

    async function loadStatus() {
      [dists, status] = await Promise.all([
        sb.from('distributors').select('id, name, merged_into').order('name').then(check).then((r) => r.filter((d) => !d.merged_into)),
        sb.rpc('dist_list_status').then(check),
      ]);
      const has = new Set(status.filter((s) => s.uploaded_at).map((s) => s.distributor_id));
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
          if (!s.uploaded_at) return `<tr><td><b>${esc(s.name)}</b></td><td colspan="7" class="muted">Mapping file ready (${fmtNum(s.file_map)} medicines) — will be applied to their first list</td><td></td></tr>`;
          return `<tr><td><b>${esc(s.name)}</b>${s.file_map ? `<div class="small muted">mapping file: ${fmtNum(s.file_map)}</div>` : ''}</td>
            <td>${s.list_date ? `${fmtDate(s.list_date)}${age > 3 ? ` <span class="pill failed">${age} days old</span>` : ''}` : '<span class="muted">no date</span>'}</td>
            <td>${s.has_stock ? 'Stock (with qty)' : 'Product list'}</td>
            <td class="small">${fmtDateTime(s.uploaded_at)}<br><span class="muted">${esc(s.by || '')}${s.new ? ` · ${fmtNum(s.new)} new` : ''}</span></td>
            <td class="num">${fmtNum(s.total)}</td><td class="num">${fmtNum(s.mapped)}</td><td class="num">${fmtNum(s.skip)}</td>
            <td class="num">${s.to_map ? `<b class="bounce-text">${fmtNum(s.to_map)}</b>` : '<span class="up">0</span>'}</td>
            <td><button class="btn small ${s.to_map ? 'primary' : 'ghost'} open" data-d="${s.distributor_id}">${s.to_map ? 'Map medicines' : 'View'}</button></td></tr>`;
        }).join('')}</table></div>`
        : `<p class="muted">No distributor lists yet. ${isAdmin ? 'Upload the first list of a distributor below.' : 'Admin imports the first list of each distributor.'}</p>`;
      $$('#st .open', el).forEach((b) => (b.onclick = () => openMap(Number(b.dataset.d))));
      hasList = new Set(status.filter((x) => x.uploaded_at).map((x) => x.distributor_id));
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
      const first = !hasList.has(Number(dsel.value));
      const withQty = parsed.rows.filter((r) => r.q !== null).length;
      work.innerHTML = `
        <div class="kv">
          <div><span>Distributor</span><b>${esc(dn)}</b></div>
          <div><span>Medicines</span><b>${fmtNum(parsed.rows.length)}</b></div>
          <div><span>Companies</span><b>${fmtNum(parsed.companies)}</b></div>
          <div><span>Type</span><b>${parsed.hasStock ? `Stock list (${fmtNum(withQty)} with qty)` : 'Product list (no stock qty)'}</b></div>
          ${parsed.hasScheme ? `<div><span>Schemes</span><b>${fmtNum(parsed.rows.filter((x) => x.s).length)}</b></div>` : ''}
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
          // big lists (Neelkanth ~48,000) go in parts, then the app matches new medicines in small batches
          const PART = 8000, did = Number(dsel.value), N = parsed.rows.length;
          let r = null, saved = 0, fresh = 0;
          for (let i = 0; i < N; i += PART) {
            e.target.textContent = `Saving… ${fmtNum(Math.min(i + PART, N))} of ${fmtNum(N)}`;
            r = await sb.rpc('import_dist_list', { p_distributor_id: did, p_list_date: $('#ldate', work).value || null,
              p_has_stock: parsed.hasStock, p_file: file.name, p_format: parsed.format, p_rows: parsed.rows.slice(i, i + PART), p_upload_id: r?.upload_id ?? null }).then(check);
            saved += r.rows; fresh += r.new;
          }
          let s = await sb.rpc('dist_suggest_next', { p_distributor_id: did }).then(check);
          while (s.left > 0) {
            e.target.textContent = `Matching new medicines to our items… ${fmtNum(s.left)} left`;
            s = await sb.rpc('dist_suggest_next', { p_distributor_id: did }).then(check);
          }
          work.innerHTML = `<div class="note ok">Saved ${fmtNum(saved)} medicines (${fmtNum(fresh)} new).
            ${s.to_map ? `${fmtNum(s.to_map)} still to map, ${fmtNum(s.strong)} with a sure suggestion.` : 'Everything is mapped.'}</div>`;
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

    const itemTxt = (i) => `${esc(i.name)} <span class="muted">${esc(i.pack || '')}</span>${i.evital ? `<div class="small muted">eVital: ${esc(i.evital)}</div>` : ''}`;
    function rowHtml(r) {
      let ours = '<span class="muted">—</span>';
      if (r.status === 'mapped' && r.item) ours = `<span class="up">✓</span> ${itemTxt(r.item)}${(r.also || []).map((a) => `<div class="small">+ also ${esc(a.name)} <span class="muted">${esc(a.pack)}</span></div>`).join('')}<div class="small muted">by ${esc(r.by || '')}</div>`;
      else if (r.status === 'skip') ours = `<span class="muted">Not in our list</span><div class="small muted">by ${esc(r.by || '')}</div>`;
      else if (r.sugg) ours = `<span class="pill ${r.sugg.level === 'strong' ? 'done' : ''}">${r.sugg.level === 'strong' ? 'sure' : r.sugg.file ? 'check: mapping file, pack differs' : 'check'}</span> ${itemTxt(r.sugg)}`;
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
              <div class="small muted">${i.evital ? `eVital: ${esc(i.evital)} · ` : ''}${esc(i.mfr || '')}</div></td>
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

    // ---------------- ready-made mapping file (Admin) ----------------
    if (isAdmin) {
      const mdrop = $('#mdrop', el), mfile = $('#mfile', el), mwork = $('#mwork', el);
      mdrop.ondragover = (e) => { e.preventDefault(); mdrop.classList.add('over'); };
      mdrop.ondragleave = () => mdrop.classList.remove('over');
      mdrop.ondrop = (e) => { e.preventDefault(); mdrop.classList.remove('over'); if (e.dataTransfer.files[0]) mapFile(e.dataTransfer.files[0]); };
      mfile.onchange = () => { if (mfile.files[0]) mapFile(mfile.files[0]); mfile.value = ''; };
      // "Aadhikant" = "Aadikanth": compare words without h and doubled letters
      const skel = (w) => w.replace(/h/g, '').replace(/(.)\1+/g, '$1');
      const words = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
        .filter((w) => w.length > 2 && !['pvt', 'ltd', 'private', 'limited', 'pharma', 'pharmaceuticals', 'the', 'and', 'mapping', 'mapped', 'evital', 'health', 'solutions', 'medical', 'agency', 'distributors'].includes(w)).map(skel);
      const guess = (their) => {
        const tw = words(their); if (!tw.length) return '';
        let best = null, score = 0;
        for (const d of dists) {
          const dw = words(d.name);
          const sc = tw.filter((w) => dw.some((x) => x === w || (w.length >= 4 && x.length >= 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5)))))).length;
          if (sc > score) { score = sc; best = d; }
        }
        return best ? String(best.id) : '';
      };
      async function mapFile(f) {
        mwork.innerHTML = '<div class="loading">Reading…</div>';
        let sheets;
        try { sheets = (await readExcel(f, 'mapfile', (m) => (mwork.innerHTML = `<div class="loading">${esc(m)}</div>`))).sheets; }
        catch (e) { mwork.innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
        const opts = (sel) => `<option value="">Skip this sheet</option><option value="new">+ New distributor…</option>${dists.map((d) => `<option value="${d.id}" ${String(d.id) === sel ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}`;
        mwork.innerHTML = `<div class="scroll"><table class="tbl" id="mtab"><tr><th>Sheet</th><th class="num">Rows</th><th>What it does</th><th>Result</th></tr>
          ${sheets.map((sh, i) => `<tr data-i="${i}"><td><b>${esc(sh.sheet)}</b></td><td class="num">${fmtNum(sh.rows.length)}</td>
            <td>${sh.type === 'rio' ? 'Rio ↔ eVital: links Rio Catalog IDs to our items and shows Rio names'
              : sh.type === 'dist' ? `eVital ↔ distributor: <select class="dsel2">${opts(guess(sh.their))}</select>`
              : '<span class="muted">Columns not recognised — skipped</span>'}</td><td class="res small"></td></tr>`).join('')}</table></div>
          <div class="row"><button class="btn primary" id="mgo">Import</button><button class="btn ghost" id="mcancel">Cancel</button></div>`;
        $$('#mtab .dsel2', mwork).forEach((s2) => (s2.onchange = async () => {
          if (s2.value !== 'new') return;
          const name = await promptBox({ title: 'New distributor', label: 'Name as on their bills', ok: 'Add' });
          if (!name || !name.trim()) { s2.value = ''; return; }
          try {
            const [d] = await sb.from('distributors').insert({ name: name.trim() }).select().then(check);
            dists.push(d); dists.sort((a, b) => a.name.localeCompare(b.name));
            $$('#mtab .dsel2', mwork).forEach((x) => { const v = x === s2 ? String(d.id) : x.value; x.innerHTML = opts(v); x.value = v; });
          } catch (e) { toast(e.message, 'error'); s2.value = ''; }
        }));
        $('#mcancel', mwork).onclick = () => (mwork.innerHTML = '');
        $('#mgo', mwork).onclick = async (e) => {
          e.target.disabled = true;
          const missing = [];
          for (const tr of $$('#mtab tr[data-i]', mwork)) {
            const sh = sheets[Number(tr.dataset.i)], res = $('.res', tr);
            try {
              if (sh.type === 'rio') {
                let matched = 0, linked = 0;
                for (let i = 0; i < sh.rows.length; i += 3000) {
                  res.textContent = `Importing ${fmtNum(Math.min(i + 3000, sh.rows.length))} of ${fmtNum(sh.rows.length)}…`;
                  const r = await sb.rpc('import_rio_map', { p_rows: sh.rows.slice(i, i + 3000) }).then(check);
                  matched += r.matched; linked += r.linked;
                  r.missing.forEach((m) => missing.push({ Sheet: sh.sheet, 'Rio Catalog ID': m[0], 'Rio name': m[1], 'Rio pack': m[2], 'eVital name': m[3], 'eVital pack': m[4] }));
                }
                res.innerHTML = `<span class="up">✓</span> ${fmtNum(matched)} of ${fmtNum(sh.rows.length)} found in our items, ${fmtNum(linked)} Rio IDs linked`;
              } else if (sh.type === 'dist') {
                const d = $('.dsel2', tr).value;
                if (!d || d === 'new') { res.textContent = 'skipped'; continue; }
                res.textContent = 'Importing…';
                const r = await sb.rpc('import_dist_map', { p_distributor_id: Number(d), p_rows: sh.rows }).then(check);
                r.missing.forEach((m) => missing.push({ Sheet: sh.sheet, 'Their medicine': m[0], 'Their pack': m[1], 'eVital name': m[2], 'eVital pack': m[3] || '' }));
                res.innerHTML = `<span class="up">✓</span> ${fmtNum(r.found)} of ${fmtNum(r.rows)} found in our items → ${fmtNum(r.medicines)} of their medicines
                  (${fmtNum(r.sure)} same pack). ${hasList.has(Number(d)) ? `Mapped now: <b>${fmtNum(r.mapped_now)}</b>, to check: ${fmtNum(r.check_now)}.` : 'Will be applied to their first list.'}`;
              }
            } catch (err) { res.innerHTML = `<span class="bounce-text">${esc(err.message)}</span>`; }
          }
          mwork.insertAdjacentHTML('beforeend', missing.length ? `<p>${fmtNum(missing.length)} rows were not found in our item list (eVital name + pack not matching). <button class="btn small ghost" id="mmiss">Download them</button></p>` : '<p class="up">All rows found.</p>');
          if ($('#mmiss', mwork)) $('#mmiss', mwork).onclick = () => downloadExcel('Mapping rows not found.xlsx', { 'Not found': missing });
          e.target.textContent = 'Done';
          await loadStatus();
          if (cur.d) loadMap();
        };
      }
    }

    // ---------------- merge distributors (Admin) ----------------
    async function loadMerge() {
      const box = $('#mergecard', el); if (!box) return;
      let use;
      try { use = await sb.rpc('distributor_usage').then(check); }
      catch (e) { $('#mgtab', box).innerHTML = `<div class="note error">${esc(e.message)}${/distributor_usage/.test(e.message) ? ' — run SQL file 29 first.' : ''}</div>`; return; }
      const label = (d) => `${d.name} — ${fmtNum(d.orders)} orders · ${fmtNum(d.bills)} bills`;
      const opts = (v) => `<option value="">Choose…</option>${use.map((d) => `<option value="${d.id}" ${String(d.id) === v ? 'selected' : ''}>${esc(label(d))}</option>`).join('')}`;
      const ks = $('#mkeep', box), ms = $('#mmerge', box);
      const setPair = (keep, merge) => { ks.innerHTML = opts(String(keep || '')); ms.innerHTML = opts(String(merge || '')); };
      setPair(ks.value, ms.value);
      // names that look like the same distributor ("Aadhikant Pharma Pvt Ltd" / "Aadikanth Pharma Private Limited")
      const STOP = ['pvt', 'ltd', 'private', 'limited', 'pharma', 'pharmaceuticals', 'pharmaceutical', 'the', 'and', 'health', 'healthcare', 'medical', 'medicos', 'agency', 'agencies', 'distributors', 'distributor', 'enterprises', 'traders', 'company', 'india', 'llp'];
      const sk = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.includes(w))
        .map((w) => w.replace(/h/g, '').replace(/(.)\1+/g, '$1'));
      const pairs = [];
      for (let i = 0; i < use.length; i++) for (let j = i + 1; j < use.length; j++) {
        const a = sk(use[i].name), b = sk(use[j].name);
        if (a.length && b.length && a.some((w) => w.length >= 4 && b.some((x) => x === w || (x.length >= 5 && w.length >= 5 && x.slice(0, 5) === w.slice(0, 5))))) {
          const [k, m] = (use[j].bills + use[j].orders > use[i].bills + use[i].orders) ? [use[j], use[i]] : [use[i], use[j]];
          pairs.push([k, m]);
        }
      }
      $('#mgsugg', box).innerHTML = pairs.length ? `<p class="small"><b>These look like the same distributor — check:</b></p>
        <div class="chips">${pairs.slice(0, 20).map(([k, m]) => `<button class="chip" data-k="${k.id}" data-m="${m.id}">${esc(m.name)} → ${esc(k.name)}</button>`).join('')}</div>` : '';
      $$('#mgsugg .chip', box).forEach((c) => (c.onclick = () => setPair(c.dataset.k, c.dataset.m)));
      $('#mgtab', box).innerHTML = `<div class="scroll"><table class="tbl"><tr><th>Distributor</th><th class="num">Orders</th><th>Last order</th><th class="num">Bills</th><th>Last bill</th>
        <th class="num">Returns</th><th class="num">Admin sheet lines</th><th class="num">List medicines</th><th>Also known as</th></tr>
        ${use.map((d) => `<tr><td>${esc(d.name)}${d.active ? '' : ' <span class="muted small">(hidden)</span>'}</td><td class="num">${fmtNum(d.orders)}</td><td>${d.last_order ? fmtDate(d.last_order.slice(0, 10)) : ''}</td>
          <td class="num">${fmtNum(d.bills)}</td><td>${d.last_bill ? fmtDate(d.last_bill) : ''}</td><td class="num">${fmtNum(d.returns)}</td>
          <td class="num">${fmtNum(d.admin_lines)}</td><td class="num">${fmtNum(d.list_items)}</td><td class="small">${esc((d.aliases || []).join(', '))}</td></tr>`).join('')}</table></div>`;
      $('#mgo2', box).onclick = async () => {
        const keep = ks.value, merge = ms.value;
        if (!keep || !merge) { toast('Choose both distributors', 'error'); return; }
        if (keep === merge) { toast('Choose two different distributors', 'error'); return; }
        let c;
        try { c = await sb.rpc('merge_distributors', { p_keep: Number(keep), p_merge: Number(merge), p_dry: true }).then(check); }
        catch (e) { toast(e.message, 'error'); return; }
        const row = (t, n, extra = '') => n ? `<tr><td>${t}</td><td class="num">${fmtNum(n)}</td><td class="small muted">${extra}</td></tr>` : '';
        const ok = await confirmBox({ title: 'Merge distributors?', ok: 'Merge', danger: true, wide: true, html: `
          <p><b>${esc(c.merge)}</b> will be joined into <b>${esc(c.keep)}</b>.</p>
          <table class="tbl"><tr><th>What moves to ${esc(c.keep)}</th><th class="num">Count</th><th></th></tr>
            ${row('Orders', c.orders)}${row('Order lines (suggested / bounced-to)', c.order_lines)}
            ${row('Purchase bills', c.bills, `${fmtNum(c.purchase_lines)} lines${c.same_bill_twice ? ` — ${fmtNum(c.same_bill_twice)} lines were uploaded under both names and are counted once` : ''}`)}
            ${row('Purchase return lines', c.returns, c.same_return_twice ? `${fmtNum(c.same_return_twice)} uploaded under both names — counted once` : '')}
            ${row('Admin order sheet lines', c.admin_lines)}${row('Distributor lists', c.lists, c.list_items ? `${fmtNum(c.list_items)} medicines${c.list_items_both ? `, ${fmtNum(c.list_items_both)} already in ${esc(c.keep)}'s list (kept as theirs)` : ''}` : '')}
            ${[c.orders, c.order_lines, c.purchase_lines, c.returns, c.admin_lines, c.lists].some(Boolean) ? '' : '<tr><td colspan="3" class="muted">Nothing is linked to it yet.</td></tr>'}
          </table>
          <p class="small">"${esc(c.merge)}" will disappear from the lists. Files that still say "${esc(c.merge)}" will go to ${esc(c.keep)} automatically.
            Orders now under ${esc(c.keep)} are checked again against its purchase bills, so arrivals can be marked. <b>This cannot be undone.</b></p>` });
        if (!ok) return;
        $('#mgo2', box).disabled = true;
        try {
          await sb.rpc('merge_distributors', { p_keep: Number(keep), p_merge: Number(merge), p_dry: false }).then(check);
          toast(`${c.merge} merged into ${c.keep}`);
          ks.value = ''; ms.value = '';
          await loadStatus(); await loadMerge();
          if (cur.d && String(cur.d) === merge) { cur.d = Number(keep); loadMap(); }
        } catch (e) { toast(e.message, 'error'); }
        $('#mgo2', box).disabled = false;
      };
    }

    await loadStatus();
    if (isAdmin) loadMerge();
  },
};
