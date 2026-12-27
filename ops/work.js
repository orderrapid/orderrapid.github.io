// Work bar (every team): duty, the task running now (Pause / End), paused tasks (Resume), Break, No work.
// One task at a time. Start / End times go to work_log; Admin / Manager see them in Activity → Team time.
import { esc, $, $$, toast } from '../js/ui.js';
import { ops, call, dur, minsSince, hm, role } from './lib.js';

let me = null, timer = null;
const changed = () => window.dispatchEvent(new Event('work-changed'));
const busyOf = (e) => { const m = /BUSY:(\d+):(.*)/.exec(e?.message || ''); return m ? { id: Number(m[1]), title: m[2] } : null; };
const netMin = (c) => Math.max(0, minsSince(c.started_at) - (c.paused_sec || 0) / 60);

function box(html) {
  const w = document.createElement('div');
  w.className = 'modal-wrap';
  w.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(w);
  return w;
}
const ask = (html, buttons) => new Promise((res) => {
  const w = box(`${html}<div class="modal-actions wrap">${buttons.map(([k, l, c]) => `<button class="btn ${c || ''}" data-k="${k}">${l}</button>`).join('')}</div>`);
  w.onclick = (e) => { const k = e.target.closest('[data-k]')?.dataset.k; if (e.target === w) { w.remove(); res(null); } else if (k) { w.remove(); res(k); } };
});

export async function loadMe() { try { me = await call('work_me'); } catch { me = null; } return me; }

export async function drawWorkBar() {
  const el = $('#workbar');
  if (!el) return;
  if (role() === 'admin') { el.innerHTML = ''; return; }   // Admin does not clock in
  await loadMe();
  if (!me) { el.innerHTML = ''; return; }
  const c = me.current, p = me.paused || [];
  const onBreak = c && (c.kind === 'break' || c.kind === 'nowork');
  el.className = `workbar ${!me.duty ? 'off' : onBreak ? (c.kind === 'nowork' ? 'idle' : 'brk') : c ? 'busy' : ''}`;
  el.innerHTML = !me.duty
    ? `<span><b>Off duty</b></span><button class="btn primary small" data-w="duty-on">▶ Start duty</button>`
    : `${c ? `<span class="wnow">${onBreak ? (c.kind === 'nowork' ? '🙋 <b>No work</b> — manager can see it' : `☕ <b>${esc(c.title)}</b>`) : `▶ <b>${esc(c.title)}</b>`}
            · <span class="wt">${dur(netMin(c))}</span></span>
          ${onBreak ? `<button class="btn primary small" data-w="end" data-id="${c.id}">${c.kind === 'nowork' ? 'I have work now' : 'End break'}</button>`
            : `<button class="btn small" data-w="pause" data-id="${c.id}">⏸ Pause</button><button class="btn primary small" data-w="end" data-id="${c.id}">✔ End</button>`}`
          : `<span class="muted">On duty since ${hm(me.duty.started_at)}${me.today ? ` · ${me.today} task(s) today` : ''}</span>`}
       ${p.map((x) => `<span class="wpause">⏸ ${esc(x.title)}${x.reason ? ` <span class="muted small">(${esc(x.reason)})</span>` : ''} <button class="btn small" data-w="resume" data-id="${x.id}">Resume</button></span>`).join('')}
       <span class="wright">${onBreak ? '' : `<select data-w="break" aria-label="Break"><option value="">☕ Break</option><option value="lunch">Lunch</option><option value="tea">Tea</option><option value="other">Other break</option></select>
         <select data-w="other" aria-label="Other task"><option value="">▶ Task</option>${(ops.settings?.other_tasks || []).map((t) => `<option>${esc(t)}</option>`).join('')}<option value="Other">Other (write it)</option></select>
         <button class="btn ghost small" data-w="nowork">🙋 No work</button>`}
         <button class="btn ghost small" data-w="duty-off">End duty</button></span>`;
  $$('[data-w]', el).forEach((b) => {
    const k = b.dataset.w, id = Number(b.dataset.id);
    if (k === 'break') b.onchange = () => { if (b.value) startTask('break', null, b.value); };
    else if (k === 'other') b.onchange = async () => {
      const t = b.value; if (!t) return;
      const w = box(`<h3>Start: ${esc(t === 'Other' ? 'Other task' : t)}</h3>
        <label class="field"><span>${t === 'Other' ? 'What are you doing? (compulsory)' : 'Note (optional) — e.g. which distributor'}</span><input id="on" autocomplete="off"></label>
        <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">▶ Start</button></div>`);
      setTimeout(() => $('#on', w)?.focus(), 50);
      w.onclick = async (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (e.target === w || x === 'no') { w.remove(); b.value = ''; return; }
        if (x !== 'yes') return;
        const note = $('#on', w).value.trim();
        if (t === 'Other' && !note) return toast('Write what you are doing', 'error');
        w.remove(); await startTask('other', null, t, note || null);
      };
    };
    else b.onclick = async () => {
      try {
        if (k === 'duty-on') { await call('work_duty', { p_on: true }); toast('On duty'); }
        if (k === 'duty-off') {
          if (!(await ask('<h3>End duty?</h3><p class="small">Use this when you leave (lunch and tea are Break). You can start duty again later today.</p>', [['no', 'Cancel', 'ghost'], ['yes', 'End duty', 'primary']])) === 'yes') return;
          await call('work_duty', { p_on: false }); toast('Off duty');
        }
        if (k === 'nowork') { await startTask('nowork'); return; }
        if (k === 'pause') {
          const r = await ask(`<h3>Pause ${esc(me.current.title)}?</h3><p class="small">Why?</p>`, [['receive bill', 'A bill came'], ['phone call', 'Phone call'], ['other', 'Other'], ['no', 'Cancel', 'ghost']]);
          if (!r || r === 'no') return;
          await call('work_pause', { p_id: id, p_reason: r }); toast('Paused — tap Resume to continue');
        }
        if (k === 'resume') await resumeTask(id);
        if (k === 'end') await endTask(me.current);
      } catch (e) { toast(e.message.replace(/^BUSY:\d+:/, 'Finish first: '), 'error'); }
      drawWorkBar(); changed();
    };
  });
  clearInterval(timer);
  timer = setInterval(() => { if (document.visibilityState === 'visible') drawWorkBar(); }, 60000);
}

