'use strict';
// Mulmul Attendance. Accounts and data live in the Mulmul Threads Supabase project; every rule is enforced in the database.
const SB_URL = 'https://zcnthnhdwdtxalijrcik.supabase.co';
const SB_KEY = 'sb_publishable_FWivcWTl1QYFEXl5A6akMA_V2hbQcSD';
const HASH = new URLSearchParams(location.hash.slice(1));
let needPassword = ['invite', 'recovery'].includes(HASH.get('type'));
const linkError = HASH.get('error_description') || HASH.get('error');
const sb = supabase.createClient(SB_URL, SB_KEY);
const TZ = 'Asia/Kolkata';
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATUS = {
  P: ['Present', 'ok'], HD: ['Half day', 'warn'], SH: ['Short hours', 'bad'], IN: ['Working', 'info'], MP: ['No out-punch', 'warn'],
  L: ['Leave', 'info'], LWP: ['Unpaid leave', 'warn'], HL: ['Half-day leave', 'info'], H: ['Holiday', 'gray'], WO: ['Weekly off', 'gray'],
  A: ['Absent', 'bad'], '': ['Not in yet', 'gray']
};
const S = { me: null, tab: 'today', month: null, teamDate: null, teamStore: '', repStore: '', setup: 'people', stores: [], shifts: [], types: [], people: {} };

// ---------- small helpers ----------
const $ = s => document.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tm = ts => ts ? new Date(ts).toLocaleTimeString('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true }) : '–';
const hm = m => m == null ? '–' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
const dnice = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const dshort = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const monthStart = d => d.slice(0, 7) + '-01';
const monthEnd = d => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const addMonth = (d, n) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
const monthName = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const num = v => { const n = +v; return Number.isInteger(n) ? String(n) : n.toFixed(1); };
const pill = st => { const [t, c] = STATUS[st] || [st, 'gray']; return `<span class="pill ${c === 'gray' ? '' : c}">${esc(t)}</span>`; };
const personName = id => (S.people[id] && (S.people[id].full_name || S.people[id].email)) || 'Unknown';
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200); }
async function rpc(fn, args) { const { data, error } = await sb.rpc(fn, args || {}); if (error) throw new Error(error.message); return data; }
async function rows(q) { const { data, error } = await q; if (error) throw new Error(error.message); return data || []; }
function metres(a, b, c, d) { const R = 6371000, r = x => x * Math.PI / 180; const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); }

const isAdmin = () => !!(S.me && S.me.is_admin);
const emp = () => S.me && S.me.employee;
const isManager = () => !!(emp() && emp().active && emp().role === 'manager');
const canTeam = () => isAdmin() || isManager();

// ---------- modal ----------
let modalClose = null;
function openModal(html, onClose) { $('#modalBox').innerHTML = html; $('#modal').hidden = false; modalClose = onClose || null; }
function closeModal() { if (modalClose) { try { modalClose(); } catch (e) { /* ignore */ } } modalClose = null; $('#modal').hidden = true; $('#modalBox').innerHTML = ''; }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

// ---------- shell ----------
function tabs() {
  const t = [['today', 'Today'], ['mine', 'My month'], ['leave', 'Leave']];
  if (canTeam()) t.push(['team', 'Team'], ['reports', 'Reports']);
  if (isAdmin()) t.push(['setup', 'Setup']);
  return t;
}
function drawNav() {
  $('#nav').innerHTML = tabs().map(([k, n]) => `<button type="button" data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${n}${k === 'team' && S.pending ? `<span class="badge">${S.pending}</span>` : ''}${k === 'reports' && S.lateFlag ? `<span class="badge">${S.lateFlag}</span>` : ''}</button>`).join('');
}
async function go(tab) {
  if (!tabs().some(t => t[0] === tab)) tab = 'today';
  S.tab = tab; drawNav();
  const m = $('#main'); m.innerHTML = '<div class="empty">Loading…</div>';
  try { await VIEWS[tab](m); } catch (e) { m.innerHTML = `<div class="card"><div class="err">${esc(e.message)}</div></div>`; }
}
async function loadBase() {
  S.me = await rpc('att_me');
  S.month = S.month || monthStart(S.me.today);
  S.teamDate = S.teamDate || S.me.today;
  [S.stores, S.shifts, S.types] = await Promise.all([
    rows(sb.from('att_stores').select('*').order('name')),
    rows(sb.from('att_shifts').select('*').order('name')),
    rows(sb.from('att_leave_types').select('*').order('sort'))
  ]);
  if (canTeam()) {
    const ps = await rpc('att_directory');
    S.people = Object.fromEntries(ps.map(p => [p.id, p]));
    const pend = await rows(sb.from('att_leaves').select('id,user_id').eq('status', 'pending'));
    S.pending = pend.filter(l => isAdmin() || l.user_id !== S.me.uid).length;
  }
  if (isAdmin()) {   // late marks never change pay on their own: they are flagged here for HR to look into
    const pay = await rpc('att_payroll', { p_from: monthStart(S.me.today), p_to: S.me.today, p_store: null });
    S.lateFlag = pay.filter(p => p.late_marks > 0).length;
  }
  $('#who').textContent = `${S.me.name || S.me.email || ''}${S.me.store ? ' · ' + S.me.store.name : ''}`;
}

