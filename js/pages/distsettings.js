// Settings → Distributors: discount %, "regular items only", priority, pause (Admin edits; everyone sees)
import { sb, check, state } from '../db.js';
import { esc, $, $$, toast, confirmBox, promptBox, fmtDate, todayISO } from '../ui.js';
import { pausedNow, pauseLabel } from '../distopts.js';

const COLS = 'id, name, merged_into, disc_pct, disc_approx, regular_only, priority, paused, paused_till, paused_reason, paused_by, to_check, added_by, added_at';
const REASONS = ['Credit limit', 'Payment due', 'Bad service', 'Other'];

export async function drawDistSettings(box, { isAdmin, onChange = () => {} } = {}) {
  box.innerHTML = '<div class="loading">Loading…</div>';
  let dists, status;
  try {
    [dists, status] = await Promise.all([
      sb.from('distributors').select(COLS).eq('active', true).order('name').then(check).then((r) => r.filter((d) => !d.merged_into)),
      sb.rpc('dist_list_status').then(check).catch(() => []),
    ]);
  } catch (e) { box.innerHTML = `<div class="note error">${esc(e.message)}</div>`; return; }
  const listOf = new Map(status.map((s) => [s.distributor_id, s]));
  const shown = new Set(dists.filter((d) => listOf.has(d.id) || d.priority != null || d.disc_pct != null || d.regular_only || d.paused).map((d) => d.id));
  const today = todayISO();
  const age = (s) => (s?.list_date ? Math.round((Date.parse(today) - Date.parse(s.list_date)) / 864e5) : null);

  const draw = () => {
    const rows = dists.filter((d) => shown.has(d.id))
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999) || a.name.localeCompare(b.name));
    const dis = isAdmin ? '' : 'disabled';
    const newOnes = dists.filter((d) => d.to_check);
    box.innerHTML = `
      ${newOnes.length ? `<div class="note warn"><b>Added by the warehouse — please check (${newOnes.length})</b>
        <p class="small muted">Typed on a bill without an app order. If the spelling is right tap ✔ Correct; if it is another name of an existing distributor use <b>Merge distributors</b> on this page.</p>
        ${newOnes.map((d) => `<div class="row" style="align-items:center;gap:8px"><b>${esc(d.name)}</b><span class="small muted">added by ${esc(d.added_by || '')}${d.added_at ? ` · ${fmtDate(d.added_at)}` : ''}</span>
          ${isAdmin ? `<button class="btn small" data-okd="${d.id}">✔ Correct</button>` : ''}</div>`).join('')}</div>` : ''}
      <p class="muted small">Used on the Order Sheet to rank where to buy each medicine. <b>% off</b> = discount + scheme together.
        Leave the discount blank when it is not fixed — then <b>priority</b> decides the order (1 = first).
        <b>Regular only</b>: shown only for Fast / Average / Slow items (distributors that don't take returns).
        A <b>paused</b> distributor is hidden from the Order Sheet for everyone.${isAdmin ? '' : ' Only Admin can change these.'}</p>
      <div class="scroll"><table class="tbl dset">
        <tr><th>Distributor</th><th>Discount %</th><th title="The discount is not fixed: this is roughly what they give">About</th><th>Regular only</th><th>Priority</th><th>Status</th></tr>
        ${rows.map((d) => { const s = listOf.get(d.id), a = age(s), p = pausedNow(d);
          return `<tr data-id="${d.id}" class="${p ? 'paused' : ''}">
          <td><b>${esc(d.name)}</b><div class="small ${a === null ? 'muted' : a > 2 ? 'warn-text' : 'muted'}">${s ? `list ${s.list_date ? fmtDate(s.list_date) : fmtDate(s.uploaded_at)}${a > 2 ? ' · old' : ''}${s.has_stock ? '' : ' · names only'}` : 'no list yet'}</div></td>
          <td><input type="number" class="ds-disc" min="0" max="60" step="0.5" value="${d.disc_pct === null || d.disc_pct === undefined ? '' : Number(d.disc_pct)}" placeholder="varies" ${dis}></td>
          <td><input type="checkbox" class="ds-apx" ${d.disc_approx ? 'checked' : ''} ${dis} title="Roughly — not fixed"></td>
          <td><input type="checkbox" class="ds-reg" ${d.regular_only ? 'checked' : ''} ${dis}></td>
          <td><select class="ds-pri" ${dis}><option value="">—</option>${Array.from({ length: 20 }, (_, i) => `<option ${d.priority === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></td>
          <td>${p ? `<span class="pill warn">Paused · ${esc(pauseLabel(d))}</span>${isAdmin ? ' <button class="btn ghost small ds-res">Resume</button>' : ''}`
            : `<span class="pill done">Active</span>${isAdmin ? ' <button class="btn ghost small ds-pause">Pause</button>' : ''}`}</td></tr>`; }).join('')}
      </table></div>
      ${isAdmin ? `<div class="filters" style="margin-top:8px"><label class="small">Add a distributor to this table
        <select id="dsAdd"><option value="">Choose…</option>${dists.filter((d) => !shown.has(d.id)).map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label>
        <button class="btn small" id="dsNew">+ New distributor</button></div>` : ''}`;
    if (!isAdmin) return;
    $$('[data-okd]', box).forEach((b) => (b.onclick = async () => {
      try { await sb.from('distributors').update({ to_check: false }).eq('id', Number(b.dataset.okd)).then(check); dists.find((d) => d.id === Number(b.dataset.okd)).to_check = false; toast('Confirmed'); draw(); }
      catch (e) { toast(e.message, 'error'); }
    }));
    const save = async (id, patch, msg = 'Saved') => {
      try {
        await sb.from('distributors').update(patch).eq('id', id).then(check);
        Object.assign(dists.find((d) => d.id === id), patch); toast(msg); onChange();
      } catch (e) { toast(e.message, 'error'); draw(); }
    };
    $$('tr[data-id]', box).forEach((tr) => {
      const id = Number(tr.dataset.id);
      $('.ds-disc', tr).onchange = (e) => { const v = e.target.value.trim(); if (v !== '' && !(Number(v) >= 0 && Number(v) <= 60)) { toast('Discount must be 0–60%', 'error'); return; }
        save(id, { disc_pct: v === '' ? null : Number(v) }); };
      $('.ds-apx', tr).onchange = (e) => save(id, { disc_approx: e.target.checked });
      $('.ds-reg', tr).onchange = (e) => save(id, { regular_only: e.target.checked });
      $('.ds-pri', tr).onchange = (e) => save(id, { priority: e.target.value ? Number(e.target.value) : null });
      const pb = $('.ds-pause', tr), rb = $('.ds-res', tr);
      if (rb) rb.onclick = () => save(id, { paused: false, paused_till: null, paused_reason: null, paused_by: null, paused_at: null }, 'Resumed').then(draw);
      if (pb) pb.onclick = async () => {
        const d = dists.find((x) => x.id === id);
        let reason = REASONS[0], other = '', till = '';
        const onCh = (e) => { if (e.target.id === 'psR') reason = e.target.value; if (e.target.id === 'psO') other = e.target.value; if (e.target.id === 'psT') till = e.target.value; };
        document.addEventListener('input', onCh); document.addEventListener('change', onCh);
        const ok = await confirmBox({ title: `Pause ${d.name}?`, ok: 'Pause',
          html: `<p class="small">Hidden from the Order Sheet for the whole team until you resume it, or until the date below.</p>
            <label class="field"><span>Reason</span><select id="psR">${REASONS.map((r) => `<option>${r}</option>`).join('')}</select></label>
            <label class="field"><span>If Other: why?</span><input id="psO" placeholder="optional"></label>
            <label class="field"><span>Back on (optional)</span><input type="date" id="psT" min="${today}"></label>` });
        document.removeEventListener('input', onCh); document.removeEventListener('change', onCh);
        if (!ok) return;
        const by = state.profile?.full_name || state.profile?.email || null;
        await save(id, { paused: true, paused_reason: reason === 'Other' && other.trim() ? other.trim() : reason, paused_till: till || null, paused_by: by, paused_at: new Date().toISOString() }, `${d.name} paused`);
        draw();
      };
    });
    if ($('#dsNew', box)) $('#dsNew', box).onclick = async () => {
      const name = (await promptBox({ title: 'New distributor', label: 'Name as on their bills', ok: 'Add' }))?.trim();
      if (!name) return;
      const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const same = dists.find((d) => d.name.toLowerCase().replace(/[^a-z0-9]/g, '') === key);
      if (same) { shown.add(same.id); draw(); toast(`${same.name} is already there`); return; }
      try {
        const [d] = await sb.from('distributors').insert({ name }).select(COLS).then(check);
        dists.push(d); dists.sort((a, b) => a.name.localeCompare(b.name)); shown.add(d.id);
        toast(`${d.name} added — set the discount and priority`); onChange(); draw();
      } catch (e) { toast(/duplicate|unique/i.test(e.message) ? 'A distributor with this name already exists (maybe merged or inactive)' : e.message, 'error'); }
    };
    if ($('#dsAdd', box)) $('#dsAdd', box).onchange = (e) => { if (e.target.value) { shown.add(Number(e.target.value)); draw(); } };
  };
  draw();
}