async function resumeTask(id) {
  try { await call('work_resume', { p_id: id }); toast('Resumed'); }
  catch (e) {
    const b = busyOf(e); if (!b) throw e;
    const r = await ask(`<h3>You are doing ${esc(b.title)}</h3><p class="small">Pause or end it first.</p>`, [['pause', 'Pause it'], ['end', 'End it', 'primary'], ['no', 'Cancel', 'ghost']]);
    if (!r || r === 'no') return;
    if (r === 'pause') await call('work_pause', { p_id: b.id, p_reason: 'other' }); else await endTask(await currentOf(b.id));
    await call('work_resume', { p_id: id }); toast('Resumed');
  }
}
async function currentOf(id) { await loadMe(); return me?.current?.id === id ? me.current : { id, kind: '' }; }

// start a task; if something else is running, offer Pause / End it first
export async function startTask(kind, bill = null, sub = null, note = null) {
  try { await call('work_start', { p_kind: kind, p_bill: bill, p_sub: sub, p_note: note }); }
  catch (e) {
    const b = busyOf(e);
    if (!b) { toast(e.message, 'error'); drawWorkBar(); return false; }
    const brk = /break|No work/.test(b.title);
    const r = brk ? 'end' : await ask(`<h3>You are doing ${esc(b.title)}</h3><p class="small">One task at a time. Pause it (come back later) or end it (finished)?</p>`,
      [['pause', '⏸ Pause it'], ['end', '✔ End it', 'primary'], ['no', 'Cancel', 'ghost']]);
    if (!r || r === 'no') { drawWorkBar(); return false; }
    try {
      if (r === 'pause') await call('work_pause', { p_id: b.id, p_reason: 'other' });
      else if (brk) await call('work_end', { p_id: b.id }); else if (!(await endTask(await currentOf(b.id)))) { drawWorkBar(); return false; }
      await call('work_start', { p_kind: kind, p_bill: bill, p_sub: sub, p_note: note });
    } catch (e2) { toast(e2.message.replace(/^BUSY:\d+:/, 'Finish first: '), 'error'); drawWorkBar(); return false; }
  }
  toast(kind === 'break' ? 'Break started — tap End break when back' : kind === 'nowork' ? 'Manager can see you have no work' : kind === 'other' ? `Started: ${sub} — tap End when done` : 'Started');
  drawWorkBar(); changed();
  return true;
}