// ---------- Today ----------
let clockTimer = null;
async function viewToday(m) {
  const e = emp(), me = S.me;
  if (!e || !e.active) {
    m.innerHTML = `<div class="card"><h2>You are not on the attendance roster yet</h2><p class="mut">${isAdmin() ? 'You can manage everything from Setup, Team and Reports. To punch in yourself, add yourself under Setup, People.' : 'Ask HR to add you to a store. You will be able to punch in after that.'}</p></div>`;
    return;
  }
  const p = me.punches || [], last = p[p.length - 1], firstIn = p.find(x => x.kind === 'in');
  const working = last && last.kind === 'in';
  const month = await rpc('att_days', { p_from: monthStart(me.today), p_to: me.today, p_user: me.uid });
  const sum = k => month.reduce((t, r) => t + +r[k], 0);
  const sh = me.shift;
  m.innerHTML = `
  <div class="card">
    <div class="row top"><div class="grow"><div class="mut sm">${esc(dshort(me.today))}</div><div class="clock num" id="clock"></div></div>
      <div class="r">${working ? '<span class="pill ok">Punched in</span>' : p.length ? '<span class="pill">Punched out</span>' : '<span class="pill warn">Not in yet</span>'}</div></div>
    <div class="mut sm" style="margin:6px 0 14px">${esc(me.store ? me.store.name : 'No store set')}${sh ? ` · Shift ${esc(sh.start_time.slice(0, 5))} to ${esc(sh.end_time.slice(0, 5))}` : ''}</div>
    <button class="btn big ${working ? '' : 'pri'}" type="button" data-act="punch" data-kind="${working ? 'out' : 'in'}">${working ? 'Punch out' : p.length ? 'Punch in again' : 'Punch in'}</button>
    ${me.store && me.store.lat == null ? '<div class="note" style="margin-top:10px">This store has no location set yet, so punches are accepted from anywhere.</div>' : ''}
  </div>
  <div class="card"><h3>Today</h3>
    ${p.length ? `<ul class="tl">${p.map(x => `<li><span class="pill ${x.kind === 'in' ? 'ok' : ''}">${x.kind === 'in' ? 'In' : 'Out'}</span><b class="num">${tm(x.at)}</b><span class="mut sm grow">${x.source === 'manual' ? 'Added by manager' : x.distance_m != null ? Math.round(x.distance_m) + ' m from store' : ''}</span></li>`).join('')}</ul>` : '<div class="mut sm" style="margin-top:6px">No punches yet today.</div>'}
    ${firstIn && working ? `<div class="mut sm" style="margin-top:8px">In since ${tm(firstIn.at)}</div>` : ''}
  </div>
  <div class="card"><h3 style="margin-bottom:10px">${esc(monthName(me.today))} so far</h3>
    <div class="grid3">
      <div class="stat"><b>${num(sum('present_units'))}</b><span>Days present</span></div>
      <div class="stat"><b>${month.filter(r => r.late_mark).length}</b><span>Late marks</span></div>
      <div class="stat"><b>${num(sum('paid_leave_units') + sum('unpaid_leave_units'))}</b><span>Leave days</span></div>
      <div class="stat"><b>${num(sum('absent_units'))}</b><span>Absent</span></div>
      <div class="stat"><b>${hm(sum('ot_min'))}</b><span>Overtime</span></div>
      <div class="stat"><b>${month.filter(r => r.status === 'MP').length}</b><span>Missed out-punch</span></div>
    </div>
  </div>`;
  clearInterval(clockTimer);
  const tick = () => { const c = $('#clock'); if (!c) return clearInterval(clockTimer); c.textContent = new Date().toLocaleTimeString('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true }); };
  tick(); clockTimer = setInterval(tick, 15000);
}

// ---------- Punch: live selfie + GPS ----------
function openPunch(kind) {
  let stream = null, watch = null, best = null, busy = false;
  const store = S.me.store;
  const stop = () => { if (stream) stream.getTracks().forEach(t => t.stop()); if (watch != null) navigator.geolocation.clearWatch(watch); };
  openModal(`
    <div class="row"><h2 class="grow">${kind === 'in' ? 'Punch in' : 'Punch out'}</h2><button class="btn sm" type="button" data-act="close">Cancel</button></div>
    <p class="mut sm" style="margin:6px 0 10px">Look at the camera. Your photo and location are saved with this punch.</p>
    <div class="cam"><video id="pv" autoplay playsinline muted></video></div>
    <div class="note" id="pLoc" style="margin-top:10px">Finding your location…</div>
    <div class="err" id="pErr" role="alert"></div>
    <button class="btn big pri" type="button" id="pGo" disabled>Take photo and punch ${kind}</button>`, stop);
  const ready = () => { const b = $('#pGo'); if (b) b.disabled = busy || !(stream && best); };
  const showErr = t => { const el = $('#pErr'); if (el) el.textContent = t; };

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) showErr('This browser cannot open the camera. Open the app in Chrome or Safari.');
  else navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 853 } }, audio: false })
    .then(st => { if ($('#modal').hidden) { st.getTracks().forEach(t => t.stop()); return; } stream = st; $('#pv').srcObject = st; ready(); })
    .catch(() => showErr('Camera is blocked. Allow camera access for this site in your browser settings, then try again.'));

  if (!navigator.geolocation) $('#pLoc').textContent = 'This phone cannot share location.';
  else watch = navigator.geolocation.watchPosition(pos => {
    const c = pos.coords;
    if (!best || c.accuracy <= best.accuracy || Date.now() - best.t > 20000) best = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, t: Date.now() };
    const el = $('#pLoc'); if (!el) return;
    let txt = `Location found, accurate to about ${Math.round(best.accuracy)} m.`;
    if (store && store.lat != null) {
      const d = Math.round(metres(best.lat, best.lng, store.lat, store.lng));
      const ok = d <= store.radius_m + Math.min(best.accuracy, 100);
      txt = `${ok ? 'You are at' : 'You are about ' + d + ' m from'} ${store.name}. Accuracy about ${Math.round(best.accuracy)} m.`;
      el.className = 'note' + (ok ? '' : ' bad');
    }
    el.textContent = txt; ready();
  }, err => {
    const el = $('#pLoc'); if (!el) return; el.className = 'note bad';
    el.textContent = err.code === 1 ? 'Location is blocked. Allow location access for this site, then try again.' : 'Could not find your location. Turn on GPS and step near a window or the entrance.';
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });

  $('#pGo').onclick = async () => {
    if (busy || !stream || !best) return;
    busy = true; ready(); showErr(''); $('#pGo').textContent = 'Saving…';
    try {
      const v = $('#pv'), w = 420, h = Math.round(w * (v.videoHeight || 4) / (v.videoWidth || 3));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const cx = cv.getContext('2d'); cx.translate(w, 0); cx.scale(-1, 1); cx.drawImage(v, 0, 0, w, h);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.7));
      if (!blob) throw new Error('Could not take the photo. Try again.');
      const path = `${S.me.uid}/${S.me.today}/${crypto.randomUUID()}.jpg`;
      const up = await sb.storage.from('attendance').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw new Error('Could not save the photo. Check your internet and try again.');
      const r = await rpc('att_punch', { p_kind: kind, p_lat: best.lat, p_lng: best.lng, p_acc: best.accuracy, p_selfie: path });
      closeModal(); toast(`Punched ${kind} at ${tm(r.at)}`);
      S.me = await rpc('att_me'); go('today');
    } catch (e) { busy = false; showErr(e.message); const b = $('#pGo'); if (b) { b.textContent = `Take photo and punch ${kind}`; ready(); } }
  };
}

// ---------- My month ----------
function monthBar(key) {
  return `<div class="row" style="margin-bottom:12px"><button class="btn sm" type="button" data-act="month" data-n="-1" data-key="${key}">‹</button><h2 class="grow c">${esc(monthName(S.month))}</h2><button class="btn sm" type="button" data-act="month" data-n="1" data-key="${key}" ${S.month >= monthStart(S.me.today) ? 'disabled' : ''}>›</button></div>`;
}
async function viewMine(m) {
  if (!emp()) { m.innerHTML = '<div class="card"><p class="mut">You are not on the attendance roster.</p></div>'; return; }
  const days = await rpc('att_days', { p_from: S.month, p_to: monthEnd(S.month), p_user: S.me.uid });
  S.mineDays = Object.fromEntries(days.map(d => [d.day, d]));
  const first = new Date(S.month + 'T00:00:00Z').getUTCDay(), n = +monthEnd(S.month).slice(8);
  let cells = DOW.map(d => `<div class="dow">${d.slice(0, 3)}</div>`).join('') + '<div class="d off"></div>'.repeat(first);
  for (let i = 1; i <= n; i++) {
    const key = S.month.slice(0, 8) + String(i).padStart(2, '0'), d = S.mineDays[key];
    const cls = d ? (STATUS[d.status] || ['', 'gray'])[1] : '';
    cells += `<div class="d ${cls} ${key === S.me.today ? 'today' : ''}" ${d ? `data-act="day" data-day="${key}"` : ''}><div class="n">${i}</div><div class="s">${d ? esc(d.status || '·') : ''}</div>${d && d.late_mark ? '<div class="sm" style="font-size:10px;color:var(--bad)">late</div>' : ''}</div>`;
  }
  const sum = k => days.reduce((t, r) => t + +r[k], 0);
  m.innerHTML = `${monthBar('mine')}
  <div class="card"><div class="cal">${cells}</div>
    <div class="mut sm" style="margin-top:10px">P present · HD half day · SH short hours · MP no out-punch · L leave · LWP unpaid leave · HL half-day leave · WO weekly off · H holiday · A absent</div></div>
  <div class="card"><div class="grid3">
    <div class="stat"><b>${num(sum('present_units'))}</b><span>Days present</span></div>
    <div class="stat"><b>${num(sum('paid_leave_units'))}</b><span>Paid leave</span></div>
    <div class="stat"><b>${num(sum('unpaid_leave_units'))}</b><span>Unpaid leave</span></div>
    <div class="stat"><b>${num(sum('absent_units'))}</b><span>Absent</span></div>
    <div class="stat"><b>${days.filter(r => r.late_mark).length}</b><span>Late marks</span></div>
    <div class="stat"><b>${hm(sum('ot_min'))}</b><span>Overtime</span></div>
  </div></div>`;
}
function dayDetail(d) {
  return `<div class="grid2" style="margin-top:10px">
    <div class="stat"><b class="num">${tm(d.first_in)}</b><span>First in</span></div><div class="stat"><b class="num">${tm(d.last_out)}</b><span>Last out</span></div>
    <div class="stat"><b>${hm(d.worked_min)}</b><span>Hours</span></div><div class="stat"><b>${d.late_mark ? d.late_min + ' min' : 'No'}</b><span>Late</span></div>
    <div class="stat"><b>${d.ot_min ? hm(d.ot_min) : 'None'}</b><span>Overtime</span></div><div class="stat"><b>${d.manual ? 'Yes' : 'No'}</b><span>Corrected by manager</span></div></div>`;
}

