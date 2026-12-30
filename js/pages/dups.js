// Item master → Duplicates: upload an area's Rio inventory, the app lists possible duplicate entries,
// the team confirms ✔ Same medicine / ✗ Different once (the answer counts for every area).
import { sb, check, state, isRole } from '../db.js';
import { esc, $, $$, fmtNum, fmtDateTime, toast, readExcel } from '../ui.js';
import { findDups } from '../dupfind.js';

const WHY = { pack: 'Same medicine, different pack', name: 'Name almost the same, same pack', code: 'Same name & pack, other spelling' };
const SHOW = 100;

export async function showDups(view) {
  const canUpload = isRole('admin', 'manager', 'purchase');
  let canDo = false;   // Same / Different: Admin + the people Admin chose
  let wh = localStorage.getItem('dupWh') || String(state.warehouses[0]?.id || '');
  let status = 'new', q = '', shown = SHOW, list = [];

  view.innerHTML = `
    <p class="muted small">One medicine under two entries (Dolo 650 10's and 15's, Tasiron Drops and Tasiron Orange Drops) makes the Order Sheet
      order the one at 0 again and again. Upload the area's <b>Rio inventory</b> (Product, Pack size, Sellable qty): the app lists possible duplicates.
      Tap <b>✔ Same</b> or <b>✗ Different</b> once — it counts for every area. The Order Sheet then warns, and for a confirmed pair counts both stocks together.</p>
    <div class="filters">
      <label class="small">Area <select id="dwh">${state.warehouses.map((w) => `<option value="${w.id}" ${String(w.id) === wh ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>
      ${canUpload ? `<label class="btn small">Upload area inventory<input type="file" id="dfile" accept=".csv,.xlsx,.xls" hidden></label>` : ''}
      <span class="small muted" id="dlast"></span>
    </div>
    <div id="dwho"></div>
    <div id="dwork"></div>
    <div class="chips" id="dchips"></div>
    <div class="row"><input type="search" id="dq" placeholder="Search medicine…"></div>
    <div id="dlist"><div class="loading">Loading…</div></div>`;

  async function counts() {
    const c = await sb.rpc('dup_counts', { p_warehouse_id: Number(wh) }).then(check);
    const u = c.upload;
    $('#dlast', view).innerHTML = u ? `Last inventory: <b>${esc(u.file || '')}</b> · ${fmtDateTime(u.at)} · ${esc(u.by || '')} · ${fmtNum(u.rows)} medicines${u.twice ? ` · <span class="warn-text">${fmtNum(u.twice)} entered twice in Rio (stock added together)</span>` : ''}` : 'No inventory uploaded for this area yet.';
    $('#dchips', view).innerHTML = `
      <button class="chip ${status === 'new' ? 'on' : ''}" data-s="new">Need checking <span>${fmtNum(c.new)}</span></button>
      <button class="chip ${status === 'same' ? 'on' : ''}" data-s="same">✔ Same medicine <span>${fmtNum(c.same)}</span></button>
      <button class="chip ${status === 'different' ? 'on' : ''}" data-s="different">✗ Different <span>${fmtNum(c.different)}</span></button>
      ${c.risky ? `<span class="small warn-text">${fmtNum(c.risky)} with one in stock and the other at 0 — shown first</span>` : ''}`;
    $$('#dchips .chip', view).forEach((b) => (b.onclick = () => { status = b.dataset.s; shown = SHOW; load(); }));
  }

  async function load() {
    $('#dlist', view).innerHTML = '<div class="loading">Loading…</div>';
    try {
      [list] = await Promise.all([sb.rpc('dup_list', { p_warehouse_id: Number(wh), p_status: status }).then(check), counts()]);
      draw();
    } catch (e) { $('#dlist', view).innerHTML = `<div class="note error">${esc(e.message)}</div>`; }
  }

  const whName = () => state.warehouses.find((w) => String(w.id) === wh)?.name || 'this area';
  const stock = (v) => (v === null || v === undefined ? `<span class="muted">not in ${esc(whName())}'s inventory</span>` : Number(v) > 0 ? `<b>${fmtNum(v)}</b> in stock` : '<span class="warn-text">0</span>');
  function draw() {
    const qq = q.trim().toLowerCase();
    const L = qq ? list.filter((x) => `${x.an} ${x.bn}`.toLowerCase().includes(qq)) : list;
    $('#dlist', view).innerHTML = L.length ? `
      <div class="scroll"><table class="tbl dups">
        <tr><th>Medicine 1</th><th>Medicine 2</th><th>Why</th><th>${status === 'new' ? 'Same medicine?' : 'Decided'}</th></tr>
        ${L.slice(0, shown).map((x, i, A) => `${status === 'new' && !x.both_here && (i === 0 || A[i - 1].both_here) ? `<tr class="sep"><td colspan="4">Below: the other medicine is not in ${esc(whName())}'s inventory (found in another area) — less urgent here</td></tr>` : ''}<tr data-a="${x.a}" data-b="${x.b}" class="${x.risky ? 'risky' : ''}">
          <td><b>${esc(x.an)}</b> <span class="muted small">${esc(x.ap || '')}</span><div class="small">${stock(x.aq)}</div></td>
          <td><b>${esc(x.bn)}</b> <span class="muted small">${esc(x.bp || '')}</span><div class="small">${stock(x.bq)}</div></td>
          <td class="small">${esc(WHY[x.kind] || '')}</td>
          <td class="nowrap">${status === 'new'
            ? (canDo ? '<button class="btn small primary dsame">✔ Same</button> <button class="btn small ghost ddiff">✗ Different</button>' : '<span class="muted small">to check (Admin chooses who can mark)</span>')
            : `<span class="small">${esc(x.decided_by || '')}${x.decided_at ? ` · ${fmtDateTime(x.decided_at)}` : ''}</span>${canDo ? ' <button class="linkbtn dundo">Undo</button>' : ''}`}</td></tr>`).join('')}
      </table></div>
      ${L.length > shown ? `<button class="btn ghost small" id="dmore">Show more (${fmtNum(L.length - shown)} left)</button>` : ''}`
      : `<p class="muted">${status === 'new' ? (list.length ? 'Nothing matches the search.' : 'Nothing to check. Upload the area inventory to look for duplicates.') : 'None yet.'}</p>`;
    if ($('#dmore', view)) $('#dmore', view).onclick = () => { shown += SHOW; draw(); };
    const decide = async (tr, st) => {
      try {
        await sb.rpc('dup_decide', { p_a: Number(tr.dataset.a), p_b: Number(tr.dataset.b), p_status: st }).then(check);
        list = list.filter((x) => !(String(x.a) === tr.dataset.a && String(x.b) === tr.dataset.b));
        tr.remove(); counts();
        toast(st === 'same' ? 'Marked same medicine' : st === 'different' ? 'Marked different' : 'Back to "Need checking"');
      } catch (e) { toast(e.message, 'error'); }
    };
    $$('button.dsame', view).forEach((b) => (b.onclick = () => decide(b.closest('tr'), 'same')));
    $$('button.ddiff', view).forEach((b) => (b.onclick = () => decide(b.closest('tr'), 'different')));
    $$('button.dundo', view).forEach((b) => (b.onclick = () => decide(b.closest('tr'), 'new')));
  }

  $('#dwh', view).onchange = (e) => { wh = e.target.value; try { localStorage.setItem('dupWh', wh); } catch { /* ignore */ } shown = SHOW; load(); };
  $('#dq', view).oninput = (e) => { q = e.target.value; shown = SHOW; draw(); };
  if ($('#dfile', view)) $('#dfile', view).onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const work = $('#dwork', view), whName = state.warehouses.find((w) => String(w.id) === wh)?.name || '';
    work.innerHTML = '<div class="loading">Reading the file…</div>';
    let parsed;
    try { parsed = await readExcel(file, 'inventory'); }
    catch (err) { work.innerHTML = `<div class="note error">${esc(err.message)}<br>The file needs the columns Product, Pack size and Sellable qty (Rio inventory export).</div>`; return; }
    const R = parsed.rows;
    if (!R.length) { work.innerHTML = '<div class="note error">No medicines found in the file.</div>'; return; }
    const { pairs, twice } = findDups(R);
    try {
      const PART = 4000, ids = [];
      let up = null;
      for (let i = 0; i < R.length; i += PART) {
        work.innerHTML = `<div class="loading">Saving ${whName} inventory… ${fmtNum(Math.min(i + PART, R.length))} of ${fmtNum(R.length)}</div>`;
        const r = await sb.rpc('import_inventory', { p_warehouse_id: Number(wh), p_file: file.name, p_rows: R.slice(i, i + PART), p_upload_id: up }).then(check);
        up = r.upload_id; ids.push(...r.ids);
      }
      const P = pairs.map((p) => ({ a: ids[p.i], b: ids[p.j], k: p.k })).filter((p) => p.a && p.b && p.a !== p.b);
      let added = 0;
      for (let i = 0; i < P.length || i === 0; i += 3000) added += await sb.rpc('inventory_done', { p_upload_id: up, p_twice: twice.length, p_pairs: P.slice(i, i + 3000) }).then(check);
      work.innerHTML = `<div class="note ok">${esc(whName)}: saved ${fmtNum(R.length)} medicines. Found ${fmtNum(P.length)} possible duplicate pair(s) — <b>${fmtNum(added)} new</b> to check.
        ${twice.length ? `<br>${fmtNum(twice.length)} medicine(s) are entered twice in Rio with the same name and pack — their stock is added together.` : ''}</div>`;
      status = 'new'; shown = SHOW; load();
    } catch (err) { work.innerHTML = `<div class="note error">${esc(err.message)}</div>`; }
  };
  // who can mark Same / Different (Admin chooses)
  async function who() {
    const r = await sb.rpc('dup_checkers').then(check).catch(() => ({ me: false }));
    canDo = !!r.me;
    const box = $('#dwho', view);
    if (!r.people) { box.innerHTML = canDo ? '' : '<p class="small muted">You can see the list. Only Admin and the people Admin chose can mark Same / Different.</p>'; return; }
    const on = r.people.filter((x) => x.on);
    box.innerHTML = `<div class="filters"><span class="small">Who can mark Same / Different:</span>
      <details class="whodd" id="dwhoDd"><summary>Admin${on.length ? ` + ${esc(on.map((x) => x.name).join(', '))}` : ' only'} ▾</summary>
        <div class="whodd-list">${r.people.map((x) => `<label><input type="checkbox" data-u="${x.id}" ${x.on ? 'checked' : ''}> ${esc(x.name)} <span class="muted small">${esc(x.role)}</span></label>`).join('')}</div>
      </details></div>`;
    $$('#dwhoDd input', box).forEach((c) => (c.onchange = async () => {
      try { await sb.rpc('set_dup_checker', { p_user: c.dataset.u, p_on: c.checked }).then(check); toast(c.checked ? 'Can now mark duplicates' : 'Removed'); const d = $('#dwhoDd', box); const open = d.open; await who(); if (open) $('#dwhoDd', box).open = true; }
      catch (e) { toast(e.message, 'error'); c.checked = !c.checked; }
    }));
  }
  who().then(load);
}