// end a task. Bill upload: "Upload done" (arrangement bill: tick wrong / missing) or "Put on draft — needs manager approval".
export async function endTask(c) {
  if (!c) return false;
  if (c.kind === 'upload' && c.bill_id) {
    const bills = await call('work_bills', { p_wh: null }).catch(() => []);
    const b = bills.find((x) => x.id === c.bill_id) || {};
    const lines = b.ops_order_id ? (await call('ops_board', { p_warehouse_id: b.warehouse_id, p_days: 0 })).filter((l) => l.place_id === b.ops_order_id && l.status === 'open' && l.stage === 6) : [];
    const canDraft = !b.approved_at;
    const ok = await new Promise((res) => {
      const w = box(`<h3>End bill upload — ${esc(b.dist || '')} ${esc(b.bill_no || '')}</h3>
        <div class="seg"><label><input type="radio" name="ed" value="done" checked> ✔ Upload done in Rio</label>
          ${canDraft ? '<label><input type="radio" name="ed" value="draft"> 📝 Put on draft — needs manager approval</label>' : ''}</div>
        <div id="edone">${lines.length ? `<p class="small">Tick only what is <b>short, wrong or missing</b> and write how many came (0 = none). Only the missing part goes back to the purchase team. Nothing ticked = all OK.</p>
          ${lines.map((l) => `<div class="oline wrongl"><label class="check"><input type="checkbox" class="wr" value="${l.id}"> ${esc(l.item_name)} <span class="muted small">ordered ${l.qty ?? ''}</span></label>
            <label class="small gotq">Came <input type="number" min="0" step="1" class="gq" data-id="${l.id}" data-q="${l.qty ?? ''}" value="0" style="width:60px"> of ${l.qty ?? ''}</label></div>`).join('')}
          <label class="field"><span>What is wrong (if any)</span><input id="wn" placeholder="e.g. 1 strip short, broken strip, wrong pack"></label>` : ''}</div>
        <div id="edraft" style="display:none"><p class="small">Who will approve? (choose)</p>
          <div class="seg row"><label><input type="radio" name="af" value="manager"> Manager</label><label><input type="radio" name="af" value="ho"> Head office</label></div>
          <p class="small">Why is it on draft?</p>
          <label class="check"><input type="checkbox" class="dr" value="MRP change"> MRP change</label>
          <label class="check"><input type="checkbox" class="dr" value="New item"> New item</label>
          <label class="check"><input type="checkbox" class="dr" value="Other"> Other</label>
          <label class="field"><span>Which items? (compulsory)</span><input id="dn" placeholder="e.g. Telma 40 MRP 210 → 225"></label>
          <p class="muted small">Your time stops now. After approval you finish the upload and put away.</p></div>
        <div class="modal-actions"><button class="btn ghost" data-x="no">Cancel</button><button class="btn primary" data-x="yes">Save</button></div>`);
      $$('input[name=ed]', w).forEach((r) => (r.onchange = () => { const d = $('input[name=ed]:checked', w).value === 'draft'; $('#edone', w).style.display = d ? 'none' : ''; $('#edraft', w).style.display = d ? '' : 'none'; }));
      w.onclick = async (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (e.target === w || x === 'no') { w.remove(); return res(false); }
        if (x !== 'yes') return;
        try {
          if ($('input[name=ed]:checked', w).value === 'draft') {
            const rs = $$('.dr:checked', w).map((i) => i.value), note = $('#dn', w).value.trim();
            const af = $('input[name=af]:checked', w)?.value;
            if (!af) return toast('Choose who will approve: Manager or Head office', 'error');
            if (!rs.length) return toast('Choose why it is on draft', 'error');
            if (!note) return toast('Write which items need approval', 'error');
            await call('work_end', { p_id: c.id, p_wrong: [], p_note: note, p_draft: rs.join(', '), p_from: af });
            w.remove(); toast(af === 'ho' ? 'On draft — waiting for head office. When they approve, tap "Approved by head office" on the bill' : 'On draft — waiting for manager approval'); return res(true);
          }
          const bad = $$('.wr:checked', w).map((i) => Number(i.value)), note = $('#wn', w)?.value.trim() || '';
          if (bad.length && !note) return toast('Write what is wrong', 'error');
          const got = {};
          for (const id of bad) {
            const inp = $(`.gq[data-id="${id}"]`, w), q = Number(inp?.value || 0), max = Number(inp?.dataset.q || 0);
            if (q < 0 || (max && q >= max)) return toast(`"Came" must be less than ordered (${max})`, 'error');
            got[id] = q;
          }
          await call('work_end', { p_id: c.id, p_wrong: bad, p_note: note, p_got: got });
          w.remove(); toast('Bill upload ended — now put away'); res(true);
        } catch (err) { toast(err.message, 'error'); }
      };
    });
    if (ok) { drawWorkBar(); changed(); }
    return ok;
  }
  try { await call('work_end', { p_id: c.id }); }
  catch (e) { toast(e.message, 'error'); return false; }
  toast(c.kind === 'putaway' ? 'Put away done' : 'Ended');
  drawWorkBar(); changed();
  return true;
}

