import { sb, check, state, isRole, rememberWarehouse } from '../db.js';
import { fmtH } from '../tat.js';
import { esc, fmtDate, fmtDateTime, fmtNum, todayISO, daysBetween } from '../ui.js';

export default {
  title: 'Home',
  roles: ['admin', 'manager', 'purchase'],
  async render(el) {
    const [status, stockUps, toCheck] = await Promise.all([
      sb.rpc('sales_status').then(check),
      sb.from('stock_uploads').select('warehouse_id, created_at').order('created_at', { ascending: false }).limit(200).then(check),
      isRole('admin') ? sb.from('items_to_check').select('id', { count: 'exact', head: true }) : Promise.resolve({ count: null }),
    ]);
    const space = isRole('admin') ? await sb.rpc('db_space').then(check).catch(() => null) : null;
    // medicines ordered > 24 h ago with nothing in the purchases yet (also settles arrivals)
    const na = await sb.rpc('not_arrived', { p_warehouse_id: null }).then(check).catch(() => null);
    const late = {};
    for (const x of na?.lines || []) (late[x.wh] ||= []).push(x);
    const lastStock = {};
    for (const s of stockUps) if (!lastStock[s.warehouse_id]) lastStock[s.warehouse_id] = s.created_at;
    const today = todayISO();

    el.innerHTML = `
      <h1>Today at a glance</h1>
      <div class="grid">
        ${status.map((w) => {
          const behind = w.last_date ? daysBetween(w.last_date, today) : null;
          const tone = behind === null ? 'warn' : behind <= 1 ? 'good' : behind <= 3 ? 'warn' : 'bad';
          return `<div class="card wh">
            <h3>${esc(w.warehouse)}</h3>
            <div class="stat ${tone}">
              <span class="label">Sales uploaded up to</span>
              <span class="value">${w.last_date ? fmtDate(w.last_date) : 'Nothing yet'}</span>
              ${behind > 1 ? `<span class="hint">${behind - 1} day${behind - 1 === 1 ? '' : 's'} missing</span>` : ''}
            </div>
            ${na ? (() => {
              const l = late[w.warehouse_id] || [];
              const oldest = l.length ? (Date.now() - Date.parse(l[0].placed)) / 3600000 : 0;
              return `<a class="stat ${l.length ? 'bad' : 'good'} link-stat" href="#/orders" data-wh="${w.warehouse_id}">
                <span class="label">Not arrived within ${fmtH(Number(na.hours))}</span>
                <span class="value">${l.length ? `${l.length} medicine${l.length === 1 ? '' : 's'}` : 'None'}</span>
                ${l.length ? `<span class="hint">oldest waiting ${fmtH(oldest)}${na.upto?.[w.warehouse_id] ? ` · purchases up to ${fmtDateTime(na.upto[w.warehouse_id])}` : ''}</span>` : ''}</a>`;
            })() : ''}
            <div class="stat">
              <span class="label">Stock last counted</span>
              <span class="value">${lastStock[w.warehouse_id] ? fmtDateTime(lastStock[w.warehouse_id]) : 'Nothing yet'}</span>
            </div>
          </div>`;
        }).join('')}
      </div>
      ${space ? (() => {
        const pct = Math.min(100, Math.round((space.used_mb / space.limit_mb) * 100));
        return `<div class="card"><div class="head-row"><h3>Database space used</h3><span class="${pct >= 80 ? 'pill failed' : pct >= 60 ? 'pill warn' : 'pill done'}">${pct}%</span></div>
          <div class="bar"><i style="width:${pct}%"></i></div>
          <p class="muted small">${fmtNum(space.used_mb, 1)} MB of ${fmtNum(space.limit_mb)} MB (free plan). Sales history: ${fmtNum(space.sales_mb, 1)} MB.
          ${pct >= 80 ? 'Time to summarise old sales or upgrade the plan — ask for help.' : ''}</p></div>`;
      })() : ''}
      <div class="card">
        <h3>What you can do</h3>
        <ul class="tasks">
          <li><a href="#/orders">Orders</a> — what to order now, Min / Max, too much stock, new medicines to decide on.</li>
          ${isRole('admin', 'manager') ? `<li><a href="#/sales">Upload sales</a> — new days only; the app skips anything already uploaded.</li>` : ''}
          ${isRole('admin', 'purchase') ? `<li><a href="#/stock">Upload stock</a> — Medicine Name, Pack Size, Stock in Loose. Converted to strips automatically.</li>` : ''}
          ${isRole('admin') ? `<li><a href="#/items">Item master</a> — ${toCheck.count ? `<b>${toCheck.count} items</b> have no conversion or a conversion that looks wrong.` : 'loose-per-strip conversions.'}</li>
          <li><a href="#/users">Users</a> — approve new sign-ups, set roles, reset passwords.</li>` : ''}
        </ul>
      </div>`;
    el.querySelectorAll('a.link-stat').forEach((a) => (a.onclick = () => {
      rememberWarehouse(a.dataset.wh);
      try { sessionStorage.setItem('ordersTab', 'late'); } catch { /* storage blocked */ }
    }));
  },
};