// ---------- Leave ----------
async function viewLeave(m) {
  if (!emp()) { m.innerHTML = '<div class="card"><p class="mut">You are not on the attendance roster.</p></div>'; return; }
  const [bal, mine] = await Promise.all([
    rpc('att_leave_balance', {}),
    rows(sb.from('att_leaves').select('*').eq('user_id', S.me.uid).order('from_date', { ascending: false }).limit(60))
  ]);
  const tname = c => (S.types.find(t => t.code === c) || {}).name || c;
  m.innerHTML = `
  <div class="card"><h3 style="margin-bottom:10px">Leave this year</h3><div class="grid3">${bal.map(b => `<div class="stat"><b>${b.yearly_quota != null ? num(b.yearly_quota - b.used) + ' left' : num(b.used) + ' taken'}</b><span>${esc(b.name)}${b.yearly_quota != null ? ` · ${num(b.used)} of ${num(b.yearly_quota)} used` : ''}${+b.pending ? ` · ${num(b.pending)} waiting` : ''}</span></div>`).join('')}</div></div>
  <div class="card"><h3>Apply for leave</h3>
    <form id="lvForm">
      <label for="lvType">Type</label><select id="lvType">${S.types.filter(t => t.active).map(t => `<option value="${esc(t.code)}">${esc(t.name)}${t.paid ? '' : ' (unpaid)'}</option>`).join('')}</select>
      <div class="grid2"><div><label for="lvFrom">From</label><input type="date" id="lvFrom" required value="${S.me.today}"></div><div><label for="lvTo">To</label><input type="date" id="lvTo" required value="${S.me.today}"></div></div>
      <label class="chk" style="margin-top:12px"><input type="checkbox" id="lvHalf"> Half day (single date only)</label>
      <label for="lvReason">Reason</label><textarea id="lvReason" rows="2" maxlength="500"></textarea>
      <div class="err" id="lvErr" role="alert"></div>
      <button class="btn pri" type="submit">Send request</button>
    </form></div>
  <h3 style="margin:4px 0 10px">My requests</h3>
  ${mine.length ? `<div class="tw"><table><thead><tr><th>Dates</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody>${mine.map(l => `<tr>
    <td>${esc(dnice(l.from_date))}${l.to_date !== l.from_date ? ' to ' + esc(dnice(l.to_date)) : ''}${l.half_day ? ' (half)' : ''}</td><td>${esc(tname(l.type_code))}</td>
    <td><span class="pill ${{ approved: 'ok', pending: 'warn', rejected: 'bad' }[l.status] || ''}">${esc(l.status)}</span>${l.decision_note ? `<div class="mut sm">${esc(l.decision_note)}</div>` : ''}</td>
    <td class="r">${l.status === 'pending' || (l.status === 'approved' && l.from_date > S.me.today) ? `<button class="btn sm danger" type="button" data-act="lvCancel" data-id="${l.id}">Cancel</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="card empty">No leave requests yet.</div>'}`;
  $('#lvFrom').onchange = () => { if ($('#lvTo').value < $('#lvFrom').value) $('#lvTo').value = $('#lvFrom').value; };
  $('#lvForm').onsubmit = async ev => {
    ev.preventDefault(); $('#lvErr').textContent = '';
    try {
      await rpc('att_leave_apply', { p_type: $('#lvType').value, p_from: $('#lvFrom').value, p_to: $('#lvTo').value, p_half: $('#lvHalf').checked, p_reason: $('#lvReason').value });
      toast('Leave request sent'); go('leave');
    } catch (e) { $('#lvErr').textContent = e.message; }
  };
}

// ---------- Team ----------
const storeOptions = (sel, all) => (all ? `<option value="">All stores</option>` : '') + S.stores.filter(s => s.active || s.id === sel).map(s => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
async function viewTeam(m) {
  const store = isAdmin() ? (S.teamStore || null) : emp().store_id;
  const [days, pend] = await Promise.all([
    rpc('att_days', { p_from: S.teamDate, p_to: S.teamDate, p_store: store }),
    rows(sb.from('att_leaves').select('*').eq('status', 'pending').order('from_date'))
  ]);
  const pending = pend.filter(l => isAdmin() || l.user_id !== S.me.uid);
  S.pending = pending.length; drawNav();
  S.teamDays = Object.fromEntries(days.map(d => [d.user_id, d]));
  const tname = c => (S.types.find(t => t.code === c) || {}).name || c;
  const count = st => days.filter(d => st.includes(d.status)).length;
  m.innerHTML = `
  ${pending.length ? `<div class="card"><h3 style="margin-bottom:6px">Leave requests waiting (${pending.length})</h3><ul class="tl">${pending.map(l => `<li class="row wrap">
      <div class="grow"><b>${esc(personName(l.user_id))}</b><div class="sm">${esc(tname(l.type_code))} · ${esc(dnice(l.from_date))}${l.to_date !== l.from_date ? ' to ' + esc(dnice(l.to_date)) : ''}${l.half_day ? ' (half day)' : ''}</div>${l.reason ? `<div class="mut sm">${esc(l.reason)}</div>` : ''}</div>
      <button class="btn sm ok" type="button" data-act="lvDecide" data-id="${l.id}" data-ok="1">Approve</button><button class="btn sm danger" type="button" data-act="lvDecide" data-id="${l.id}" data-ok="0">Reject</button></li>`).join('')}</ul></div>` : ''}
  <div class="row wrap" style="margin-bottom:12px">
    <input type="date" id="tDate" value="${S.teamDate}" max="${S.me.today}" style="width:auto">
    ${isAdmin() ? `<select id="tStore" style="width:auto">${storeOptions(S.teamStore, true)}</select>` : `<b>${esc(S.me.store ? S.me.store.name : '')}</b>`}
    <span class="grow"></span>
    <span class="pill ok">${count(['P', 'IN', 'MP', 'HD', 'SH', 'HL'])} in</span><span class="pill bad">${count(['A', ''])} not in</span><span class="pill info">${count(['L', 'LWP'])} on leave</span>
  </div>
  ${days.length ? `<div class="tw"><table><thead><tr><th>Name</th>${store ? '' : '<th>Store</th>'}<th>Status</th><th>In</th><th>Out</th><th class="r">Hours</th><th class="r">Late</th><th>Flags</th></tr></thead><tbody>${days.map(d => `<tr class="click" data-act="person" data-id="${d.user_id}">
    <td><b>${esc(d.full_name || 'Unnamed')}</b> <span class="mut sm">${esc(d.emp_code || '')}</span></td>${store ? '' : `<td>${esc(d.store_name || '–')}</td>`}<td>${pill(d.status)}</td>
    <td class="num">${tm(d.first_in)}</td><td class="num">${tm(d.last_out)}</td><td class="r num">${hm(d.worked_min)}</td><td class="r num">${d.late_mark ? d.late_min + ' m' : ''}</td>
    <td>${d.out_of_fence ? '<span class="pill bad">Outside store</span> ' : ''}${d.manual ? '<span class="pill warn">Corrected</span>' : ''}</td></tr>`).join('')}</tbody></table></div>
  <div class="mut sm" style="margin-top:8px">Tap a person to see their photos and location, or to correct a missed punch.</div>` : `<div class="card empty">No one is on the roster ${store ? 'for this store' : ''} yet.${isAdmin() ? ' Add people under Setup.' : ''}</div>`}`;
  $('#tDate').onchange = ev => { if (ev.target.value) { S.teamDate = ev.target.value; go('team'); } };
  if ($('#tStore')) $('#tStore').onchange = ev => { S.teamStore = ev.target.value; go('team'); };
}
async function openPerson(uid) {
  const d = S.teamDays[uid]; if (!d) return;
  openModal(`<div class="row"><div class="grow"><h2>${esc(d.full_name || 'Unnamed')}</h2><div class="mut sm">${esc(dshort(S.teamDate))} · ${esc(d.store_name || '')}</div></div><button class="btn sm" type="button" data-act="close">Close</button></div><div id="pBody" class="empty">Loading…</div>`);
  try {
    const ps = await rows(sb.from('att_punches').select('*').eq('user_id', uid).eq('work_date', S.teamDate).order('at'));
    const urls = {};
    await Promise.all(ps.filter(p => p.selfie_path).map(async p => { const r = await sb.storage.from('attendance').createSignedUrl(p.selfie_path, 600); if (r.data) urls[p.id] = r.data.signedUrl; }));
    const body = $('#pBody'); if (!body) return;
    body.className = '';
    body.innerHTML = `<div style="margin:10px 0">${pill(d.status)}</div>${dayDetail(d)}
      <h3 style="margin:16px 0 4px">Punches</h3>
      ${ps.length ? `<ul class="tl">${ps.map(p => `<li class="row top">${urls[p.id] ? `<img class="selfie" src="${esc(urls[p.id])}" alt="Punch photo">` : `<div class="selfie mut sm c" style="display:flex;align-items:center;padding:4px">${p.source === 'self' && !p.selfie_path ? 'Photo removed after 90 days' : ''}</div>`}
        <div class="grow"><b>${p.kind === 'in' ? 'In' : 'Out'} · <span class="num">${tm(p.at)}</span></b>
        <div class="sm mut">${p.source === 'manual' ? `Added by ${esc(personName(p.created_by))}: ${esc(p.note || '')}` : `${p.distance_m != null ? Math.round(p.distance_m) + ' m from store' : 'Store location not set'}${p.accuracy_m != null ? ' · GPS ±' + Math.round(p.accuracy_m) + ' m' : ''}`}</div>
        ${p.in_fence === false ? '<span class="pill bad">Outside store</span>' : ''}
        ${p.lat != null ? `<div class="sm"><a href="https://www.google.com/maps?q=${p.lat},${p.lng}" target="_blank" rel="noopener noreferrer">Open on map</a></div>` : ''}
        ${isAdmin() ? `<button class="btn sm danger" type="button" data-act="delPunch" data-id="${p.id}" data-uid="${uid}" style="margin-top:6px">Remove</button>` : ''}</div></li>`).join('')}</ul>` : '<div class="mut sm">No punches on this day.</div>'}
      ${uid === S.me.uid && !isAdmin() ? '' : `<h3 style="margin:16px 0 0">Correct a missed punch</h3>
      <form id="mpForm"><div class="grid2"><div><label for="mpKind">Punch</label><select id="mpKind"><option value="in">In</option><option value="out">Out</option></select></div><div><label for="mpTime">Time</label><input type="time" id="mpTime" required></div></div>
        <label for="mpNote">Reason</label><input id="mpNote" required maxlength="200" placeholder="For example: phone was dead, confirmed by store manager">
        <div class="err" id="mpErr" role="alert"></div><button class="btn pri" type="submit">Add punch</button></form>`}`;
    const f = $('#mpForm');
    if (f) f.onsubmit = async ev => {
      ev.preventDefault(); $('#mpErr').textContent = '';
      try {
        await rpc('att_manual_punch', { p_user: uid, p_kind: $('#mpKind').value, p_at: `${S.teamDate}T${$('#mpTime').value}:00+05:30`, p_note: $('#mpNote').value });
        toast('Punch added'); closeModal(); go('team');
      } catch (e) { $('#mpErr').textContent = e.message; }
    };
  } catch (e) { const b = $('#pBody'); if (b) b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

// ---------- Reports ----------
async function viewReports(m) {
  const store = isAdmin() ? (S.repStore || null) : emp().store_id;
  const from = S.month, to = monthEnd(S.month);
  const [pay, days] = await Promise.all([rpc('att_payroll', { p_from: from, p_to: to, p_store: store }), rpc('att_days', { p_from: from, p_to: to, p_store: store })]);
  S.pay = pay; S.repDays = days;
  const lates = {};
  days.filter(d => d.late_mark).forEach(d => { (lates[d.user_id] = lates[d.user_id] || { name: d.full_name, store: d.store_name, list: [] }).list.push(d); });
  const lateRows = Object.values(lates).sort((a, b) => b.list.length - a.list.length);
  const lateCard = isAdmin() && lateRows.length ? `<div class="card" style="border-color:var(--warn)"><h3>Late marks to review (${lateRows.length} ${lateRows.length === 1 ? 'person' : 'people'})</h3>
    <p class="mut sm" style="margin:4px 0 8px">Late marks do not change payable days. They are listed here for you to look into and decide.</p>
    <ul class="tl">${lateRows.map(r => `<li class="row top wrap"><div class="grow"><b>${esc(r.name || 'Unnamed')}</b> <span class="mut sm">${esc(r.store || '')}</span>
      <div class="sm mut">${r.list.map(d => `${esc(dshort(d.day).replace(/^\w+, /, ''))} (${d.late_min} min)`).join(' · ')}</div></div>
      <span class="pill warn">${r.list.length} late · ${r.list.reduce((t, d) => t + d.late_min, 0)} min</span></li>`).join('')}</ul></div>` : '';
  m.innerHTML = `${monthBar('reports')}
  <div class="row wrap" style="margin-bottom:12px">${isAdmin() ? `<select id="rStore" style="width:auto">${storeOptions(S.repStore, true)}</select>` : `<b>${esc(S.me.store ? S.me.store.name : '')}</b>`}<span class="grow"></span><button class="btn pri" type="button" data-act="xlsx" ${pay.length ? '' : 'disabled'}>Download Excel</button></div>
  ${lateCard}
  ${pay.length ? `<div class="tw"><table><thead><tr><th>Name</th><th>Store</th><th class="r">Present</th><th class="r">Paid leave</th><th class="r">Unpaid leave</th><th class="r">Weekly off</th><th class="r">Holiday</th><th class="r">Absent</th><th class="r">Payable days</th><th class="r">Late marks</th><th class="r">Overtime</th><th class="r">Missed out</th></tr></thead><tbody>${pay.map(p => `<tr>
    <td><b>${esc(p.full_name || 'Unnamed')}</b> <span class="mut sm">${esc(p.emp_code || '')}</span></td><td>${esc(p.store_name || '–')}</td>
    <td class="r num">${num(p.present)}</td><td class="r num">${num(p.paid_leave)}</td><td class="r num">${num(p.unpaid_leave)}</td><td class="r num">${num(p.weekly_offs)}</td><td class="r num">${num(p.holidays)}</td><td class="r num">${num(p.absent)}</td>
    <td class="r num"><b>${num(p.payable_days)}</b></td><td class="r num">${p.late_marks}</td><td class="r num">${p.ot_minutes ? hm(p.ot_minutes) : ''}</td><td class="r num">${p.missed_punches || ''}</td></tr>`).join('')}</tbody></table></div>
  <div class="mut sm" style="margin-top:8px">Payable days = present + paid leave + weekly offs + holidays. Late marks are counted but do not reduce payable days. A day with no out-punch is counted as present and listed under Missed out so it can be corrected. ${to > S.me.today ? 'This month is still running, so numbers are up to today.' : ''}</div>` : '<div class="card empty">No one on the roster for this selection.</div>'}`;
  if ($('#rStore')) $('#rStore').onchange = ev => { S.repStore = ev.target.value; go('reports'); };
}
async function downloadXlsx() {
  const store = isAdmin() ? (S.repStore || null) : emp().store_id, from = S.month, to = monthEnd(S.month);
  const days = S.repDays || await rpc('att_days', { p_from: from, p_to: to, p_store: store });
  const n = +to.slice(8), hrs = v => v ? Math.round(v / 6) / 10 : 0;
  const summary = [['Emp code', 'Name', 'Store', 'Present', 'Paid leave', 'Unpaid leave', 'Weekly offs', 'Holidays', 'Absent', 'Payable days', 'Late marks', 'Late minutes', 'Overtime hours', 'Missed out-punches', 'Days counted']]
    .concat(S.pay.map(p => [p.emp_code || '', p.full_name || '', p.store_name || '', +p.present, +p.paid_leave, +p.unpaid_leave, +p.weekly_offs, +p.holidays, +p.absent, +p.payable_days, p.late_marks, p.late_minutes, hrs(p.ot_minutes), p.missed_punches, p.days_counted]));
  const by = {};
  days.forEach(d => { (by[d.user_id] = by[d.user_id] || { r: d, s: {} }).s[+d.day.slice(8)] = d.status; });
  const grid = [['Emp code', 'Name', 'Store'].concat(Array.from({ length: n }, (_, i) => i + 1))]
    .concat(Object.values(by).map(o => [o.r.emp_code || '', o.r.full_name || '', o.r.store_name || ''].concat(Array.from({ length: n }, (_, i) => o.s[i + 1] || ''))));
  grid.push([], ['P present, HD half day, SH short hours, IN working now, MP no out-punch, L paid leave, LWP unpaid leave, HL half-day leave, WO weekly off, H holiday, A absent']);
  const detail = [['Date', 'Emp code', 'Name', 'Store', 'Status', 'In', 'Out', 'Hours', 'Late minutes', 'Overtime minutes', 'Outside store', 'Corrected by manager']]
    .concat(days.map(d => [d.day, d.emp_code || '', d.full_name || '', d.store_name || '', d.status, d.first_in ? tm(d.first_in) : '', d.last_out ? tm(d.last_out) : '', hrs(d.worked_min), d.late_min, d.ot_min, d.out_of_fence ? 'Yes' : '', d.manual ? 'Yes' : '']));
  const late = [['Date', 'Emp code', 'Name', 'Store', 'In', 'Minutes late']]
    .concat(days.filter(d => d.late_mark).map(d => [d.day, d.emp_code || '', d.full_name || '', d.store_name || '', tm(d.first_in), d.late_min]));
  const wb = XLSX.utils.book_new();
  [['Payroll summary', summary], ['Late marks to review', late], ['Daily grid', grid], ['Daily detail', detail]].forEach(([name, aoa]) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = aoa[0].map((h, i) => ({ wch: i < 4 && name !== 'Daily grid' ? 16 : name === 'Daily grid' && i > 2 ? 5 : Math.max(10, String(h).length + 2) }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  XLSX.writeFile(wb, `mulmul-attendance-${S.month.slice(0, 7)}.xlsx`);
}

// ---------- Setup (HR and admins) ----------
const hoursOf = m => Math.round(m / 6) / 10;
const FORMS = {
  stores: {
    table: 'att_stores', key: 'id', title: 'Store',
    fields: [['name', 'Store name', 'text', { req: 1 }], ['code', 'Store code', 'text'], ['latlng', 'Location (latitude, longitude)', 'latlng'],
      ['radius_m', 'Allowed distance from the store (metres)', 'number', { def: 150, min: 20, max: 5000 }], ['enforce_fence', 'Block punches from outside this distance', 'check', { def: true }], ['active', 'Active', 'check', { def: true }]],
    cols: [['Store', r => `<b>${esc(r.name)}</b> <span class="mut sm">${esc(r.code || '')}</span>`], ['Location', r => r.lat != null ? `<span class="pill ok">Set</span> <span class="mut sm">${r.radius_m} m${r.enforce_fence ? '' : ', not blocking'}</span>` : '<span class="pill warn">Not set</span>'], ['', r => r.active ? '' : '<span class="pill">Inactive</span>']]
  },
  shifts: {
    table: 'att_shifts', key: 'id', title: 'Shift',
    fields: [['name', 'Shift name', 'text', { req: 1 }], ['start_time', 'Starts', 'time', { req: 1 }], ['end_time', 'Ends', 'time', { req: 1 }], ['grace_min', 'Late after (minutes past start)', 'number', { def: 10, min: 0, max: 240 }],
      ['full_day_min', 'Hours needed for a full day', 'hours', { def: 480 }], ['half_day_min', 'Hours needed for a half day', 'hours', { def: 240 }], ['ot_after_min', 'Overtime counts after (minutes past shift length)', 'number', { def: 30, min: 0, max: 600 }], ['active', 'Active', 'check', { def: true }]],
    cols: [['Shift', r => `<b>${esc(r.name)}</b>`], ['Time', r => `${esc(r.start_time.slice(0, 5))} to ${esc(r.end_time.slice(0, 5))}`], ['Rules', r => `<span class="mut sm">late after ${r.grace_min} min · full day ${hoursOf(r.full_day_min)}h · half day ${hoursOf(r.half_day_min)}h</span>`]]
  },
  holidays: {
    table: 'att_holidays', key: 'id', title: 'Holiday', del: 1, order: 'day',
    fields: [['day', 'Date', 'date', { req: 1 }], ['name', 'Name', 'text', { req: 1 }], ['store_id', 'Applies to', 'select', { opts: () => [['', 'All stores']].concat(S.stores.map(s => [s.id, s.name])) }]],
    cols: [['Date', r => esc(dnice(r.day))], ['Holiday', r => `<b>${esc(r.name)}</b>`], ['Applies to', r => esc(r.store_id ? (S.stores.find(s => s.id === r.store_id) || {}).name || '' : 'All stores')]]
  },
  types: {
    table: 'att_leave_types', key: 'code', title: 'Leave type', order: 'sort',
    fields: [['code', 'Short code (cannot be changed later)', 'text', { req: 1, lockOnEdit: 1 }], ['name', 'Name', 'text', { req: 1 }], ['paid', 'Paid leave', 'check', { def: true }], ['yearly_quota', 'Days allowed per year (leave empty if not tracked)', 'number', { min: 0, max: 366, step: 0.5 }], ['active', 'Active', 'check', { def: true }]],
    cols: [['Type', r => `<b>${esc(r.name)}</b> <span class="mut sm">${esc(r.code)}</span>`], ['Paid', r => r.paid ? 'Paid' : 'Unpaid'], ['Per year', r => r.yearly_quota != null ? num(r.yearly_quota) + ' days' : '<span class="mut">Not tracked</span>'], ['', r => r.active ? '' : '<span class="pill">Inactive</span>']]
  },
  people: {
    table: 'att_employees', key: 'user_id', title: 'Person',
    fields: [['emp_code', 'Employee code', 'text'], ['store_id', 'Store', 'select', { opts: () => [['', 'Not set']].concat(S.stores.map(s => [s.id, s.name])) }], ['shift_id', 'Shift', 'select', { opts: () => [['', 'Not set']].concat(S.shifts.map(s => [s.id, s.name])) }],
      ['role', 'Role in attendance', 'select', { opts: () => [['staff', 'Staff'], ['manager', 'Store manager (sees and approves their store)'], ['hr', 'HR (sees and manages everything)']], def: 'staff' }],
      ['weekly_off', 'Weekly off', 'select', { opts: () => [['', 'None']].concat(DOW.map((d, i) => [String(i), d])), int: 1 }], ['joined_on', 'Count attendance from', 'date'], ['left_on', 'Last working day', 'date'], ['active', 'Can punch in', 'check', { def: true }]]
  }
};
async function viewSetup(m) {
  const k = S.setup, F = FORMS[k];
  const subs = [['people', 'Roster'], ['stores', 'Stores'], ['shifts', 'Shifts'], ['holidays', 'Holidays'], ['types', 'Leave types']];
  let body;
  if (k === 'people') {
    const [emps, profs] = await Promise.all([rows(sb.from('att_employees').select('*')), rpc('att_directory')]);
    const em = Object.fromEntries(emps.map(e => [e.user_id, e]));
    S.setupRows = em; S.people = Object.fromEntries(profs.map(p => [p.id, p]));
    const shname = id => (S.shifts.find(s => s.id === id) || {}).name || '';
    const roleName = { staff: 'Staff', manager: 'Store manager', hr: 'HR' };
    const onRoster = profs.filter(p => em[p.id]), notOn = profs.filter(p => p.active && !em[p.id]);
    const personRow = p => { const e = em[p.id]; return `<tr>
      <td><b>${esc(p.full_name || p.email)}</b> ${e.role !== 'staff' ? `<span class="pill ok">${roleName[e.role]}</span>` : ''} ${p.att_only ? '<span class="pill info">Attendance only</span>' : ''} ${e.active ? '' : '<span class="pill">Off</span>'} ${p.att_only && !p.joined_at ? `<span class="pill warn">Invite sent, not joined</span> <button class="btn sm" type="button" data-act="resend" data-id="${p.id}">Resend</button>` : ''}<div class="mut sm">${esc(p.email || '')}${e.emp_code ? ' · ' + esc(e.emp_code) : ''}</div></td>
      <td>${esc(shname(e.shift_id) || 'No shift')}</td><td>${e.weekly_off != null ? DOW[e.weekly_off] : '<span class="mut">None</span>'}</td>
      <td class="r"><button class="btn sm" type="button" data-act="edit" data-id="${p.id}">Edit</button></td></tr>`; };
    const group = (id, title, people, sub) => `<div class="card" style="padding:0;overflow:hidden">
      <div class="row wrap" style="padding:12px 14px;background:var(--soft2)"><div class="grow"><h3>${esc(title)}</h3><div class="mut sm">${people.length} ${people.length === 1 ? 'person' : 'people'}${sub ? ' · ' + sub : ''}</div></div>
        ${id ? `<button class="btn sm pri" type="button" data-act="invite" data-store="${id}">Add person to this store</button>` : ''}</div>
      ${people.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Name</th><th>Shift</th><th>Weekly off</th><th></th></tr></thead><tbody>${people.map(personRow).join('')}</tbody></table></div>` : '<div class="mut sm" style="padding:12px 14px">No one added to this store yet.</div>'}</div>`;
    const pick = S.rosterStore || '';
    const stores = S.stores.filter(s => (s.active || onRoster.some(p => em[p.id].store_id === s.id)) && (!pick || pick === s.id));
    const noStore = onRoster.filter(p => !em[p.id].store_id || !S.stores.some(s => s.id === em[p.id].store_id));
    body = `<div class="row wrap" style="margin-bottom:12px"><select id="rosterStore" style="width:auto;max-width:100%"><option value="">All stores (${onRoster.length} on roster)</option>${S.stores.filter(s => s.active).map(s => `<option value="${s.id}" ${s.id === pick ? 'selected' : ''}>${esc(s.name)} (${onRoster.filter(p => em[p.id].store_id === s.id).length})</option>`).join('')}</select>
      <span class="grow"></span><button class="btn pri" type="button" data-act="invite" data-store="${esc(pick)}">Add person</button></div>
    <div class="note" style="margin-bottom:12px">This is the roster, store by store. Add person sends an email so they can set a password; they can use Attendance only.</div>
    ${stores.map(s => { const ppl = onRoster.filter(p => em[p.id].store_id === s.id); const mg = ppl.filter(p => em[p.id].role === 'manager').map(p => p.full_name).join(', ');
      return group(s.id, s.name, ppl, mg ? 'Manager: ' + esc(mg) : (ppl.length ? '<span style="color:var(--warn)">No store manager set</span>' : '')); }).join('')}
    ${!pick && noStore.length ? group('', 'No store set', noStore, 'HR and head office') : ''}
    ${notOn.length ? `<details class="card"${onRoster.length ? '' : ' open'}><summary style="cursor:pointer;font-weight:600">Mulmul Threads people not on the roster (${notOn.length})</summary>
      <div class="mut sm" style="margin:6px 0 10px">These people already have a login. Tap Add to put one on a store's roster.</div>
      <ul class="tl">${notOn.map(p => `<li><div class="grow"><b>${esc(p.full_name || p.email)}</b><div class="mut sm">${esc(p.email || '')}</div></div><button class="btn sm" type="button" data-act="edit" data-id="${p.id}">Add</button></li>`).join('')}</ul></details>` : ''}`;
  } else {
    const data = await rows(sb.from(F.table).select('*').order(F.order || 'name'));
    S.setupRows = Object.fromEntries(data.map(r => [String(r[F.key]), r]));
    if (k === 'stores') S.stores = data; if (k === 'shifts') S.shifts = data; if (k === 'types') S.types = data;
    body = `<div class="row" style="margin-bottom:12px"><span class="grow"></span><button class="btn pri" type="button" data-act="edit" data-id="">Add ${F.title.toLowerCase()}</button></div>
    ${data.length ? `<div class="tw"><table><thead><tr>${F.cols.map(c => `<th>${c[0]}</th>`).join('')}<th></th></tr></thead><tbody>${data.map(r => `<tr>${F.cols.map(c => `<td>${c[1](r)}</td>`).join('')}<td class="r"><button class="btn sm" type="button" data-act="edit" data-id="${esc(r[F.key])}">Edit</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="card empty">Nothing here yet.</div>`}`;
  }
  S.setupDraw = () => { const el = $('#rosterStore'); if (el) el.onchange = ev => { S.rosterStore = ev.target.value; go('setup'); }; };
  m.innerHTML = `<div class="row wrap" style="margin-bottom:14px">${subs.map(([s, n]) => `<button class="btn sm ${s === k ? 'pri' : ''}" type="button" data-act="sub" data-k="${s}">${n}</button>`).join('')}</div>${body}`;
  S.setupDraw();
}
function openEdit(id) {
  const k = S.setup, F = FORMS[k], row = id ? S.setupRows[id] : null, isNew = !row;
  const val = (f, o) => row ? row[f] : (o && o.def !== undefined ? o.def : '');
  const field = ([f, label, type, o]) => {
    o = o || {}; const v = val(f, o), idn = 'f_' + f;
    if (type === 'check') return `<label class="chk" style="margin-top:12px"><input type="checkbox" id="${idn}" ${v ? 'checked' : ''}> ${esc(label)}</label>`;
    if (type === 'select') return `<label for="${idn}">${esc(label)}</label><select id="${idn}">${o.opts().map(([a, b]) => `<option value="${esc(a)}" ${String(v == null ? '' : v) === String(a) ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>`;
    if (type === 'latlng') return `<label for="${idn}">${esc(label)}</label><div class="row"><input id="${idn}" placeholder="28.5494, 77.2501" value="${row && row.lat != null ? row.lat + ', ' + row.lng : ''}"><button class="btn sm" type="button" data-act="here">Use where I am now</button></div><div class="mut sm" style="margin-top:4px">Stand inside the store and tap the button, or paste the two numbers from Google Maps (press and hold on the store).</div>`;
    const value = type === 'hours' ? hoursOf(v || 0) : type === 'time' && v ? String(v).slice(0, 5) : v == null ? '' : v;
    return `<label for="${idn}">${esc(label)}</label><input id="${idn}" type="${type === 'hours' ? 'number' : type}" ${type === 'hours' ? 'step="0.5" min="0.5" max="24"' : ''} ${o.min != null ? `min="${o.min}"` : ''} ${o.max != null ? `max="${o.max}"` : ''} ${o.step ? `step="${o.step}"` : ''} ${o.req ? 'required' : ''} ${o.lockOnEdit && !isNew ? 'disabled' : ''} value="${esc(value)}">`;
  };
  const who = k === 'people' ? personName(id) : '';
  openModal(`<div class="row"><h2 class="grow">${k === 'people' ? esc(who) : (isNew ? 'Add ' : 'Edit ') + F.title.toLowerCase()}</h2><button class="btn sm" type="button" data-act="close">Cancel</button></div>
    <form id="edForm">${F.fields.map(field).join('')}<div class="err" id="edErr" role="alert"></div>
    <div class="row" style="margin-top:6px"><button class="btn pri" type="submit">Save</button>${F.del && !isNew ? '<button class="btn danger" type="button" id="edDel">Delete</button>' : ''}</div></form>`);
  $('#edForm').onsubmit = async ev => {
    ev.preventDefault(); $('#edErr').textContent = '';
    try {
      const rec = {};
      for (const [f, , type, o0] of F.fields) {
        const o = o0 || {}, el = $('#f_' + f);
        if (type === 'check') rec[f] = el.checked;
        else if (type === 'latlng') {
          const t = el.value.trim();
          if (!t) { rec.lat = null; rec.lng = null; }
          else { const mm = t.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/); if (!mm || Math.abs(+mm[1]) > 90 || Math.abs(+mm[2]) > 180) throw new Error('Location should look like 28.5494, 77.2501');
            // Indian stores: latitude is the smaller number (8 to 37), longitude the bigger (68 to 97). Catch the two typed the wrong way round.
            if (+mm[1] > 60 && +mm[2] < 40) throw new Error(`These look reversed. Latitude comes first: ${mm[2]}, ${mm[1]}`);
            rec.lat = +mm[1]; rec.lng = +mm[2]; }
        }
        else if (type === 'hours') rec[f] = Math.round(+el.value * 60);
        else if (type === 'number') rec[f] = el.value === '' ? null : +el.value;
        else if (type === 'select') rec[f] = el.value === '' ? null : (o.int ? +el.value : el.value);
        else rec[f] = el.value.trim() === '' ? null : el.value.trim();
      }
      if (k === 'people') rec.user_id = id;
      if (k === 'types' && isNew) rec.code = (rec.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      let q;
      if (k === 'people') q = sb.from(F.table).upsert(rec, { onConflict: 'user_id' });
      else if (isNew) q = sb.from(F.table).insert(rec);
      else { if (k === 'types') delete rec.code; q = sb.from(F.table).update(rec).eq(F.key, id); }
      const { error } = await q;
      if (error) throw new Error(/duplicate|unique/i.test(error.message) ? 'That name or code is already used.' : /check constraint/i.test(error.message) ? 'Check the values: the end must be after the start, and half-day hours cannot be more than full-day hours.' : error.message);
      closeModal(); toast('Saved');
      if (id === S.me.uid || k !== 'people') await loadBase();
      go('setup');
    } catch (e) { $('#edErr').textContent = e.message; }
  };
  if ($('#edDel')) $('#edDel').onclick = async () => {
    const { error } = await sb.from(F.table).delete().eq(F.key, id);
    if (error) { $('#edErr').textContent = error.message; return; }
    closeModal(); toast('Deleted'); go('setup');
  };
}

async function sendInvite(payload) {
  const { data } = await sb.auth.getSession();
  if (!data || !data.session) throw new Error('Sign in again to continue');
  const r = await fetch(`${SB_URL}/functions/v1/att-invite`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}`, apikey: SB_KEY }, body: JSON.stringify(payload) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || 'Could not add this person. Try again.');
  return out;
}
function inviteResult(out, email) {
  if (out.link) openModal(`<div class="row"><h2 class="grow">Invite link</h2><button class="btn sm" type="button" data-act="close">Close</button></div>
    <p class="mut sm">The email could not be sent, so send this one-time link to ${esc(email)} yourself. It lets them set their password.</p>
    <textarea rows="4" readonly id="invLink">${esc(out.link)}</textarea><button class="btn pri" type="button" data-act="copyLink" style="margin-top:10px">Copy link</button>`);
  else toast(out.existing ? 'Already has an account, added to the roster' : `Invite sent to ${email}`);
}
function openInvite(storeId) {
  const opt = (list, sel) => list.map(([a, b]) => `<option value="${esc(a)}" ${a === sel ? 'selected' : ''}>${esc(b)}</option>`).join('');
  openModal(`<div class="row"><h2 class="grow">Add person</h2><button class="btn sm" type="button" data-act="close">Cancel</button></div>
    <form id="invForm">
      <label for="i_name">Full name</label><input id="i_name" required maxlength="120" autocomplete="off">
      <label for="i_email">Email</label><input id="i_email" type="email" required maxlength="200" autocomplete="off">
      <div class="mut sm" style="margin-top:4px">A personal email is fine. They get a link to set their own password.</div>
      <label for="i_store">Store</label><select id="i_store" required><option value="">Choose a store</option>${opt(S.stores.filter(x => x.active).map(x => [x.id, x.name]), storeId || '')}</select>
      <div class="grid2"><div><label for="i_role">Role</label><select id="i_role">${opt([['staff', 'Staff'], ['manager', 'Store manager'], ['hr', 'HR']], 'staff')}</select></div>
        <div><label for="i_shift">Shift</label><select id="i_shift">${opt(S.shifts.filter(x => x.active).map(x => [x.id, x.name]), (S.shifts[0] || {}).id)}</select></div></div>
      <div class="grid2"><div><label for="i_wo">Weekly off</label><select id="i_wo">${opt([['', 'None']].concat(DOW.map((d, i) => [String(i), d])), '')}</select></div>
        <div><label for="i_code">Employee code</label><input id="i_code" maxlength="40" autocomplete="off"></div></div>
      <div class="err" id="invErr" role="alert"></div><button class="btn pri" type="submit" id="invGo">Add and send invite</button>
    </form>`);
  $('#invForm').onsubmit = async ev => {
    ev.preventDefault(); $('#invErr').textContent = ''; $('#invGo').disabled = true;
    const email = $('#i_email').value.trim();
    try {
      const out = await sendInvite({ full_name: $('#i_name').value, email, store_id: $('#i_store').value, shift_id: $('#i_shift').value || null, role: $('#i_role').value,
        weekly_off: $('#i_wo').value === '' ? null : +$('#i_wo').value, emp_code: $('#i_code').value, joined_on: S.me.today });
      closeModal(); await go('setup'); inviteResult(out, email);
    } catch (e) { $('#invErr').textContent = e.message; $('#invGo').disabled = false; }
  };
}

const VIEWS = { today: viewToday, mine: viewMine, leave: viewLeave, team: viewTeam, reports: viewReports, setup: viewSetup };

// ---------- clicks ----------
document.addEventListener('click', async ev => {
  const tab = ev.target.closest('[data-tab]'); if (tab) return go(tab.dataset.tab);
  const el = ev.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act;
  try {
    if (a === 'close') closeModal();
    else if (a === 'punch') openPunch(el.dataset.kind);
    else if (a === 'month') { S.month = addMonth(S.month, +el.dataset.n); go(el.dataset.key); }
    else if (a === 'day') { const d = S.mineDays[el.dataset.day]; openModal(`<div class="row"><div class="grow"><h2>${esc(dshort(d.day))}</h2></div><button class="btn sm" type="button" data-act="close">Close</button></div><div style="margin-top:10px">${pill(d.status)}</div>${dayDetail(d)}`); }
    else if (a === 'lvCancel') { await rpc('att_leave_cancel', { p_id: el.dataset.id }); toast('Request cancelled'); go('leave'); }
    else if (a === 'lvDecide') { el.disabled = true; await rpc('att_leave_decide', { p_id: el.dataset.id, p_approve: el.dataset.ok === '1', p_note: null }); toast(el.dataset.ok === '1' ? 'Leave approved' : 'Leave rejected'); go('team'); }
    else if (a === 'person') openPerson(el.dataset.id);
    else if (a === 'delPunch') { if (el.dataset.sure) { await rpc('att_delete_punch', { p_id: el.dataset.id }); toast('Punch removed'); closeModal(); go('team'); } else { el.dataset.sure = '1'; el.textContent = 'Tap again to remove'; } }
    else if (a === 'xlsx') { el.disabled = true; await downloadXlsx(); el.disabled = false; }
    else if (a === 'sub') { S.setup = el.dataset.k; go('setup'); }
    else if (a === 'edit') openEdit(el.dataset.id);
    else if (a === 'invite') openInvite(el.dataset.store);
    else if (a === 'resend') {
      const p = S.people[el.dataset.id], e = S.setupRows[el.dataset.id] || {};
      el.disabled = true;
      const out = await sendInvite({ full_name: p.full_name, email: p.email, store_id: e.store_id, shift_id: e.shift_id, role: e.role, weekly_off: e.weekly_off, emp_code: e.emp_code, joined_on: e.joined_on });
      inviteResult(out, p.email); el.disabled = false;
    }
    else if (a === 'copyLink') { await navigator.clipboard.writeText($('#invLink').value); toast('Link copied'); }
    else if (a === 'here') {
      el.textContent = 'Finding…';
      navigator.geolocation.getCurrentPosition(p => { $('#f_latlng').value = `${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}`; el.textContent = `Set (accurate to ${Math.round(p.coords.accuracy)} m)`; },
        () => { el.textContent = 'Could not get location'; }, { enableHighAccuracy: true, timeout: 20000 });
    }
  } catch (e) { toast(e.message); el.disabled = false; }
});

// ---------- sign-in ----------
let started = false;
function showGate(msg, denied) {
  $('#app').hidden = true; $('#gate').hidden = false;
  $('#gateForm').hidden = !!denied; $('#gateGoogle').hidden = !!denied; $('#gateOr').hidden = !!denied; $('#gateOut').hidden = !denied;
  $('#pwForm').hidden = true; $('#gateForgot').hidden = !!denied;
  $('#gateLead').textContent = denied ? 'You are signed in, but you have not been added to Attendance yet, or your access is switched off. Ask HR.' : 'Sign in with your Mulmul account.';
  $('#gateMsg').textContent = msg || '';
}
function showSetPassword() {
  $('#app').hidden = true; $('#gate').hidden = false;
  ['#gateForm', '#gateGoogle', '#gateOr', '#gateOut', '#gateForgot'].forEach(q => { $(q).hidden = true; });
  $('#pwForm').hidden = false; $('#gateLead').textContent = 'Welcome. Choose a password for Mulmul Attendance.'; $('#gateMsg').textContent = '';
}
async function enter() {
  if (needPassword) return showSetPassword();
  if (started) return;
  started = true;
  try { await loadBase(); }
  catch (e) { started = false; return showGate(/sign in first/i.test(e.message) ? '' : 'Could not load. Check your internet and try again.', /sign in first/i.test(e.message)); }
  if (location.hash.includes('access_token')) history.replaceState(null, '', location.pathname);
  $('#gate').hidden = true; $('#app').hidden = false;
  // Usage tracking: record one open per browser session, so founders and admins can see which apps are used.
  try { if (sessionStorage.getItem('mm_open') !== S.me.uid) { sessionStorage.setItem('mm_open', S.me.uid); sb.rpc('log_app_open', { p_app: 'attendance' }).then(() => {}, () => {}); } } catch (e) {}
  go(emp() && emp().active ? 'today' : canTeam() ? 'team' : 'today');
}
$('#gateForm').onsubmit = async ev => {
  ev.preventDefault(); $('#gateMsg').textContent = ''; $('#gateGo').disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $('#gateEmail').value.trim(), password: $('#gatePass').value });
  $('#gateGo').disabled = false;
  if (error) $('#gateMsg').textContent = /invalid/i.test(error.message) ? 'Email or password is not right.' : error.message;
};
$('#gateGoogle').onclick = async () => { const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } }); if (error) $('#gateMsg').textContent = error.message; };
$('#pwForm').onsubmit = async ev => {
  ev.preventDefault(); $('#gateMsg').textContent = '';
  const a = $('#pw1').value, b = $('#pw2').value;
  if (a.length < 8) { $('#gateMsg').textContent = 'Use at least 8 characters.'; return; }
  if (a !== b) { $('#gateMsg').textContent = 'The two passwords do not match.'; return; }
  $('#pwGo').disabled = true;
  const { error } = await sb.auth.updateUser({ password: a });
  $('#pwGo').disabled = false;
  if (error) { $('#gateMsg').textContent = error.message; return; }
  await sb.rpc('mark_joined');
  needPassword = false; history.replaceState(null, '', location.pathname); enter();
};
$('#gateForgot').onclick = async () => {
  const email = $('#gateEmail').value.trim();
  if (!email) { $('#gateMsg').textContent = 'Type your email above first, then tap Forgot password.'; return; }
  await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  $('#gateMsg').textContent = 'If this email has an account, a link to set a new password is on its way.';
};
const signOut = async () => { await sb.auth.signOut(); location.reload(); };
$('#gateOut').onclick = signOut; $('#signOut').onclick = signOut;
// Theme button: Auto follows the device; Light and Dark are remembered on this device. boot.js applies the choice.
$('#themeBtn').textContent = { auto: 'Auto', light: 'Light', dark: 'Dark' }[themeChoice];
$('#themeBtn').onclick = () => { const n = { auto: 'light', light: 'dark', dark: 'auto' }[themeChoice]; try { n === 'auto' ? localStorage.removeItem('theme') : localStorage.setItem('theme', n); } catch (e) {} location.reload(); };
$('#refresh').onclick = async () => { try { await loadBase(); go(S.tab); toast('Up to date'); } catch (e) { toast(e.message); } };
sb.auth.onAuthStateChange((evn, session) => { if (evn === 'PASSWORD_RECOVERY') needPassword = true; if (session) setTimeout(enter, 0); else if (!started) showGate(); });
sb.auth.getSession().then(({ data }) => {
  if (data && data.session) enter();
  else showGate(linkError ? 'That link has expired or was already used. Ask HR to resend your invite, or use Forgot password.' : '');
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