// light tasks (placing an order, a customer call): pause the running task / end a break, log it, offer Resume at the end
export async function lightStart(kind, label) {
  try { await call('work_switch', { p_kind: kind, p_label: label }); } catch { /* timing must never block the work */ }
  drawWorkBar();
}
export async function lightEnd(kind, end) {
  let paused = [];
  try { paused = await call('work_switch_end', { p_kind: kind, p_end: end }); } catch { paused = []; }
  drawWorkBar();
  const p = paused[0];
  if (p && end !== 'cancelled') {
    const r = await ask(`<h3>Resume ${esc(p.title)}?</h3>`, [['no', 'Not now', 'ghost'], ['yes', '▶ Resume', 'primary']]);
    if (r === 'yes') { try { await call('work_resume', { p_id: p.id }); toast('Resumed'); } catch (e) { toast(e.message.replace(/^BUSY:\d+:/, 'Finish first: '), 'error'); } drawWorkBar(); changed(); }
  }
}

// a bill arrived while working: pause the running task, receive, then offer to resume
export async function pauseForReceive() {
  await loadMe();
  const c = me?.current;
  if (!c) return null;
  await call('work_pause', { p_id: c.id, p_reason: 'receive bill' }).catch(() => {});
  return c.kind === 'upload' || c.kind === 'putaway' ? c : null;
}
export async function offerResume(c) {
  if (!c) { drawWorkBar(); return; }
  const r = await ask(`<h3>Resume ${esc(c.title)}?</h3>`, [['no', 'Not now', 'ghost'], ['yes', '▶ Resume', 'primary']]);
  if (r === 'yes') { try { await call('work_resume', { p_id: c.id }); toast('Resumed'); } catch (e) { toast(e.message.replace(/^BUSY:\d+:/, 'Finish first: '), 'error'); } }
  drawWorkBar(); changed();
}
export const workState = () => me;
