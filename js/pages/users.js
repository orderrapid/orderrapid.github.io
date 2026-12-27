import { sb, check, state } from '../db.js';
import { esc, $, $$, toast, confirmBox, promptBox, fmtDate } from '../ui.js';

const ROLES = [
  ['pending', 'Waiting (no access)'],
  ['purchase', 'Purchase Team'],
  ['manager', 'Manager'],
  ['admin', 'Admin'],
  ['pilot', 'Delivery boy (Rio Purchase App)'],
  ['store', 'Warehouse / Store team (Rio Purchase App)'],
];

const areaSummary = (ar) => (ar.length ? `${esc(state.warehouses.find((w) => String(w.id) === String(ar[0]))?.name || '?')}${ar.length > 1 ? ` <b>+${ar.length - 1}</b>` : ''}` : '<span class="warn-text">Choose area</span>') + ' ▾';
export default {
  title: 'Users',
  roles: ['admin'],
  async render(el) {
    const all = await sb.from('profiles').select('*').order('created_at').then(check);
    const showLeft = !!this.showLeft, leftN = all.filter((r) => r.left_at).length;
    const rows = all.filter((r) => (showLeft ? r.left_at : !r.left_at));
    const waiting = rows.filter((r) => r.role === 'pending' && r.active).length;
    const admins = rows.filter((r) => r.role === 'admin' && r.active).length;
    el.innerHTML = `
      <h1>Users</h1>
      ${waiting ? `<div class="note warn"><b>${waiting}</b> new sign-up(s) waiting for a role.</div>` : ''}
      ${admins < 2 ? `<div class="note">Tip: give a second trusted person the Admin role, so someone can always reset passwords.</div>` : ''}
      <div class="card">
        <p class="muted">New people sign up from the login page, then you give them a role here.
          If someone forgets their password, use <b>Set password</b> and tell them the new one.</p>
        <div class="row" style="justify-content:flex-end">${leftN || showLeft ? `<button class="btn ghost small" id="tleft">${showLeft ? '← Back to the team' : `People who left (${leftN})`}</button>` : ''}</div>
        ${showLeft ? '<p class="muted small">People marked as left: they cannot sign in and are not in any list. Their past work stays in all reports.</p>' : ''}
        <div class="scroll"><table class="tbl">
          <tr><th>Name</th><th>Email</th><th>Joined</th><th>Role</th><th>Also does</th><th>Areas <span class="muted small">(Store team · first = main)</span></th><th>Mobile <span class="muted small">(for WhatsApp)</span></th><th>Access</th><th></th></tr>
          ${rows.map((u) => {
            const me = u.user_id === state.profile.user_id;
            return `<tr data-id="${u.user_id}" class="${u.role === 'pending' ? 'flag' : ''}">
              <td>${esc(u.full_name)}${me ? ' <span class="muted">(you)</span>' : ''}</td>
              <td>${esc(u.email)}</td><td>${fmtDate(u.created_at)}</td>
              <td><select class="role" ${me ? 'disabled title="You can\'t change your own role"' : ''}>
                ${ROLES.map(([v, l]) => `<option value="${v}" ${u.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
              <td class="nowrap small">${['purchase', 'store', 'pilot', 'manager'].includes(u.role) ? [['purchase', 'Purchase'], ['store', 'Warehouse'], ['pilot', 'Delivery']].filter(([j]) => j !== u.role && !(u.role === 'manager' && j === 'purchase'))
                .map(([j, l]) => `<label class="check"><input type="checkbox" class="xj" value="${j}" ${(u.extra_roles || []).includes(j) ? 'checked' : ''}> ${l}</label>`).join(' ') : ''}</td>
              <td>${u.role === 'store' || (u.extra_roles || []).includes('store') ? (() => { const ar = (u.ops_areas && u.ops_areas.length ? u.ops_areas : (u.ops_warehouse_id ? [u.ops_warehouse_id] : [])).map(String);
                return `<details class="areadd" data-ar="${ar.join(',')}"><summary>${areaSummary(ar)}</summary><div class="areas">${state.warehouses.map((w) => `<label class="check small"><input type="checkbox" class="area" value="${w.id}" ${ar.includes(String(w.id)) ? 'checked' : ''}> ${esc(w.name)}</label>`).join('')}
                  <div class="muted small">First ticked = main area</div></div></details>`; })() : ''}</td>
              <td><input class="mob" inputmode="numeric" maxlength="13" placeholder="${u.role === 'pilot' ? '10-digit mobile' : 'optional'}" value="${esc(u.mobile || '')}" style="width:120px"></td>
              <td>${me ? 'On' : `<button class="btn ghost small act" data-a="${u.active}">${u.active ? 'On — block' : 'Blocked — allow'}</button>`}</td>
              <td class="nowrap">${showLeft ? `<span class="muted small">left ${fmtDate(u.left_at)}${u.left_by ? ` · by ${esc(u.left_by)}` : ''}</span> <button class="btn ghost small back">Bring back</button>`
                : `<button class="btn ghost small pw">Set password</button>${me ? '' : ' <button class="btn ghost small left">Left — remove</button>'}`}</td></tr>`;
          }).join('')}
        </table></div>
      </div>`;

    $$('input.xj', el).forEach((c) => (c.onchange = async () => {
      const tr = c.closest('tr');
      try { await sb.rpc('set_extra_roles', { p_user: tr.dataset.id, p_roles: $$('input.xj:checked', tr).map((x) => x.value) }).then(check); toast('Jobs saved'); this.render(el); }
      catch (e) { toast(e.message, 'error'); }
    }));
    $$('select.role', el).forEach((s) => (s.onchange = async () => {
      try { await sb.from('profiles').update({ role: s.value }).eq('user_id', s.closest('tr').dataset.id).then(check); toast('Role saved'); this.render(el); }
      catch (e) { toast(e.message, 'error'); }
    }));
    // areas dropdown: only one open at a time, closes when clicking elsewhere
    $$('details.areadd', el).forEach((d) => d.addEventListener('toggle', () => {
      if (!d.open) return;
      $$('details.areadd[open]', el).forEach((o) => { if (o !== d) o.open = false; });
      // place the list under the button (fixed, so the table's scroll box doesn't cut it off)
      const r = d.querySelector('summary').getBoundingClientRect(), box = d.querySelector('.areas');
      box.style.left = `${Math.min(r.left, window.innerWidth - 240)}px`; box.style.top = `${r.bottom + 4}px`;
    }));
    if (!this.areaScroll) { this.areaScroll = true; window.addEventListener('scroll', () => document.querySelectorAll('details.areadd[open]').forEach((d) => { d.open = false; }), true); }
    if (!this.areaClose) { this.areaClose = true; document.addEventListener('click', (e) => { document.querySelectorAll('details.areadd[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }); }); }
    $$('input.area', el).forEach((c) => (c.onchange = async () => {
      const tr = c.closest('tr'), boxes = $$('input.area', tr);
      // keep the main (first) area first; newly ticked ones go after it
      const dd = tr.querySelector('details.areadd'), before = (tr.dataset.areas ?? dd?.dataset.ar ?? '').split(',').filter(Boolean);
      let list = before.filter((v) => boxes.find((b) => b.value === v)?.checked);
      boxes.filter((b) => b.checked && !list.includes(b.value)).forEach((b) => list.push(b.value));
      try { await sb.rpc('set_store_areas', { p_user: tr.dataset.id, p_areas: list.map(Number) }).then(check); tr.dataset.areas = list.join(','); const sm = tr.querySelector('.areadd summary'); if (sm) sm.innerHTML = areaSummary(list); toast(list.length ? `Areas saved: ${list.map((v) => state.warehouses.find((w) => String(w.id) === v)?.name).join(', ')}` : 'No area — choose at least one', list.length ? '' : 'error'); }
      catch (e) { toast(/set_store_areas/.test(e.message) ? 'Run SQL file 47 first' : e.message, 'error'); c.checked = !c.checked; }
    }));
    $$('input.mob', el).forEach((i) => (i.onchange = async () => {
      const v = i.value.replace(/\D/g, '').slice(-10);
      if (v && v.length !== 10) { toast('Enter a 10-digit mobile number', 'error'); return; }
      i.value = v;
      try { await sb.from('profiles').update({ mobile: v || null }).eq('user_id', i.closest('tr').dataset.id).then(check); toast('Mobile saved'); }
      catch (e) { toast(/mobile/.test(e.message) ? 'Run SQL file 34 first' : e.message, 'error'); }
    }));
    $$('button.act', el).forEach((b) => (b.onclick = async () => {
      const on = b.dataset.a === 'true';
      if (on && !(await confirmBox({ title: 'Block this user?', html: '<p>They will not be able to use the app until you allow them again.</p>', ok: 'Block', danger: true }))) return;
      await sb.from('profiles').update({ active: !on }).eq('user_id', b.closest('tr').dataset.id).then(check);
      this.render(el);
    }));
    if ($('#tleft', el)) $('#tleft', el).onclick = () => { this.showLeft = !showLeft; this.render(el); };
    $$('button.back', el).forEach((b) => (b.onclick = async () => {
      try { await sb.rpc('bring_user_back', { p_user: b.closest('tr').dataset.id }).then(check); toast('Back in the team — check the role'); this.render(el); }
      catch (e) { toast(e.message, 'error'); }
    }));
    // mark as left: blocked + hidden from every list; pickups not picked yet move to another delivery boy
    $$('button.left', el).forEach((b) => (b.onclick = async () => {
      const tr = b.closest('tr'), id = tr.dataset.id, u = all.find((x) => x.user_id === id) || {};
      let w = {}; try { w = (await sb.rpc('user_open_work', { p_user: id }).then(check)) || {}; } catch (e) { return toast(/user_open_work/.test(e.message) ? 'Run SQL file 47 first' : e.message, 'error'); }
      const boys = all.filter((x) => x.active && !x.left_at && x.user_id !== id && (x.role === 'pilot' || (x.extra_roles || []).includes('pilot')));
      const html = `<p><b>${esc(u.full_name || u.email)}</b> will be blocked and removed from all lists. Past work stays in the reports.</p>
        ${w.to_pick ? `<p class="note warn">He has <b>${w.to_pick}</b> pickup(s) not picked yet. Give them to:</p>
          <select id="lmv"><option value="">Choose delivery boy…</option>${boys.map((x) => `<option value="${x.user_id}">${esc(x.full_name || x.email)}</option>`).join('')}</select>` : ''}
        ${w.carrying ? `<p class="note error">He is still <b>carrying ${w.carrying} bill(s)</b>. Get the medicines back: in the Rio app → Pickups, use "Hand over to…" or "Give to porter" for him.</p>` : ''}
        ${w.tasks ? `<p class="muted small">${w.tasks} running / paused task(s) will be ended.</p>` : ''}`;
      let mv = null;
      if (!(await confirmBox({ title: 'Mark as left?', html, ok: 'Mark as left', danger: true, wide: true, before: (box) => {
        mv = box.querySelector('#lmv')?.value || null;
        if (w.to_pick && !mv) { toast('Choose who gets his pickups', 'error'); return false; } return true; } }))) return;
      try { const r = await sb.rpc('mark_user_left', { p_user: id, p_move_to: mv }).then(check); toast(`Marked as left${r?.moved?.moved ? ` · ${r.moved.moved} pickup(s) moved` : ''}`); this.render(el); }
      catch (e) { toast(e.message, 'error'); }
    }));
    $$('button.pw', el).forEach((b) => (b.onclick = async () => {
      const tr = b.closest('tr');
      const pw = await promptBox({ title: `New password for ${tr.children[1].textContent}`, label: 'At least 8 characters', type: 'text', ok: 'Set password' });
      if (!pw) return;
      try { await sb.rpc('admin_set_password', { p_user_id: tr.dataset.id, p_new_password: pw }).then(check); toast('Password set. Tell them the new password.'); }
      catch (e) { toast(e.message, 'error'); }
    }));
  },
};
