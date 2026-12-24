import { sb, check, state } from '../db.js';
import { esc, $$, toast, confirmBox, promptBox, fmtDate } from '../ui.js';

const ROLES = [
  ['pending', 'Waiting (no access)'],
  ['purchase', 'Purchase Team'],
  ['manager', 'Manager'],
  ['admin', 'Admin'],
  ['pilot', 'Delivery boy (Rio Purchase App)'],
  ['store', 'Warehouse / Store team (Rio Purchase App)'],
];

export default {
  title: 'Users',
  roles: ['admin'],
  async render(el) {
    const rows = await sb.from('profiles').select('*').order('created_at').then(check);
    const waiting = rows.filter((r) => r.role === 'pending' && r.active).length;
    const admins = rows.filter((r) => r.role === 'admin' && r.active).length;
    el.innerHTML = `
      <h1>Users</h1>
      ${waiting ? `<div class="note warn"><b>${waiting}</b> new sign-up(s) waiting for a role.</div>` : ''}
      ${admins < 2 ? `<div class="note">Tip: give a second trusted person the Admin role, so someone can always reset passwords.</div>` : ''}
      <div class="card">
        <p class="muted">New people sign up from the login page, then you give them a role here.
          If someone forgets their password, use <b>Set password</b> and tell them the new one.</p>
        <div class="scroll"><table class="tbl">
          <tr><th>Name</th><th>Email</th><th>Joined</th><th>Role</th><th>Also does</th><th>Area <span class="muted small">(Store team)</span></th><th>Mobile <span class="muted small">(for WhatsApp)</span></th><th>Access</th><th></th></tr>
          ${rows.map((u) => {
            const me = u.user_id === state.profile.user_id;
            return `<tr data-id="${u.user_id}" class="${u.role === 'pending' ? 'flag' : ''}">
              <td>${esc(u.full_name)}${me ? ' <span class="muted">(you)</span>' : ''}</td>
              <td>${esc(u.email)}</td><td>${fmtDate(u.created_at)}</td>
              <td><select class="role" ${me ? 'disabled title="You can\'t change your own role"' : ''}>
                ${ROLES.map(([v, l]) => `<option value="${v}" ${u.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
              <td class="nowrap small">${['purchase', 'store', 'pilot', 'manager'].includes(u.role) ? [['purchase', 'Purchase'], ['store', 'Warehouse'], ['pilot', 'Delivery']].filter(([j]) => j !== u.role && !(u.role === 'manager' && j === 'purchase'))
                .map(([j, l]) => `<label class="check"><input type="checkbox" class="xj" value="${j}" ${(u.extra_roles || []).includes(j) ? 'checked' : ''}> ${l}</label>`).join(' ') : ''}</td>
              <td>${u.role === 'store' || (u.extra_roles || []).includes('store') ? `<select class="area"><option value="">Choose…</option>
                ${state.warehouses.map((w) => `<option value="${w.id}" ${String(u.ops_warehouse_id) === String(w.id) ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>` : ''}</td>
              <td><input class="mob" inputmode="numeric" maxlength="13" placeholder="${u.role === 'pilot' ? '10-digit mobile' : 'optional'}" value="${esc(u.mobile || '')}" style="width:120px"></td>
              <td>${me ? 'On' : `<button class="btn ghost small act" data-a="${u.active}">${u.active ? 'On — block' : 'Blocked — allow'}</button>`}</td>
              <td><button class="btn ghost small pw">Set password</button></td></tr>`;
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
    $$('select.area', el).forEach((s) => (s.onchange = async () => {
      try { await sb.from('profiles').update({ ops_warehouse_id: s.value ? Number(s.value) : null }).eq('user_id', s.closest('tr').dataset.id).then(check); toast('Area saved'); }
      catch (e) { toast(/ops_warehouse_id/.test(e.message) ? 'Run SQL file 32 first' : e.message, 'error'); }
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
    $$('button.pw', el).forEach((b) => (b.onclick = async () => {
      const tr = b.closest('tr');
      const pw = await promptBox({ title: `New password for ${tr.children[1].textContent}`, label: 'At least 8 characters', type: 'text', ok: 'Set password' });
      if (!pw) return;
      try { await sb.rpc('admin_set_password', { p_user_id: tr.dataset.id, p_new_password: pw }).then(check); toast('Password set. Tell them the new password.'); }
      catch (e) { toast(e.message, 'error'); }
    }));
  },
};
