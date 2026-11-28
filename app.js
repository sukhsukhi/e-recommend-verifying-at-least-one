/* Sector13 Track Manager — all data is stored on this device (localStorage).
   Use Settings → Backup regularly so nothing is lost if the phone is changed or cleared. */
'use strict';

const KEY = 'sector13-data-v1';

function defaultState() {
  return {
    version: 1,
    settings: {
      name: 'Sector13',
      currency: '£',
      entryTypes: [
        { name: 'Full day', fee: 15 },
        { name: 'Half day', fee: 10 },
        { name: 'Junior', fee: 8 },
        { name: 'Member', fee: 10 },
        { name: 'Free / guest', fee: 0 },
      ],
      incomeCats: ['Track entries', 'Shop sales', 'Private hire', 'Membership', 'Sponsorship', 'Raffle / event', 'Other income'],
      expenseCats: ['Rent', 'Electricity', 'Food & drink for the track', 'Track surface / carpet', 'Barriers & layout', 'Equipment', 'Insurance', 'Repairs', 'Marketing', 'Prizes & trophies', 'Cleaning', 'Software & subscriptions', 'Fuel / travel', 'Other expense'],
      sessionTypes: ['Open day', 'Open practice', 'Club night', 'Competition', 'Layout day', 'Private hire', 'Beginners / taster', 'Other'],
      partners: ['Sukh', 'Dylan'],
      dataVersion: 3,
      stockCats: ['Tyres', 'Pinions', 'Spur gears', 'Bodies', 'Bearings', 'Electronics', 'Batteries', 'Spares', 'Tools', 'Drinks & snacks', 'Merch', 'Other'],
      lastBackup: null,
    },
    accounts: [
      { id: 'cash', name: 'Cash', opening: 0, takesPayments: true },
      { id: 'paypal', name: 'PayPal', opening: 0, takesPayments: true },
      { id: 'bank', name: 'Bank', opening: 0, takesPayments: false },
    ],
    sessions: [], entries: [], drivers: [], txns: [], items: [], moves: [], tasks: [],
  };
}

let S = load();
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const st = mergeState(JSON.parse(raw)); migrate(st); return st;
    }
  } catch (e) { console.error(e); }
  return defaultState();
}
// Older saved data has no dataVersion, so it is treated as version 1 and migrated.
function mergeState(d) { const base = defaultState(); return { ...base, ...d, settings: { ...base.settings, dataVersion: 1, ...(d.settings || {}) } }; }
function migrate(st) {
  const s = st.settings; const v = s.dataVersion || 1; if (v >= 3) return false;
  if (v < 3) {
    // v3: drivers pay by Cash or PayPal. Add a PayPal account and mark which accounts take customer payments.
    if (!st.accounts.some(a => a.id === 'paypal' || /paypal/i.test(a.name))) st.accounts.splice(1, 0, { id: 'paypal', name: 'PayPal', opening: 0, takesPayments: true });
    st.accounts.forEach(a => { if (a.takesPayments === undefined) a.takesPayments = a.id !== 'bank'; });
  }
  if (v >= 2) { s.dataVersion = 3; return true; }
  // v2: day types became editable. Days where the type was typed into the layout box get it moved across.
  for (const x of st.sessions || []) {
    const m = s.sessionTypes.find(n => n.toLowerCase() === String(x.layout || '').trim().toLowerCase());
    if (m) { x.type = m; x.layout = ''; }
  }
  if (!s.expenseCats.includes('Food & drink for the track')) s.expenseCats.splice(Math.min(2, s.expenseCats.length), 0, 'Food & drink for the track');
  s.dataVersion = 3; return true;
}
function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage blocked or full: cloud copy still saves */ } }
function save() { saveLocal(); if (Sync.db) { Sync.dirty = true; scheduleFlush(); } }

/* ---------- cloud sync (when opened as a Claude page) ----------
   Data is split into documents per list (and chunks of 500 rows) under the "track" collection.
   Only documents whose content changed are written. */
const SYNC_KEYS = ['accounts', 'sessions', 'entries', 'drivers', 'txns', 'items', 'moves', 'tasks'];
const CHUNK = 500;
const Sync = { db: null, status: 'local', dirty: false, writing: false, written: {}, timer: null, pendingRemote: null, loaded: false };
function setSync(status) { Sync.status = status; const el = document.getElementById('syncDot'); if (el) { el.dataset.s = status; el.title = syncText(); } const t = document.getElementById('syncText'); if (t) t.textContent = syncText(); }
function syncText() {
  return { local: 'Saved on this device only', loading: 'Connecting to your Claude account…', saving: 'Saving…', synced: 'Saved to your Claude account', offline: 'Can\'t reach your account — changes are kept on this device and will save when back online', error: 'Last save failed — will retry on your next change' }[Sync.status];
}
function docsFor(st) {
  const out = { settings: { v: st.settings } }; const meta = { version: 1, chunks: {} };
  for (const k of SYNC_KEYS) {
    const arr = st[k] || []; const n = Math.max(1, Math.ceil(arr.length / CHUNK)); meta.chunks[k] = n;
    for (let i = 0; i < n; i++) out[`${k}_${i}`] = { items: arr.slice(i * CHUNK, (i + 1) * CHUNK) };
  }
  out.meta = meta; return out;
}
function fromDocs(docs) {
  docs = JSON.parse(JSON.stringify(docs)); // snapshots are frozen; the app edits its own copy
  const meta = docs.meta; if (!meta || !meta.chunks) return null;
  const st = mergeState({ settings: docs.settings?.v || {} });
  for (const k of SYNC_KEYS) {
    const items = []; const n = meta.chunks[k] || 0;
    for (let i = 0; i < n; i++) { const d = docs[`${k}_${i}`]; if (!d) return null; items.push(...(d.items || [])); }
    st[k] = items;
  }
  return st;
}
function scheduleFlush() { clearTimeout(Sync.timer); Sync.timer = setTimeout(flush, 700); }
async function flush() {
  if (!Sync.db || !Sync.loaded) return;
  if (Sync.writing) { Sync.dirty = true; return; }
  Sync.writing = true; Sync.dirty = false; setSync('saving');
  const col = Sync.db.collection('track');
  const put = async (id, body) => {
    const j = JSON.stringify(body); if (Sync.written[id] === j) return;
    try { await col.doc(id).set(body); }
    catch (e) { if (e && e.code === 'unavailable') { await new Promise(r => setTimeout(r, 800 + Math.random() * 1200)); await col.doc(id).set(body); } else throw e; }
    Sync.written[id] = j;
  };
  try {
    const docs = docsFor(S);
    for (const [id, body] of Object.entries(docs)) if (id !== 'meta') await put(id, body);
    await put('meta', docs.meta);
    for (const id of Object.keys(Sync.written)) if (!(id in docs)) { await col.doc(id).delete(); delete Sync.written[id]; }
    setSync('synced');
  } catch (e) {
    Sync.dirty = true; setSync('error');
    toast(e && e.code === 'quota_exceeded' ? 'Your account storage is full — download a backup and remove old data' : 'Couldn\'t save to your account — will retry');
  } finally {
    Sync.writing = false;
    if (Sync.dirty && Sync.status !== 'error') scheduleFlush();
  }
}
function applyRemote(remote) { S = remote; saveLocal(); render(); }
async function startSync() {
  if (typeof window.claude === 'undefined' || !window.claude.use) return;
  let db = null; try { db = await window.claude.use('db'); } catch (e) { db = null; }
  if (!db) { setSync('local'); return; }
  Sync.db = db; setSync('loading');
  let timer = setTimeout(() => { if (!Sync.loaded) setSync('offline'); }, 10000);
  db.collection('track').onSnapshot(snap => {
    if (snap.metadata.hasPendingWrites || Sync.writing || Sync.dirty) return;
    const docs = {}; snap.docs.forEach(d => { docs[d.id] = d.data(); });
    if (!docs.meta) {
      if (snap.metadata.fromCache || Sync.loaded) return;
      // Account store is empty: upload whatever is on this device (if anything)
      clearTimeout(timer); Sync.loaded = true;
      if (S.sessions.length || S.items.length || S.txns.length || S.drivers.length) { Sync.dirty = true; flush(); } else setSync('synced');
      return;
    }
    const remote = fromDocs(docs); if (!remote) return; // another device is mid-save
    const migrated = migrate(remote);
    Sync.written = {}; for (const id in docs) Sync.written[id] = JSON.stringify(docs[id]);
    if (!snap.metadata.fromCache) { clearTimeout(timer); Sync.loaded = true; setSync('synced'); }
    if (JSON.stringify(remote) !== JSON.stringify(S)) {
      if (document.getElementById('modal').classList.contains('open')) Sync.pendingRemote = remote; else applyRemote(remote);
    }
    if (migrated && !snap.metadata.fromCache) { Sync.dirty = true; scheduleFlush(); }
  }, () => { clearTimeout(timer); setSync('offline'); });
}

/* In-page confirm (browser dialogs are blocked inside Claude) */
function ask(msg, { ok = 'OK', danger = false, input = null } = {}) {
  return new Promise(res => {
    const c = document.getElementById('confirm');
    c.innerHTML = `<div class="sheet"><p style="margin:4px 0 12px;font-size:16px">${esc(msg)}</p>${input ? `<input id="askInput" autocomplete="off" placeholder="${esc(input)}">` : ''}
      <div class="form-actions"><span class="grow"></span><button type="button" class="btn ghost" data-r="0">Cancel</button><button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(ok)}</button></div></div>`;
    c.classList.add('open');
    c.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
      const yes = b.dataset.r === '1'; const val = input ? document.getElementById('askInput').value : null;
      c.classList.remove('open'); c.innerHTML = ''; res(input ? (yes ? val : null) : yes);
    });
  });
}

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
const round2 = n => Math.round(n * 100) / 100;
const sum = (arr, f = x => x) => arr.reduce((a, x) => a + num(f(x)), 0);
function money(n, signed) {
  n = round2(num(n));
  const s = S.settings.currency + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return '−' + s;
  return signed && n > 0 ? '+' + s : s;
}
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const thisMonth = () => today().slice(0, 7);
const toDate = s => new Date(s + 'T12:00:00');
const fmtDate = (s, opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) => s ? toDate(s).toLocaleDateString('en-GB', opts) : '';
const fmtMonth = ym => toDate(ym + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
function dateBox(s) {
  const d = toDate(s);
  return `<div class="datebox ${s === today() ? 'today' : ''}"><div class="d">${d.getDate()}</div><div class="m">${d.toLocaleDateString('en-GB', { month: 'short' })}</div></div>`;
}
function toastUndo(msg, undo) {
  const t = $('#toast'); t.innerHTML = `<span>${esc(msg)}</span><button type="button">Undo</button>`; t.classList.add('show', 'has-btn');
  t.querySelector('button').onclick = () => { undo(); save(); render(); toast('Undone'); };
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show', 'has-btn'), 5000);
}
function toast(msg) {
  const t = $('#toast'); t.classList.remove('has-btn'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2000);
}
const byId = (arr, id) => arr.find(x => x.id === id);
const partners = () => (S.settings.partners && S.settings.partners.length ? S.settings.partners : ['Sukh', 'Dylan']);
const isPersonal = id => id === 'both' || String(id || '').startsWith('p:');
const accName = id => id === 'owed' ? 'Unpaid' : id === 'both' ? partners().join(' & ') : id === 'none' ? 'Not track money' : String(id || '').startsWith('p:') ? id.slice(2) : (byId(S.accounts, id)?.name || id);
const accChip = id => `<span class="chip ${id === 'owed' ? 'owed' : isPersonal(id) ? 'partner' : id === 'cash' ? 'cash' : id === 'paypal' ? 'paypal' : 'bank'}">${esc(accName(id))}</span>`;
// How drivers and shop customers can pay (accounts marked "takes payments"), plus Unpaid
const payOptions = (withOwed, current) => {
  const opts = S.accounts.filter(a => a.takesPayments || a.id === current).map(a => [a.id, a.name]);
  return [...(opts.length ? opts : S.accounts.map(a => [a.id, a.name])), ...(withOwed ? [['owed', 'Unpaid']] : [])];
};
const accOptions = (withOwed) => [...S.accounts.map(a => [a.id, a.name]), ...(withOwed ? [['owed', 'Unpaid']] : [])];
// Who paid for an expense or stock: a track account, one partner out of their own pocket, or all partners split equally
const payerOptions = () => [...S.accounts.map(a => [a.id, a.name]), ...partners().map(p => ['p:' + p, p]), ['both', partners().length === 2 ? 'Both 50/50' : 'All equally']];
const PAYER_HINT = () => `${partners().map(p => `<b>${esc(p)}</b>`).join(' / ')} = paid out of their own pocket. <b>Both</b> = split equally. It counts towards what each of you has put in.`;
const driverName = id => byId(S.drivers, id)?.name || 'Unknown driver';
const sessionLabel = s => s ? `${fmtDate(s.date, { day: 'numeric', month: 'short', year: 'numeric' })} · ${s.type}` : '';

/* ---------- derived data ---------- */
function itemQty(item) {
  let q = num(item.startQty);
  for (const m of S.moves) if (m.itemId === item.id) q += m.type === 'sell' ? -num(m.qty) : num(m.qty);
  return q;
}
// Every money movement in one list. Entries, stock buys/sales and manual transactions all feed it,
// so balances always agree with what was logged.
function ledger() {
  const L = [];
  for (const e of S.entries) {
    if (e.method === 'owed') continue;
    const s = byId(S.sessions, e.sessionId); if (!s) continue;
    L.push({ date: e.paidDate || s.date, acc: e.method, amt: num(e.amount), cat: 'Track entries', desc: `Entry — ${driverName(e.driverId)}`, sessionId: s.id, src: 'entry', id: e.id });
  }
  for (const m of S.moves) {
    const it = byId(S.items, m.itemId); const total = round2(num(m.qty) * num(m.unit));
    if (m.type === 'sell') L.push({ date: m.date, acc: m.method, amt: total, cat: 'Shop sales', desc: `Sold ${m.qty} × ${it?.name || 'item'}`, sessionId: m.sessionId, src: 'move', id: m.id, itemId: m.itemId });
    if (m.type === 'buy' && m.method) L.push({ date: m.date, acc: m.method, amt: -total, cat: 'Stock purchases', desc: `Bought ${m.qty} × ${it?.name || 'item'}${m.supplier ? ' — ' + m.supplier : ''}`, src: 'move', id: m.id, itemId: m.itemId });
  }
  for (const t of S.txns) {
    if (t.kind === 'in') L.push({ date: t.date, acc: t.account, amt: num(t.amount), cat: t.category, desc: t.note || t.category, sessionId: t.sessionId, src: 'txn', id: t.id });
    else if (t.kind === 'out') L.push({ date: t.date, acc: t.account, amt: -num(t.amount), cat: t.category, desc: t.note || t.category, sessionId: t.sessionId, src: 'txn', id: t.id });
    else if (t.kind === 'transfer') {
      L.push({ date: t.date, acc: t.account, amt: -num(t.amount), cat: 'Transfer', desc: `To ${accName(t.toAccount)}${t.note ? ' — ' + t.note : ''}`, src: 'txn', id: t.id, transfer: true });
      L.push({ date: t.date, acc: t.toAccount, amt: num(t.amount), cat: 'Transfer', desc: `From ${accName(t.account)}${t.note ? ' — ' + t.note : ''}`, src: 'txn', id: t.id, transfer: true });
    } else if (t.kind === 'contrib') {
      L.push({ date: t.date, acc: t.account, amt: num(t.amount), cat: 'Partner money in', desc: `${t.partner} put money in${t.note ? ' — ' + t.note : ''}`, src: 'txn', id: t.id, capital: true });
    } else if (t.kind === 'draw') {
      L.push({ date: t.date, acc: t.account, amt: -num(t.amount), cat: 'Partner money out', desc: `${t.partner} took money out — ${t.note || t.category || 'Personal use'}`, src: 'txn', id: t.id, capital: true });
    } else if (t.kind === 'adjust') {
      L.push({ date: t.date, acc: t.account, amt: num(t.amount), cat: 'Cash count adjustment', desc: t.note || 'Count adjustment', src: 'txn', id: t.id, adjust: true });
    }
  }
  return L.sort((a, b) => b.date.localeCompare(a.date));
}
function balances(L = ledger()) {
  const b = {}; for (const a of S.accounts) b[a.id] = num(a.opening);
  for (const r of L) if (r.acc in b) b[r.acc] += r.amt;
  return b;
}
function inPeriod(date, period) { return !period || period === 'all' || date.startsWith(period); }
function periodTotals(period, L = ledger()) {
  const rows = L.filter(r => !r.transfer && !r.capital && inPeriod(r.date, period));
  const income = sum(rows.filter(r => r.amt > 0), r => r.amt);
  const expenses = -sum(rows.filter(r => r.amt < 0), r => r.amt);
  return { rows, income, expenses, net: income - expenses };
}
function sessionStats(s) {
  const ents = S.entries.filter(e => e.sessionId === s.id);
  const sales = S.moves.filter(m => m.type === 'sell' && m.sessionId === s.id);
  const exps = S.txns.filter(t => t.sessionId === s.id && t.kind === 'out');
  const otherIn = S.txns.filter(t => t.sessionId === s.id && t.kind === 'in');
  const entryTotal = sum(ents, e => e.amount);
  const owed = sum(ents.filter(e => e.method === 'owed'), e => e.amount);
  const shop = sum(sales, m => num(m.qty) * num(m.unit));
  const shopCost = sum(sales, m => num(m.qty) * num(m.cost));
  const expTotal = sum(exps, t => t.amount);
  const other = sum(otherIn, t => t.amount);
  const cashIn = sum(ents.filter(e => e.method === 'cash'), e => e.amount) + sum(sales.filter(m => m.method === 'cash'), m => num(m.qty) * num(m.unit)) + sum(otherIn.filter(t => t.account === 'cash'), t => t.amount);
  const cashOut = sum(exps.filter(t => t.account === 'cash'), t => t.amount);
  return {
    ents, sales, exps, otherIn, drivers: ents.length, entryTotal, owed, shop, shopCost, expTotal, other,
    takings: entryTotal + shop + other, net: entryTotal + other + (shop - shopCost) - expTotal,
    expectedCash: num(s.float) + cashIn - cashOut,
  };
}
function driverStats(d) {
  const ents = S.entries.filter(e => e.driverId === d.id);
  const sess = ents.map(e => byId(S.sessions, e.sessionId)).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
  const buys = S.moves.filter(m => m.type === 'sell' && m.driverId === d.id);
  return {
    ents, visits: ents.length, last: sess[0]?.date, first: sess[sess.length - 1]?.date,
    spent: sum(ents.filter(e => e.method !== 'owed'), e => e.amount) + sum(buys, m => num(m.qty) * num(m.unit)),
    owed: sum(ents.filter(e => e.method === 'owed'), e => e.amount), buys,
  };
}
// What each partner has put into and taken out of the track
function partnerStats(period) {
  const P = partners(); const st = {};
  P.forEach(p => { st[p] = { paid: 0, deposited: 0, drawn: 0, settled: 0, rows: [] }; });
  const split = (payer, amt) => payer === 'both' ? P.map(p => [p, amt / P.length]) : String(payer || '').startsWith('p:') && st[payer.slice(2)] ? [[payer.slice(2), amt]] : [];
  for (const t of S.txns) {
    if (!inPeriod(t.date, period)) continue; const a = num(t.amount);
    if (t.kind === 'out') for (const [p, x] of split(t.account, a)) { st[p].paid += x; st[p].rows.push({ p, date: t.date, amt: x, title: t.note || t.category, meta: t.category + (t.account === 'both' ? ` · half of ${money(a)}` : ''), act: 'editTxn', id: t.id }); }
    if (t.kind === 'contrib' && st[t.partner]) { st[t.partner].deposited += a; st[t.partner].rows.push({ p: t.partner, date: t.date, amt: a, title: t.note || `Put into ${accName(t.account)}`, meta: `Money into ${accName(t.account)}`, act: 'editTxn', id: t.id }); }
    if (t.kind === 'draw' && st[t.partner]) { st[t.partner].drawn += a; st[t.partner].rows.push({ p: t.partner, date: t.date, amt: -a, title: t.note || t.category || 'Personal use', meta: `Taken from ${accName(t.account)} · ${t.category || 'Personal use'}`, act: 'editTxn', id: t.id }); }
    if (t.kind === 'settle') {
      if (st[t.partner]) { st[t.partner].settled += a; st[t.partner].rows.push({ p: t.partner, date: t.date, amt: a, title: `Paid ${t.toPartner} to even up`, meta: t.note || 'Settle-up', act: 'editTxn', id: t.id }); }
      if (st[t.toPartner]) { st[t.toPartner].settled -= a; st[t.toPartner].rows.push({ p: t.toPartner, date: t.date, amt: -a, title: `Received from ${t.partner} to even up`, meta: t.note || 'Settle-up', act: 'editTxn', id: t.id }); }
    }
  }
  for (const m of S.moves) {
    if (m.type !== 'buy' || !inPeriod(m.date, period)) continue; const total = num(m.qty) * num(m.unit);
    for (const [p, x] of split(m.method, total)) { st[p].paid += x; st[p].rows.push({ p, date: m.date, amt: x, title: `Stock: ${m.qty} × ${byId(S.items, m.itemId)?.name || 'item'}`, meta: 'Stock purchase' + (m.method === 'both' ? ` · half of ${money(total)}` : ''), act: 'editMove', id: m.id }); }
  }
  for (const p of P) { const x = st[p]; x.net = x.paid + x.deposited - x.drawn + x.settled; x.rows.sort((a, b) => b.date.localeCompare(a.date)); }
  return st;
}
function evenUp(st) {
  const P = partners(); if (P.length < 2) return '';
  const avg = sum(P, p => st[p].net) / P.length;
  if (P.length === 2) {
    const [a, b] = P; const diff = round2((st[a].net - st[b].net) / 2);
    if (Math.abs(diff) < 0.01) return 'You have both put in the same amount ✓';
    return diff > 0 ? `<b>${esc(b)}</b> owes <b>${esc(a)}</b> ${money(diff)} to be even` : `<b>${esc(a)}</b> owes <b>${esc(b)}</b> ${money(-diff)} to be even`;
  }
  return P.map(p => { const d = round2(st[p].net - avg); return `${esc(p)}: ${Math.abs(d) < 0.01 ? 'even' : d > 0 ? money(d) + ' over equal share' : money(-d) + ' under equal share'}`; }).join('<br>');
}

function findOrCreateDriver(name) {
  name = name.trim(); if (!name) return null;
  let d = S.drivers.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (!d) { d = { id: uid(), name, phone: '', car: '', notes: '', waiver: false, member: false, created: today() }; S.drivers.push(d); }
  return d;
}
const lowStock = () => S.items.filter(i => !i.archived && num(i.reorder) > 0 && itemQty(i) <= num(i.reorder));
const openTasks = () => S.tasks.filter(t => !t.done);
const sessionsSorted = () => [...S.sessions].sort((a, b) => b.date.localeCompare(a.date) || (b.start || '').localeCompare(a.start || ''));

/* ---------- modal form builder ---------- */
function fieldHtml(f) {
  if (f.type === 'row') return `<div class="form-row">${f.fields.map(fieldHtml).join('')}</div>`;
  if (f.type === 'html') return f.html;
  const id = 'f_' + f.name; const v = f.value ?? '';
  const req = f.required ? 'required' : '';
  let input;
  if (f.type === 'seg') {
    const opts = f.options.map(o => Array.isArray(o) ? o : [o, o]);
    const cur = opts.some(([ov]) => String(ov) === String(v)) ? v : opts[0][0];
    return `<div class="field"><label>${esc(f.label)}</label><div class="seg wrap" data-seg="${f.name}">${opts.map(([ov, ol]) => `<button type="button" data-v="${esc(ov)}" class="${String(ov) === String(cur) ? 'on' : ''}">${esc(ol)}</button>`).join('')}</div><input type="hidden" id="${id}" name="${f.name}" value="${esc(cur)}">${f.hint ? `<div class="hint">${f.hint}</div>` : ''}</div>`;
  }
  if (f.type === 'checkbox') return `<div class="field check"><input type="checkbox" id="${id}" name="${f.name}" ${v ? 'checked' : ''}><label for="${id}">${esc(f.label)}</label></div>`;
  if (f.type === 'select') input = `<select id="${id}" name="${f.name}" ${req}>${f.options.map(o => { const [ov, ol] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(ov)}" ${String(ov) === String(v) ? 'selected' : ''}>${esc(ol)}</option>`; }).join('')}</select>`;
  else if (f.type === 'textarea') input = `<textarea id="${id}" name="${f.name}" placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`;
  else {
    const list = f.list ? `list="${id}_l"` : '';
    const dl = f.list ? `<datalist id="${id}_l">${f.list.map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : '';
    const extra = f.type === 'number' ? `step="${f.step || '0.01'}" inputmode="decimal"` : '';
    input = `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(v)}" ${extra} ${list} ${req} placeholder="${esc(f.placeholder || '')}" autocomplete="off">${dl}`;
  }
  return `<div class="field"><label for="${id}">${esc(f.label)}</label>${input}${f.hint ? `<div class="hint">${f.hint}</div>` : ''}</div>`;
}
function flatFields(fields) { return fields.flatMap(f => f.type === 'row' ? flatFields(f.fields) : f.type === 'html' ? [] : [f]); }
function openForm({ title, fields, onSave, onDelete, saveLabel, onReady, again }) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
    <form id="mf" novalidate>${fields.map(fieldHtml).join('')}
    <div class="form-actions">${onDelete ? '<button type="button" class="btn danger" data-del>Delete</button>' : ''}<span class="grow"></span>
    ${again ? '<button class="btn" type="submit" data-again="1">Save + next</button>' : '<button type="button" class="btn ghost" data-close>Cancel</button>'}<button class="btn primary" type="submit">${esc(saveLabel || 'Save')}</button></div></form></div>`;
  m.classList.add('open'); m.setAttribute('aria-hidden', 'false');
  const form = $('#mf');
  const flat = flatFields(fields);
  const values = () => {
    const o = {};
    for (const f of flat) {
      const el = form.elements[f.name]; if (!el) continue;
      o[f.name] = f.type === 'checkbox' ? el.checked : f.type === 'number' ? (el.value === '' ? '' : num(el.value)) : el.value.trim();
    }
    return o;
  };
  form.onsubmit = async e => {
    e.preventDefault();
    for (const f of flat) if (f.required) { const el = form.elements[f.name]; if (!el.value.trim()) { el.focus(); toast(`${f.label} is required`); return; } }
    const next = again && e.submitter && e.submitter.dataset.again;
    if ((await onSave(values(), form)) === false) return;
    save(); closeModal(); render();
    if (next) again();
  };
  m.querySelectorAll('[data-seg]').forEach(g => g.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-v]'); if (!b) return;
    g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    const inp = form.elements[g.dataset.seg]; inp.value = b.dataset.v; inp.dispatchEvent(new Event('change'));
  }));
  m.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
  const del = m.querySelector('[data-del]');
  if (del) del.onclick = async () => {
    if (!(await ask('Delete this? This can\'t be undone.', { ok: 'Delete', danger: true }))) return;
    if ((await onDelete()) === false) return;
    save(); closeModal(); render();
  };
  if (onReady) onReady(form);
  const first = form.querySelector('input:not([type=checkbox]):not([type=date]):not([type=time]), select, textarea');
  if (first && matchMedia('(min-width: 640px)').matches) first.focus();
}
function closeModal() { const m = $('#modal'); m.classList.remove('open'); m.setAttribute('aria-hidden', 'true'); m.innerHTML = ''; if (Sync.pendingRemote) { const r = Sync.pendingRemote; Sync.pendingRemote = null; applyRemote(r); } }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

function openMenu(title, items) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet"><div class="sheet-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close>✕</button></div>
  <div class="list">${items.map((it, i) => `<div class="row" data-i="${i}"><span style="font-size:20px;width:26px;text-align:center">${it.icon || ''}</span><div class="main"><div class="title">${esc(it.label)}</div>${it.sub ? `<div class="meta">${esc(it.sub)}</div>` : ''}</div><span class="muted">›</span></div>`).join('')}</div></div>`;
  m.classList.add('open');
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelectorAll('[data-i]').forEach(r => r.onclick = () => { closeModal(); items[+r.dataset.i].run(); });
}

/* ---------- forms ---------- */
function sessionForm(s) {
  const isNew = !s; s = s || { id: uid(), date: today(), type: S.settings.sessionTypes[0] || 'Open day', start: '10:00', end: '17:00', float: '', status: 'open', notes: '', layout: '', weather: '' };
  openForm({
    title: isNew ? 'New track day' : 'Edit track day',
    fields: [
      { type: 'row', fields: [{ name: 'date', label: 'Date', type: 'date', value: s.date, required: true }, { name: 'type', label: 'Type of day', type: 'select', options: [...new Set([...S.settings.sessionTypes, s.type])], value: s.type }] },
      { type: 'row', fields: [{ name: 'start', label: 'Opens', type: 'time', value: s.start }, { name: 'end', label: 'Closes', type: 'time', value: s.end }] },
      { type: 'row', fields: [{ name: 'float', label: 'Cash float at start', type: 'number', value: s.float, placeholder: '0.00' }, { name: 'status', label: 'Status', type: 'select', options: [['planned', 'Planned'], ['open', 'Open / ran'], ['cancelled', 'Cancelled']], value: s.status }] },
      { name: 'layout', label: 'Track layout / surface', value: s.layout, placeholder: 'e.g. Layout B, fresh P-tile, swept', hint: 'Change the list of day types in Settings.' },
      { name: 'notes', label: 'Notes', type: 'textarea', value: s.notes, placeholder: 'Weather, incidents, feedback, what to change next time…' },
    ],
    onSave: v => {
      Object.assign(s, v);
      if (isNew) { S.sessions.push(s); setTimeout(() => go('#day/' + s.id), 0); }
    },
    onDelete: isNew ? null : () => {
      S.entries = S.entries.filter(e => e.sessionId !== s.id);
      S.moves.forEach(m => { if (m.sessionId === s.id) m.sessionId = ''; });
      S.txns.forEach(t => { if (t.sessionId === s.id) t.sessionId = ''; });
      S.sessions = S.sessions.filter(x => x.id !== s.id); go('#days');
    },
  });
}

function entryForm(sessionId, e, presetDriver) {
  const isNew = !e;
  const types = S.settings.entryTypes;
  const d0 = e ? byId(S.drivers, e.driverId) : presetDriver;
  e = e || { id: uid(), sessionId, driverId: d0?.id || '', type: d0?.member ? (types.find(t => t.name === 'Member')?.name || types[0].name) : types[0]?.name, amount: '', method: 'cash', note: '' };
  if (isNew) e.amount = types.find(t => t.name === e.type)?.fee ?? '';
  const names = S.drivers.map(d => d.name).sort();
  openForm({
    title: isNew ? 'Add driver entry' : 'Edit entry',
    fields: [
      { name: 'driver', label: 'Driver name', value: d0?.name || '', list: names, required: true, placeholder: 'Start typing…' },
      { name: 'type', label: 'Entry', type: 'seg', options: types.map(t => [t.name, `${t.name} ${money(t.fee).replace('.00', '')}`]), value: e.type },
      { name: 'method', label: 'Paid by', type: 'seg', options: payOptions(true, e.method), value: e.method, hint: 'Unpaid is tracked until they pay.' },
      { name: 'amount', label: 'Amount', type: 'number', value: e.amount },
      { name: 'waiver', label: 'Waiver / rules signed', type: 'checkbox', value: d0?.waiver },
      { name: 'note', label: 'Note', value: e.note, placeholder: 'Optional' },
    ],
    onReady: form => {
      form.elements.type.onchange = () => { const t = types.find(t => t.name === form.elements.type.value); if (t) form.elements.amount.value = t.fee; };
      form.elements.driver.onchange = () => { const d = S.drivers.find(x => x.name.toLowerCase() === form.elements.driver.value.trim().toLowerCase()); if (d) form.elements.waiver.checked = !!d.waiver; };
    },
    onSave: async v => {
      const existing = S.drivers.find(x => x.name.toLowerCase() === v.driver.toLowerCase());
      if (isNew && existing && S.entries.some(x => x.sessionId === sessionId && x.driverId === existing.id) && !(await ask(`${existing.name} is already booked in on this day. Add them again?`, { ok: 'Add again' }))) return false;
      const d = findOrCreateDriver(v.driver);
      if (v.waiver && !d.waiver) d.waiverDate = today();
      d.waiver = v.waiver;
      Object.assign(e, { driverId: d.id, type: v.type, amount: v.amount === '' ? 0 : v.amount, method: v.method, note: v.note });
      if (isNew) S.entries.push(e);
      toast(isNew ? `${d.name} added` : 'Saved');
    },
    onDelete: isNew ? null : () => { S.entries = S.entries.filter(x => x.id !== e.id); },
    again: isNew ? () => entryForm(sessionId) : null,
  });
}
// One tap: book a regular in with the same entry type and payment as last time
function quickEntry(sessionId, d) {
  const types = S.settings.entryTypes;
  const last = [...S.entries].reverse().find(e => e.driverId === d.id);
  const type = last && types.some(t => t.name === last.type) ? last.type : (d.member && types.some(t => t.name === 'Member') ? 'Member' : types[0].name);
  const fee = types.find(t => t.name === type)?.fee ?? 0;
  const method = last && last.method !== 'owed' && byId(S.accounts, last.method)?.takesPayments ? last.method : 'cash';
  const e = { id: uid(), sessionId, driverId: d.id, type, amount: fee, method, note: '' };
  S.entries.push(e); save(); render();
  toastUndo(`${d.name} in · ${money(fee)} ${accName(method)}`, () => { S.entries = S.entries.filter(x => x.id !== e.id); });
}
function quickSell(sessionId, it) {
  const s = byId(S.sessions, sessionId);
  const m = { id: uid(), type: 'sell', itemId: it.id, qty: 1, unit: num(it.price), cost: num(it.cost), method: 'cash', date: s ? s.date : today(), sessionId: sessionId || '', driverId: '' };
  S.moves.push(m); save(); render();
  toastUndo(`Sold 1 × ${it.name} · ${money(it.price)} cash`, () => { S.moves = S.moves.filter(x => x.id !== m.id); });
}

function itemForm(it) {
  const isNew = !it;
  it = it || { id: uid(), name: '', cat: S.settings.stockCats[0], sku: '', cost: '', price: '', startQty: 0, reorder: 2, supplier: '', notes: '' };
  openForm({
    title: isNew ? 'New stock item' : 'Edit stock item',
    fields: [
      { name: 'name', label: 'Item name', value: it.name, required: true, placeholder: 'e.g. DS Racing FFF Zero tyres' },
      { type: 'row', fields: [{ name: 'cat', label: 'Category', type: 'select', options: S.settings.stockCats, value: it.cat }, { name: 'sku', label: 'Code / size', value: it.sku, placeholder: 'e.g. 22T 48dp' }] },
      { type: 'row', fields: [{ name: 'cost', label: 'Cost price (each)', type: 'number', value: it.cost }, { name: 'price', label: 'Sell price (each)', type: 'number', value: it.price }] },
      { type: 'row', fields: [{ name: 'startQty', label: isNew ? 'Qty in stock now' : 'Opening qty', type: 'number', step: '1', value: it.startQty, hint: isNew ? 'Not logged as a purchase' : 'Use Restock / Stocktake instead of editing this' }, { name: 'reorder', label: 'Warn when at or below', type: 'number', step: '1', value: it.reorder }] },
      ...(isNew ? [{ name: 'paidBy', label: 'Did you just buy these?', type: 'seg', options: [['had', 'Already had them'], ...payerOptions()], value: 'both', hint: 'If you bought them, the cost (qty × cost price) is logged as a stock purchase. ' + PAYER_HINT() }] : []),
      { name: 'supplier', label: 'Usual supplier', value: it.supplier },
      { name: 'archived', label: 'No longer sold (hide from lists)', type: 'checkbox', value: it.archived },
    ],
    onSave: v => {
      const paidBy = v.paidBy; delete v.paidBy;
      Object.assign(it, v);
      if (isNew) {
        S.items.push(it);
        if (paidBy && paidBy !== 'had' && num(it.startQty) > 0) {
          S.moves.push({ id: uid(), type: 'buy', itemId: it.id, qty: num(it.startQty), unit: num(it.cost), method: paidBy, date: today(), supplier: it.supplier || '' });
          it.startQty = 0;
        }
      }
    },
    onDelete: isNew ? null : async () => {
      if (S.moves.some(m => m.itemId === it.id) && !(await ask('This item has buy/sell history. Deleting it also removes that money from your accounts. Tip: tick "No longer sold" instead. Delete anyway?', { ok: 'Delete anyway', danger: true }))) return false;
      S.moves = S.moves.filter(m => m.itemId !== it.id); S.items = S.items.filter(x => x.id !== it.id); go('#stock');
    },
  });
}

function itemOptions() { return S.items.filter(i => !i.archived).sort((a, b) => a.name.localeCompare(b.name)).map(i => [i.id, `${i.name} (${itemQty(i)} left)`]); }

function sellForm(sessionId, itemId, m) {
  const isNew = !m;
  if (!S.items.filter(i => !i.archived).length) { toast('Add a stock item first'); return itemForm(); }
  const first = byId(S.items, itemId) || S.items.find(i => !i.archived);
  m = m || { id: uid(), type: 'sell', itemId: first.id, qty: 1, unit: first.price, cost: first.cost, method: 'cash', date: sessionId ? byId(S.sessions, sessionId).date : today(), sessionId: sessionId || '', driverId: '' };
  const sess = sessionsSorted().slice(0, 40);
  openForm({
    title: isNew ? 'Sell stock' : 'Edit sale',
    fields: [
      { name: 'itemId', label: 'Item', type: 'select', options: itemOptions(), value: m.itemId },
      { type: 'row', fields: [{ name: 'qty', label: 'Quantity', type: 'number', step: '1', value: m.qty }, { name: 'unit', label: 'Price each', type: 'number', value: m.unit }] },
      { type: 'html', html: '<div class="field"><div class="hint" id="sellTotal"></div></div>' },
      { name: 'method', label: 'Paid by', type: 'seg', options: payOptions(false, m.method), value: m.method },
      { name: 'date', label: 'Date', type: 'date', value: m.date },
      { name: 'driver', label: 'Sold to (optional)', value: m.driverId ? driverName(m.driverId) : '', list: S.drivers.map(d => d.name) },
      { name: 'sessionId', label: 'Track day', type: 'select', options: [['', '— none —'], ...sess.map(s => [s.id, sessionLabel(s)])], value: m.sessionId },
    ],
    onReady: form => {
      const upd = () => { const it = byId(S.items, form.elements.itemId.value); const t = num(form.elements.qty.value) * num(form.elements.unit.value); $('#sellTotal').innerHTML = `Total <b>${money(t)}</b> · profit ${money(t - num(form.elements.qty.value) * num(it?.cost))}`; };
      form.elements.itemId.onchange = () => { const it = byId(S.items, form.elements.itemId.value); form.elements.unit.value = it.price; upd(); };
      form.elements.qty.oninput = form.elements.unit.oninput = upd; upd();
    },
    onSave: async v => {
      const it = byId(S.items, v.itemId);
      if (isNew && itemQty(it) < v.qty && !(await ask(`Only ${itemQty(it)} of ${it.name} in stock. Sell anyway?`, { ok: 'Sell anyway' }))) return false;
      const d = v.driver ? findOrCreateDriver(v.driver) : null;
      Object.assign(m, { itemId: v.itemId, qty: v.qty || 1, unit: v.unit, method: v.method, date: v.date || today(), sessionId: v.sessionId, driverId: d?.id || '' });
      if (isNew) { m.cost = num(it.cost); S.moves.push(m); }
      toast(`Sold ${m.qty} × ${it.name}`);
    },
    onDelete: isNew ? null : () => { S.moves = S.moves.filter(x => x.id !== m.id); },
  });
}

function buyForm(itemId, m) {
  const isNew = !m;
  if (!S.items.length) { toast('Add a stock item first'); return itemForm(); }
  const it0 = byId(S.items, itemId) || S.items.find(i => !i.archived) || S.items[0];
  m = m || { id: uid(), type: 'buy', itemId: it0.id, qty: 1, unit: it0.cost, method: 'both', date: today(), supplier: it0.supplier || '' };
  openForm({
    title: isNew ? 'Restock (buy stock)' : 'Edit purchase',
    fields: [
      { name: 'itemId', label: 'Item', type: 'select', options: S.items.map(i => [i.id, `${i.name} (${itemQty(i)} in stock)`]), value: m.itemId },
      { type: 'row', fields: [{ name: 'qty', label: 'Quantity bought', type: 'number', step: '1', value: m.qty }, { name: 'unit', label: 'Cost each', type: 'number', value: m.unit }] },
      { type: 'html', html: '<div class="field"><div class="hint" id="buyTotal"></div></div>' },
      { name: 'method', label: 'Who paid', type: 'seg', options: [...payerOptions(), ...(m.method === 'none' ? [['none', 'Not track money']] : [])], value: m.method, hint: PAYER_HINT() },
      { name: 'date', label: 'Date', type: 'date', value: m.date },
      { name: 'supplier', label: 'Supplier', value: m.supplier, list: [...new Set(S.items.map(i => i.supplier).filter(Boolean))] },
      { name: 'updateCost', label: 'Update item cost price to this', type: 'checkbox', value: isNew },
    ],
    onReady: form => {
      const upd = () => { $('#buyTotal').innerHTML = `Total <b>${money(num(form.elements.qty.value) * num(form.elements.unit.value))}</b>`; };
      form.elements.itemId.onchange = () => { const it = byId(S.items, form.elements.itemId.value); form.elements.unit.value = it.cost; if (it.supplier) form.elements.supplier.value = it.supplier; upd(); };
      form.elements.qty.oninput = form.elements.unit.oninput = upd; upd();
    },
    onSave: v => {
      const it = byId(S.items, v.itemId);
      Object.assign(m, { itemId: v.itemId, qty: v.qty || 1, unit: v.unit, method: v.method, date: v.date || today(), supplier: v.supplier });
      if (v.updateCost) it.cost = v.unit;
      if (v.supplier && !it.supplier) it.supplier = v.supplier;
      if (isNew) S.moves.push(m);
      toast(`Stock updated: ${it.name} now ${itemQty(it)}`);
    },
    onDelete: isNew ? null : () => { S.moves = S.moves.filter(x => x.id !== m.id); },
  });
}

function adjustForm(itemId, m) {
  const it = byId(S.items, itemId || m.itemId); const isNew = !m;
  const current = itemQty(it);
  openForm({
    title: isNew ? `Stocktake — ${it.name}` : 'Edit stock adjustment',
    fields: isNew ? [
      { name: 'counted', label: `Counted on shelf (system says ${current})`, type: 'number', step: '1', value: current, required: true },
      { name: 'reason', label: 'Reason', type: 'select', options: ['Stocktake', 'Damaged / faulty', 'Used on track / hire cars', 'Given away / prize', 'Lost', 'Other'] },
      { name: 'date', label: 'Date', type: 'date', value: today() },
    ] : [
      { name: 'qty', label: 'Adjustment (+/−)', type: 'number', step: '1', value: m.qty },
      { name: 'reason', label: 'Reason', value: m.reason },
      { name: 'date', label: 'Date', type: 'date', value: m.date },
    ],
    onSave: v => {
      if (isNew) {
        const diff = num(v.counted) - current; if (!diff) { toast('No change'); return; }
        S.moves.push({ id: uid(), type: 'adjust', itemId: it.id, qty: diff, unit: 0, date: v.date || today(), reason: v.reason });
      } else Object.assign(m, v);
    },
    onDelete: isNew ? null : () => { S.moves = S.moves.filter(x => x.id !== m.id); },
  });
}

function txnForm(kind, t, preset = {}) {
  const isNew = !t; const P = partners();
  t = t || { id: uid(), kind, date: preset.date || today(), amount: preset.amount ?? '', account: kind === 'out' ? 'both' : kind === 'in' ? 'cash' : kind === 'transfer' ? 'cash' : 'bank', toAccount: 'bank', category: kind === 'in' ? S.settings.incomeCats[0] : kind === 'out' ? S.settings.expenseCats[0] : kind === 'draw' ? 'Personal use' : '', note: '', sessionId: preset.sessionId || '', partner: preset.partner || P[0], toPartner: P.find(p => p !== (preset.partner || P[0])) || P[0] };
  kind = t.kind;
  const titles = { in: 'Money in', out: 'Expense', transfer: 'Move money between accounts', adjust: 'Count adjustment', contrib: 'Partner puts money in', draw: 'Partner takes money out', settle: 'Even up between partners' };
  const sess = sessionsSorted().slice(0, 40);
  const fields = [{ type: 'row', fields: [{ name: 'amount', label: 'Amount', type: 'number', value: t.amount, required: true }, { name: 'date', label: 'Date', type: 'date', value: t.date }] }];
  if (kind === 'out') fields.push(
    { name: 'category', label: 'What for', type: 'select', options: [...new Set([...S.settings.expenseCats, t.category].filter(Boolean))], value: t.category },
    { name: 'account', label: 'Who paid', type: 'seg', options: payerOptions(), value: t.account, hint: `<b>Cash</b> / <b>Bank</b> = track money. ` + PAYER_HINT() });
  if (kind === 'in') fields.push(
    { name: 'category', label: 'What for', type: 'select', options: [...new Set([...S.settings.incomeCats, t.category].filter(Boolean))], value: t.category },
    { name: 'account', label: 'Into', type: 'seg', options: accOptions(), value: t.account });
  if (kind === 'transfer') fields.push({ name: 'account', label: 'From', type: 'seg', options: accOptions(), value: t.account }, { name: 'toAccount', label: 'To', type: 'seg', options: accOptions(), value: t.toAccount });
  if (kind === 'adjust') fields.push({ name: 'account', label: 'Account', type: 'seg', options: accOptions(), value: t.account });
  if (kind === 'contrib') fields.push({ name: 'partner', label: 'Who put it in', type: 'seg', options: P, value: t.partner }, { name: 'account', label: 'Into', type: 'seg', options: accOptions(), value: t.account });
  if (kind === 'draw') fields.push(
    { name: 'partner', label: 'Who took it', type: 'seg', options: P, value: t.partner },
    { name: 'account', label: 'Taken from', type: 'seg', options: accOptions(), value: t.account },
    { name: 'category', label: 'Why', type: 'seg', options: ['Personal use', 'Paying themselves back', 'Share of profit', 'Other'], value: t.category });
  if (kind === 'settle') fields.push({ name: 'partner', label: 'Who paid', type: 'seg', options: P, value: t.partner }, { name: 'toPartner', label: 'Paid to', type: 'seg', options: P, value: t.toPartner });
  fields.push({ name: 'note', label: 'Description', value: t.note, placeholder: { out: 'e.g. Hall for the 5th, pizza for the track', in: 'e.g. Birthday party hire', transfer: 'e.g. Banked cash takings', contrib: 'e.g. Float for the cash tin', draw: 'e.g. Fuel money', settle: 'e.g. Evening up November' }[kind] || '' });
  if (kind === 'in' || kind === 'out') fields.push({ name: 'sessionId', label: 'Link to track day (optional)', type: 'select', options: [['', '— none —'], ...sess.map(s => [s.id, sessionLabel(s)])], value: t.sessionId });
  if (kind === 'out') fields.push({ name: 'supplier', label: 'Paid to (optional)', value: t.supplier, placeholder: 'e.g. Crispin' });
  if (kind === 'draw') fields.push({ type: 'html', html: '<p class="small muted">Money taken for stock is not a drawing: log it with Restock and choose Cash or Bank.</p>' });
  openForm({
    title: (isNew ? '' : 'Edit — ') + titles[kind], fields,
    onSave: v => {
      if (kind === 'transfer' && v.account === v.toAccount) { toast('Pick two different accounts'); return false; }
      if (kind === 'settle' && v.partner === v.toPartner) { toast('Pick two different people'); return false; }
      Object.assign(t, v); if (isNew) S.txns.push(t); toast('Saved');
    },
    onDelete: isNew ? null : () => { S.txns = S.txns.filter(x => x.id !== t.id); },
  });
}

function cashCountForm(accountId = 'cash') {
  const b = balances();
  openForm({
    title: 'Count the money',
    fields: [
      { name: 'account', label: 'Account', type: 'select', options: accOptions(), value: accountId },
      { type: 'html', html: '<div class="field"><div class="hint" id="ccExpected"></div></div>' },
      { name: 'counted', label: 'Actual amount counted / showing', type: 'number', required: true },
      { name: 'note', label: 'Note', placeholder: 'e.g. End of month count' },
    ],
    saveLabel: 'Record',
    onReady: form => { const upd = () => $('#ccExpected').innerHTML = `The app expects <b>${money(b[form.elements.account.value])}</b>. If the real figure differs, the difference is recorded as an adjustment so your balance matches reality.`; form.elements.account.onchange = upd; upd(); },
    onSave: v => {
      const diff = round2(num(v.counted) - b[v.account]);
      if (!diff) { toast('Spot on — balance matches'); return; }
      S.txns.push({ id: uid(), kind: 'adjust', date: today(), account: v.account, amount: diff, note: v.note || `Count: ${money(v.counted)} (diff ${money(diff, true)})` });
      toast(`Adjusted by ${money(diff, true)}`);
    },
  });
}

function driverForm(d) {
  const isNew = !d;
  d = d || { id: uid(), name: '', phone: '', car: '', notes: '', waiver: false, member: false, created: today() };
  openForm({
    title: isNew ? 'New driver' : 'Edit driver',
    fields: [
      { name: 'name', label: 'Name', value: d.name, required: true },
      { type: 'row', fields: [{ name: 'phone', label: 'Phone', type: 'tel', value: d.phone }, { name: 'email', label: 'Email', type: 'email', value: d.email }] },
      { name: 'car', label: 'Chassis / car', value: d.car, placeholder: 'e.g. Yokomo MD 2.0, RMX 2.5' },
      { name: 'emergency', label: 'Emergency contact', value: d.emergency, placeholder: 'Name & number (useful for juniors)' },
      { name: 'waiver', label: 'Waiver / track rules signed', type: 'checkbox', value: d.waiver },
      { name: 'member', label: 'Member (gets member price)', type: 'checkbox', value: d.member },
      { name: 'banned', label: 'Banned / not welcome', type: 'checkbox', value: d.banned },
      { name: 'notes', label: 'Notes', type: 'textarea', value: d.notes },
    ],
    onSave: v => {
      if (S.drivers.some(x => x.id !== d.id && x.name.toLowerCase() === v.name.toLowerCase())) { toast('A driver with that name already exists'); return false; }
      if (v.waiver && !d.waiver) d.waiverDate = today();
      Object.assign(d, v); if (isNew) S.drivers.push(d);
    },
    onDelete: isNew ? null : async () => {
      if (S.entries.some(e => e.driverId === d.id) && !(await ask('This driver has entries on track days. Deleting removes those entries (and their money) too. Continue?', { ok: 'Delete', danger: true }))) return false;
      S.entries = S.entries.filter(e => e.driverId !== d.id); S.drivers = S.drivers.filter(x => x.id !== d.id); go('#drivers');
    },
  });
}

function taskForm(t) {
  const isNew = !t;
  t = t || { id: uid(), title: '', cat: 'Maintenance', due: '', notes: '', done: false };
  openForm({
    title: isNew ? 'New job' : 'Edit job',
    fields: [
      { name: 'title', label: 'What needs doing', value: t.title, required: true, placeholder: 'e.g. Replace worn carpet at hairpin' },
      { type: 'row', fields: [{ name: 'cat', label: 'Type', type: 'select', options: ['Maintenance', 'To buy', 'Track layout', 'Admin', 'Event', 'Safety'], value: t.cat }, { name: 'due', label: 'Due', type: 'date', value: t.due }] },
      { name: 'notes', label: 'Notes', type: 'textarea', value: t.notes },
      ...(isNew ? [] : [{ name: 'done', label: 'Done', type: 'checkbox', value: t.done }]),
    ],
    onSave: v => { Object.assign(t, v); if (isNew) S.tasks.push(t); },
    onDelete: isNew ? null : () => { S.tasks = S.tasks.filter(x => x.id !== t.id); },
  });
}

function settleOwedForm(e) {
  openForm({
    title: `Mark paid — ${driverName(e.driverId)}`,
    fields: [
      { type: 'html', html: `<p class="muted">Owed ${money(e.amount)} from ${esc(sessionLabel(byId(S.sessions, e.sessionId)))}</p>` },
      { type: 'row', fields: [{ name: 'method', label: 'Paid by', type: 'select', options: payOptions(false), value: 'cash' }, { name: 'paidDate', label: 'Date paid', type: 'date', value: today() }] },
    ],
    saveLabel: 'Mark paid',
    onSave: v => { e.method = v.method; e.paidDate = v.paidDate; toast('Marked as paid'); },
  });
}

/* ---------- quick add ---------- */
function quickAdd() {
  const todays = S.sessions.find(s => s.date === today() && s.status !== 'cancelled');
  openMenu('Quick add', [
    todays ? { icon: '🏁', label: 'Add driver to today', sub: sessionLabel(todays), run: () => entryForm(todays.id) } : { icon: '🏁', label: 'Open the track today', sub: 'Start a new track day', run: () => sessionForm() },
    { icon: '🛞', label: 'Sell stock', sub: 'Tyres, pinions, drinks…', run: () => sellForm(todays?.id) },
    { icon: '📦', label: 'Restock', sub: 'Log stock you bought', run: () => buyForm() },
    { icon: '💸', label: 'Expense', sub: 'Rent, bills, equipment…', run: () => txnForm('out', null, { sessionId: todays?.id }) },
    { icon: '💷', label: 'Other money in', sub: 'Hire, sponsorship, memberships', run: () => txnForm('in', null, { sessionId: todays?.id }) },
    { icon: '🏦', label: 'Bank the cash', sub: 'Move money between accounts', run: () => txnForm('transfer', null) },
    { icon: '🤝', label: 'Partner money in / out', sub: `${partners().join(' & ')} — put in, take out, even up`, run: () => openMenu('Partner money', [
      { icon: '⬆️', label: 'Put money into the track', sub: 'Into the cash tin or bank', run: () => txnForm('contrib') },
      { icon: '⬇️', label: 'Take money out', sub: 'For personal use or paying yourself back', run: () => txnForm('draw') },
      { icon: '⚖️', label: 'Even up between you', sub: 'One partner pays the other', run: () => txnForm('settle') },
    ]) },
    { icon: '🔧', label: 'Job / maintenance', sub: 'Add to the to-do list', run: () => taskForm() },
  ]);
}

/* ---------- views ---------- */
function rowLedger(r) {
  return `<div class="row" data-ledger="${r.src}:${r.id}:${r.itemId || ''}:${r.sessionId || ''}">
    <div class="main"><div class="title">${esc(r.desc)}</div><div class="meta">${fmtDate(r.date, { day: 'numeric', month: 'short' })} · ${esc(r.cat)}</div></div>
    <div class="amt ${r.amt >= 0 ? 'good' : ''}">${money(r.amt, true)}<div class="meta">${esc(accName(r.acc))}</div></div></div>`;
}

const views = {};

views.home = () => {
  const L = ledger(); const b = balances(L); const total = sum(Object.values(b));
  const m = thisMonth(); const mt = periodTotals(m, L);
  const mSessions = S.sessions.filter(s => s.date.startsWith(m) && s.status !== 'cancelled' && s.date <= today());
  const mDrivers = sum(mSessions, s => S.entries.filter(e => e.sessionId === s.id).length);
  const todays = S.sessions.find(s => s.date === today() && s.status !== 'cancelled');
  const upcoming = S.sessions.filter(s => s.date > today() && s.status !== 'cancelled').sort((a, b) => a.date.localeCompare(b.date));
  const owed = S.entries.filter(e => e.method === 'owed');
  const low = lowStock();
  const dueTasks = openTasks().filter(t => t.due && t.due <= today());
  const alerts = [];
  if (low.length) alerts.push(`<div class="alert" data-go="#stock?low=1">⚠️ <div class="grow"><b>${low.length} item${low.length > 1 ? 's' : ''} low on stock</b><div class="small muted">${esc(low.slice(0, 4).map(i => `${i.name} (${itemQty(i)})`).join(', '))}</div></div>›</div>`);
  if (owed.length) alerts.push(`<div class="alert" data-go="#drivers?owed=1">💷 <div class="grow"><b>${money(sum(owed, e => e.amount))} owed to you</b><div class="small muted">${owed.length} unpaid entr${owed.length > 1 ? 'ies' : 'y'}</div></div>›</div>`);
  if (dueTasks.length) alerts.push(`<div class="alert bad" data-go="#tasks">🔧 <div class="grow"><b>${dueTasks.length} job${dueTasks.length > 1 ? 's' : ''} due</b><div class="small muted">${esc(dueTasks.slice(0, 3).map(t => t.title).join(', '))}</div></div>›</div>`);
  const lb = S.settings.lastBackup; const hasData = S.sessions.length || S.items.length || S.txns.length;
  if (hasData && (!lb || daysBetween(lb.slice(0, 10), today()) >= (Sync.db ? 30 : 7))) alerts.push(`<div class="alert info" data-go="#settings">💾 <div class="grow"><b>Time for a backup</b><div class="small muted">${lb ? 'Last backup ' + fmtDate(lb.slice(0, 10)) : 'You have never backed up'}${Sync.db ? '' : ' — your data lives only on this device'}</div></div>›</div>`);

  return `
  <img class="hero-logo" src="icons/logo.png" alt="Sector13 RC Drift">
  <div class="stat hero" style="margin-top:8px" data-go="#money"><div class="label">Total money</div><div class="value">${money(total)}</div><div class="sub">across all accounts</div></div>
  <div class="grid ${S.accounts.length === 2 ? 'g2' : 'g3'}" style="margin-top:10px">
    ${S.accounts.map(a => `<div class="stat" data-go="#money?acc=${a.id}"><div class="label">${esc(a.name)}</div><div class="value">${money(b[a.id])}</div></div>`).join('')}
  </div>
  ${todays ? `<div class="card" style="margin-top:12px;border-color:#5a2419" data-go="#day/${todays.id}"><div style="display:flex;align-items:center;gap:12px">${dateBox(todays.date)}<div class="grow"><b>Today — ${esc(todays.type)}</b><div class="small muted">${sessionStats(todays).drivers} drivers · ${money(sessionStats(todays).takings)} taken</div></div><span class="muted">›</span></div>
      <div class="btns fill" style="margin-top:12px"><button class="btn primary sm" data-act="addEntry" data-id="${todays.id}">＋ Driver</button><button class="btn sm" data-act="sell" data-id="${todays.id}">Sell</button><button class="btn sm" data-act="dayExpense" data-id="${todays.id}">Expense</button></div></div>`
      : `<div class="btns fill" style="margin-top:12px"><button class="btn primary" data-act="newSession">🏁 Open the track today</button></div>`}
  ${alerts.length ? `<h2>Needs attention</h2>${alerts.join('')}` : ''}
  <h2>${fmtMonth(m)}</h2>
  <div class="grid g4">
    <div class="stat"><div class="label">Days open</div><div class="value">${mSessions.length}</div></div>
    <div class="stat"><div class="label">Driver entries</div><div class="value">${mDrivers}</div><div class="sub">${mSessions.length ? (mDrivers / mSessions.length).toFixed(1) + ' per day' : '—'}</div></div>
    <div class="stat"><div class="label">Money in</div><div class="value good">${money(mt.income)}</div></div>
    <div class="stat"><div class="label">Profit</div><div class="value ${mt.net < 0 ? 'bad' : ''}">${money(mt.net)}</div><div class="sub">${money(mt.expenses)} spent</div></div>
  </div>
  ${upcoming.length ? `<h2>Coming up</h2><div class="list">${upcoming.slice(0, 3).map(sessionRow).join('')}</div>` : ''}
  <h2>Recent money <span class="grow"></span><a class="small" href="#money" style="color:var(--accent);text-transform:none;letter-spacing:0">See all ›</a></h2>
  <div class="list">${L.slice(0, 6).map(rowLedger).join('') || '<div class="empty">Nothing logged yet. Tap ＋ to get started.</div>'}</div>`;
};

function sessionRow(s) {
  const st = sessionStats(s);
  const status = s.status === 'cancelled' ? '<span class="chip bad">Cancelled</span>' : s.status === 'planned' && s.date >= today() ? '<span class="chip">Planned</span>' : '';
  return `<div class="row" data-go="#day/${s.id}">${dateBox(s.date)}
    <div class="main"><div class="title">${esc(s.type)} ${status}</div><div class="meta">${fmtDate(s.date, { weekday: 'long' })}${s.start ? ` · ${s.start}–${s.end || ''}` : ''} · ${st.drivers} driver${st.drivers === 1 ? '' : 's'}</div></div>
    <div class="amt">${money(st.takings)}<div class="meta ${st.net < 0 ? 'bad' : ''}">net ${money(st.net)}</div></div></div>`;
}

views.days = (q) => {
  const filter = q.get('y') || String(new Date().getFullYear());
  const years = [...new Set([String(new Date().getFullYear()), ...S.sessions.map(s => s.date.slice(0, 4))])].sort().reverse();
  const list = sessionsSorted().filter(s => filter === 'all' || s.date.startsWith(filter));
  const ran = list.filter(s => s.status !== 'cancelled' && s.date <= today());
  const entries = sum(ran, s => sessionStats(s).drivers);
  const takings = sum(ran, s => sessionStats(s).takings);
  const groups = {};
  for (const s of list) (groups[s.date.slice(0, 7)] ||= []).push(s);
  return `
  <div class="toolbar"><select data-nav="#days?y=">${[...years, 'all'].map(y => `<option value="${y}" ${y === filter ? 'selected' : ''}>${y === 'all' ? 'All years' : y}</option>`).join('')}</select>
  <button class="btn primary" data-act="newSession">＋ New track day</button></div>
  <div class="grid g4">
    <div class="stat"><div class="label">Days open</div><div class="value">${ran.length}</div></div>
    <div class="stat"><div class="label">Entries</div><div class="value">${entries}</div></div>
    <div class="stat"><div class="label">Avg per day</div><div class="value">${ran.length ? (entries / ran.length).toFixed(1) : '—'}</div></div>
    <div class="stat"><div class="label">Takings</div><div class="value">${money(takings)}</div></div>
  </div>
  ${Object.keys(groups).length ? Object.entries(groups).map(([ym, ss]) => `<h2>${fmtMonth(ym)}<span class="grow"></span><span class="nowrap">${ss.length} day${ss.length > 1 ? 's' : ''}</span></h2><div class="list">${ss.map(sessionRow).join('')}</div>`).join('')
    : '<div class="card empty" style="margin-top:14px">No track days yet. Tap “New track day” each time you open.</div>'}`;
};

// Best-selling items that are in stock, for one-tap sales (1 item, cash)
function quickItems() {
  const sold = {}; for (const m of S.moves) if (m.type === 'sell') sold[m.itemId] = (sold[m.itemId] || 0) + num(m.qty);
  return S.items.filter(i => !i.archived && itemQty(i) > 0 && num(i.price) > 0).sort((a, b) => (sold[b.id] || 0) - (sold[a.id] || 0) || a.name.localeCompare(b.name)).slice(0, 8);
}

views.day = (q, id) => {
  const s = byId(S.sessions, id); if (!s) return '<div class="empty">Track day not found.</div>';
  setTitle(fmtDate(s.date, { weekday: 'short', day: 'numeric', month: 'short' }));
  const st = sessionStats(s);
  const booked = new Set(st.ents.map(e => e.driverId));
  // Regulars: most frequent drivers not yet booked in today
  const freq = {}; for (const e of S.entries) freq[e.driverId] = (freq[e.driverId] || 0) + 1;
  const regulars = S.drivers.filter(d => !booked.has(d.id) && !d.banned && freq[d.id]).sort((a, b) => freq[b.id] - freq[a.id]).slice(0, 12);
  const byMethod = {}; for (const e of st.ents) byMethod[e.method] = (byMethod[e.method] || 0) + num(e.amount);
  for (const m of st.sales) byMethod[m.method] = (byMethod[m.method] || 0) + num(m.qty) * num(m.unit);
  const variance = s.counted !== undefined && s.counted !== '' ? round2(num(s.counted) - st.expectedCash) : null;
  return `
  <div class="card" style="margin-top:8px"><div style="display:flex;gap:12px;align-items:center">${dateBox(s.date)}
    <div class="grow"><h3>${esc(s.type)} ${s.status === 'cancelled' ? '<span class="chip bad">Cancelled</span>' : s.status === 'planned' ? '<span class="chip">Planned</span>' : ''}</h3>
    <div class="small muted">${fmtDate(s.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${s.start ? ` · ${s.start}–${s.end || ''}` : ''}</div>
    ${s.layout ? `<div class="small muted">Layout: ${esc(s.layout)}</div>` : ''}</div>
    <button class="btn sm" data-act="editSession" data-id="${s.id}">Edit</button></div>
    ${s.notes ? `<p class="small" style="margin:10px 0 0;white-space:pre-wrap">${esc(s.notes)}</p>` : ''}</div>
  <div class="grid g4" style="margin-top:10px">
    <div class="stat"><div class="label">Drivers</div><div class="value">${st.drivers}</div></div>
    <div class="stat"><div class="label">Entry fees</div><div class="value">${money(st.entryTotal)}</div>${st.owed ? `<div class="sub warn">${money(st.owed)} owed</div>` : ''}</div>
    <div class="stat"><div class="label">Shop sales</div><div class="value">${money(st.shop)}</div><div class="sub">${money(st.shop - st.shopCost)} profit</div></div>
    <div class="stat"><div class="label">Day profit</div><div class="value ${st.net < 0 ? 'bad' : 'good'}">${money(st.net)}</div><div class="sub">after ${money(st.expTotal)} costs</div></div>
  </div>
  <h2>Drivers in (${st.drivers})<span class="grow"></span><button class="btn primary sm" data-act="addEntry" data-id="${s.id}">＋ Add driver</button></h2>
  ${regulars.length ? `<p class="small muted" style="margin:-4px 0 8px">Tap a regular to book them in straight away, at the same price and payment as last time.</p><div class="chips" style="margin-bottom:10px">${regulars.map(d => `<button class="pick" data-act="addRegular" data-id="${s.id}" data-driver="${d.id}">＋ ${esc(d.name)}</button>`).join('')}</div>` : ''}
  <div class="list">${st.ents.map(e => { const d = byId(S.drivers, e.driverId); return `<div class="row" data-act="editEntry" data-id="${e.id}">
    <div class="main"><div class="title">${esc(d?.name || '?')} ${d && !d.waiver ? '<span class="chip bad">No waiver</span>' : ''} ${d?.banned ? '<span class="chip bad">Banned</span>' : ''}</div><div class="meta">${esc(e.type)}${d?.car ? ' · ' + esc(d.car) : ''}${e.note ? ' · ' + esc(e.note) : ''}</div></div>
    <div class="amt">${money(e.amount)}<div>${accChip(e.method)}</div></div></div>`; }).join('') || '<div class="empty">No drivers booked in yet.</div>'}</div>
  <h2>Shop sales<span class="grow"></span><button class="btn sm" data-act="sell" data-id="${s.id}">＋ Sell</button></h2>
  ${quickItems().length ? `<div class="chips" style="margin-bottom:10px">${quickItems().map(i => `<button class="pick" data-act="quickSell" data-id="${s.id}" data-item="${i.id}">＋1 ${esc(i.name)} · ${money(i.price)}</button>`).join('')}</div>` : ''}
  <div class="list">${st.sales.map(m => `<div class="row" data-act="editMove" data-id="${m.id}"><div class="main"><div class="title">${m.qty} × ${esc(byId(S.items, m.itemId)?.name || '?')}</div><div class="meta">${m.driverId ? esc(driverName(m.driverId)) + ' · ' : ''}${money(m.unit)} each</div></div><div class="amt">${money(m.qty * m.unit)}<div>${accChip(m.method)}</div></div></div>`).join('') || '<div class="empty">No sales.</div>'}</div>
  <h2>Costs & other money<span class="grow"></span><button class="btn sm" data-act="dayExpense" data-id="${s.id}">＋ Expense</button><button class="btn sm" data-act="dayIncome" data-id="${s.id}">＋ In</button></h2>
  <div class="list">${[...st.exps, ...st.otherIn].map(t => `<div class="row" data-act="editTxn" data-id="${t.id}"><div class="main"><div class="title">${esc(t.note || t.category)}</div><div class="meta">${esc(t.category)}</div></div><div class="amt ${t.kind === 'in' ? 'good' : ''}">${money(t.kind === 'in' ? t.amount : -t.amount, true)}<div>${accChip(t.account)}</div></div></div>`).join('') || '<div class="empty">No costs logged for this day (e.g. prizes, electricity top-up).</div>'}</div>
  <h2>Cash up</h2>
  <div class="card">
    <dl class="kv">
      <dt>Float at start</dt><dd>${money(s.float)}</dd>
      ${Object.entries(byMethod).map(([k, v]) => `<dt>Taken — ${esc(accName(k))}</dt><dd>${money(v)}</dd>`).join('')}
      <dt><b>Cash that should be in the tin</b></dt><dd><b>${money(st.expectedCash)}</b></dd>
      ${variance !== null ? `<dt>Counted</dt><dd>${money(s.counted)}</dd><dt>Difference</dt><dd class="${variance === 0 ? 'good' : 'bad'}">${variance === 0 ? 'Spot on ✓' : money(variance, true)}</dd>` : ''}
    </dl>
    <div class="btns" style="margin-top:12px"><button class="btn sm" data-act="cashUp" data-id="${s.id}">${variance === null ? 'Count the tin' : 'Recount'}</button><button class="btn sm" data-act="bankCash" data-id="${s.id}">Bank the cash</button></div>
  </div>`;
};

views.money = (q) => {
  const L = ledger(); const b = balances(L);
  const period = q.get('p') || thisMonth(); const acc = q.get('acc') || '';
  const months = [...new Set([thisMonth(), ...L.map(r => r.date.slice(0, 7))])].sort().reverse();
  const rows = L.filter(r => inPeriod(r.date, period) && (!acc || r.acc === acc));
  const pt = periodTotals(period, acc ? L.filter(r => r.acc === acc) : L);
  return `
  <div class="grid g3 collapse" style="margin-top:8px">
    ${S.accounts.map(a => `<div class="stat" data-nav-to="#money?p=${period}&acc=${acc === a.id ? '' : a.id}" style="${acc === a.id ? 'border-color:var(--accent)' : ''}"><div class="label">${esc(a.name)}</div><div class="value">${money(b[a.id])}</div></div>`).join('')}
    <div class="stat hero"><div class="label">Total</div><div class="value">${money(sum(Object.values(b)))}</div></div>
  </div>
  <div class="btns fill" style="margin-top:12px">
    <button class="btn" data-act="txn" data-kind="in">＋ Money in</button>
    <button class="btn" data-act="txn" data-kind="out">− Expense</button>
  </div>
  <div class="btns fill" style="margin-top:8px">
    <button class="btn" data-act="txn" data-kind="transfer">⇄ Transfer</button>
    <button class="btn" data-act="cashCount">Count money</button>
  </div>
  ${partnerCard()}
  <div class="toolbar">
    <select data-nav="#money?acc=${acc}&p=">${[...months, 'all'].map(m => `<option value="${m}" ${m === period ? 'selected' : ''}>${m === 'all' ? 'All time' : fmtMonth(m)}</option>`).join('')}</select>
    <select data-nav="#money?p=${period}&acc="><option value="">All accounts</option>${S.accounts.map(a => `<option value="${a.id}" ${a.id === acc ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
  </div>
  <div class="grid g3">
    <div class="stat"><div class="label">In</div><div class="value good">${money(pt.income)}</div></div>
    <div class="stat"><div class="label">Out</div><div class="value bad">${money(pt.expenses)}</div></div>
    <div class="stat"><div class="label">Net</div><div class="value">${money(pt.net)}</div></div>
  </div>
  <h2>Transactions (${rows.length})</h2>
  <div class="list">${rows.map(rowLedger).join('') || '<div class="empty">Nothing in this period.</div>'}</div>`;
};

function partnerCard() {
  const st = partnerStats('all'); const P = partners();
  return `<div class="card" style="margin-top:12px" data-go="#partners"><div style="display:flex;align-items:center;gap:8px"><b class="grow">Who's put in what</b><span class="muted">›</span></div>
    <div class="grid ${P.length === 2 ? 'g2' : 'g3'}" style="margin-top:10px">${P.map(p => `<div><div class="small muted">${esc(p)}</div><div style="font-size:20px;font-weight:700">${money(st[p].net)}</div></div>`).join('')}</div>
    <div class="small" style="margin-top:8px">${evenUp(st)}</div></div>`;
}

views.partners = (q) => {
  const P = partners(); const period = q.get('p') || 'all'; const who = q.get('who') || '';
  const st = partnerStats(period); const all = partnerStats('all');
  const months = [...new Set([thisMonth(), ...S.txns.map(t => t.date.slice(0, 7)), ...S.moves.map(m => m.date.slice(0, 7))])].sort().reverse();
  const rows = P.filter(p => !who || p === who).flatMap(p => st[p].rows).sort((a, b) => b.date.localeCompare(a.date));
  return `
  <div class="card" style="margin-top:8px"><div class="small muted">All time</div><div style="font-size:16px;margin-top:4px">${evenUp(all)}</div>
    ${P.length === 2 && Math.abs(all[P[0]].net - all[P[1]].net) >= 0.01 ? `<div class="btns" style="margin-top:10px"><button class="btn sm" data-act="evenUp">Record the even-up payment</button></div>` : ''}</div>
  <div class="btns fill" style="margin-top:12px"><button class="btn" data-act="txn" data-kind="contrib">⬆ Put money in</button><button class="btn" data-act="txn" data-kind="draw">⬇ Take money out</button></div>
  <div class="toolbar"><select data-nav="#partners?who=${encodeURIComponent(who)}&p="><option value="all" ${period === 'all' ? 'selected' : ''}>All time</option>${months.map(m => `<option value="${m}" ${m === period ? 'selected' : ''}>${fmtMonth(m)}</option>`).join('')}</select>
    <select data-nav="#partners?p=${period}&who="><option value="">Both of you</option>${P.map(p => `<option ${p === who ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>
  <div class="grid ${P.length === 2 ? 'g2' : 'g3'}">${P.map(p => `<div class="stat" style="${who === p ? 'border-color:var(--accent)' : ''}" data-nav-to="#partners?p=${period}&who=${who === p ? '' : encodeURIComponent(p)}"><div class="label">${esc(p)} — put in overall</div><div class="value">${money(st[p].net)}</div>
    <dl class="kv small" style="margin-top:8px"><dt>Paid for things</dt><dd>${money(st[p].paid)}</dd><dt>Money put in</dt><dd>${money(st[p].deposited)}</dd><dt>Taken out</dt><dd>${st[p].drawn ? '−' + money(st[p].drawn) : money(0)}</dd>${st[p].settled ? `<dt>Even-ups</dt><dd>${money(st[p].settled, true)}</dd>` : ''}</dl></div>`).join('')}</div>
  <h2>${who ? esc(who) + "'s" : 'Everything'} (${rows.length})<span class="grow"></span><button class="btn sm" data-act="csv" data-what="partners" data-p="${period}">CSV</button></h2>
  <div class="list">${rows.map(r => `<div class="row" data-act="${r.act}" data-id="${r.id}"><div class="main"><div class="title">${esc(r.title)}</div><div class="meta">${fmtDate(r.date, { day: 'numeric', month: 'short', year: '2-digit' })} · ${esc(r.p)} · ${esc(r.meta)}</div></div><div class="amt ${r.amt >= 0 ? 'good' : 'bad'}">${money(r.amt, true)}</div></div>`).join('') || '<div class="empty">Nothing yet. When you log an expense or restock, choose who paid. Use “Put money in” and “Take money out” for money going in or out of the track accounts.</div>'}</div>
  <p class="small muted">Put in overall = paid for things + money put in − money taken out. Track takings are not counted here — they stay in the track's Cash and Bank.</p>`;
};

views.stock = (q) => {
  const search = (q.get('q') || '').toLowerCase(); const cat = q.get('cat') || ''; const lowOnly = q.get('low') === '1';
  const items = S.items.filter(i => !i.archived || q.get('arch') === '1')
    .filter(i => (!search || (i.name + ' ' + i.sku + ' ' + i.cat).toLowerCase().includes(search)) && (!cat || i.cat === cat) && (!lowOnly || lowStock().includes(i)))
    .sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));
  const all = S.items.filter(i => !i.archived);
  const value = sum(all, i => Math.max(0, itemQty(i)) * num(i.cost)); const retail = sum(all, i => Math.max(0, itemQty(i)) * num(i.price));
  const m = thisMonth(); const sold = S.moves.filter(x => x.type === 'sell' && x.date.startsWith(m));
  const groups = {}; for (const i of items) (groups[i.cat] ||= []).push(i);
  return `
  <div class="grid g4" style="margin-top:8px">
    <div class="stat"><div class="label">Stock value (cost)</div><div class="value">${money(value)}</div></div>
    <div class="stat"><div class="label">Retail value</div><div class="value">${money(retail)}</div></div>
    <div class="stat"><div class="label">Sold this month</div><div class="value">${money(sum(sold, x => x.qty * x.unit))}</div><div class="sub">${money(sum(sold, x => x.qty * (x.unit - x.cost)))} profit</div></div>
    <div class="stat" data-nav-to="#stock?low=${lowOnly ? '' : '1'}" style="${lowOnly ? 'border-color:var(--accent)' : ''}"><div class="label">Low stock</div><div class="value ${lowStock().length ? 'warn' : ''}">${lowStock().length}</div><div class="sub">tap to filter</div></div>
  </div>
  <div class="btns fill" style="margin-top:12px"><button class="btn primary" data-act="sell">Sell</button><button class="btn" data-act="buy">Restock</button><button class="btn" data-act="newItem">＋ Item</button></div>
  <div class="toolbar"><input type="search" placeholder="Search stock…" value="${esc(q.get('q') || '')}" id="stockSearch">
  <select data-nav="#stock?low=${lowOnly ? 1 : ''}&cat="><option value="">All categories</option>${S.settings.stockCats.map(c => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
  ${Object.entries(groups).map(([c, its]) => `<h2>${esc(c)}</h2><div class="list">${its.map(i => { const qn = itemQty(i); const low = num(i.reorder) > 0 && qn <= num(i.reorder); return `<div class="row" data-go="#item/${i.id}">
    <div class="main"><div class="title">${esc(i.name)} ${i.archived ? '<span class="chip">Hidden</span>' : ''}</div><div class="meta">${i.sku ? esc(i.sku) + ' · ' : ''}${money(i.price)} · margin ${money(num(i.price) - num(i.cost))}</div></div>
    <div class="amt"><span class="${qn <= 0 ? 'bad' : low ? 'warn' : ''}" style="font-size:18px">${qn}</span><div class="meta">in stock</div></div></div>`; }).join('')}</div>`).join('')
    || `<div class="card empty" style="margin-top:14px">${S.items.length ? 'No items match.' : 'No stock yet. Add your tyres, pinions, spurs, drinks… with “＋ Item”.'}</div>`}
  ${S.items.some(i => i.archived) ? `<p class="small"><a href="#stock?arch=${q.get('arch') === '1' ? '' : '1'}" style="color:var(--accent)">${q.get('arch') === '1' ? 'Hide' : 'Show'} hidden items</a></p>` : ''}`;
};

views.item = (q, id) => {
  const it = byId(S.items, id); if (!it) return '<div class="empty">Item not found.</div>';
  setTitle(it.name);
  const moves = S.moves.filter(m => m.itemId === id).sort((a, b) => b.date.localeCompare(a.date));
  const sells = moves.filter(m => m.type === 'sell'); const buys = moves.filter(m => m.type === 'buy');
  const qn = itemQty(it);
  return `
  <div class="card" style="margin-top:8px"><div style="display:flex;gap:10px;align-items:flex-start"><div class="grow"><h3>${esc(it.name)}</h3><div class="small muted">${esc(it.cat)}${it.sku ? ' · ' + esc(it.sku) : ''}${it.supplier ? ' · from ' + esc(it.supplier) : ''}</div></div><button class="btn sm" data-act="editItem" data-id="${it.id}">Edit</button></div></div>
  <div class="grid g4" style="margin-top:10px">
    <div class="stat"><div class="label">In stock</div><div class="value ${qn <= num(it.reorder) ? 'warn' : ''}">${qn}</div><div class="sub">warn at ${num(it.reorder)}</div></div>
    <div class="stat"><div class="label">Cost / sell</div><div class="value" style="font-size:18px">${money(it.cost)} / ${money(it.price)}</div><div class="sub">${num(it.price) ? Math.round((num(it.price) - num(it.cost)) / num(it.price) * 100) : 0}% margin</div></div>
    <div class="stat"><div class="label">Sold (all time)</div><div class="value">${sum(sells, m => m.qty)}</div><div class="sub">${money(sum(sells, m => m.qty * m.unit))}</div></div>
    <div class="stat"><div class="label">Profit made</div><div class="value good">${money(sum(sells, m => m.qty * (m.unit - m.cost)))}</div><div class="sub">bought ${sum(buys, m => m.qty)} for ${money(sum(buys, m => m.qty * m.unit))}</div></div>
  </div>
  <div class="btns fill" style="margin-top:12px"><button class="btn primary" data-act="sellItem" data-id="${it.id}">Sell</button><button class="btn" data-act="buyItem" data-id="${it.id}">Restock</button><button class="btn" data-act="adjust" data-id="${it.id}">Stocktake</button></div>
  <h2>History</h2>
  <div class="list">${moves.map(m => `<div class="row" data-act="editMove" data-id="${m.id}"><div class="main"><div class="title">${m.type === 'sell' ? 'Sold' : m.type === 'buy' ? 'Bought' : 'Adjusted'} ${m.type === 'adjust' && m.qty > 0 ? '+' : ''}${m.type === 'sell' ? m.qty : m.qty}</div>
    <div class="meta">${fmtDate(m.date)}${m.type === 'adjust' ? ' · ' + esc(m.reason || '') : ''}${m.supplier ? ' · ' + esc(m.supplier) : ''}${m.driverId ? ' · ' + esc(driverName(m.driverId)) : ''}</div></div>
    ${m.type === 'adjust' ? '' : `<div class="amt ${m.type === 'sell' ? 'good' : ''}">${money((m.type === 'sell' ? 1 : -1) * m.qty * m.unit, true)}<div>${m.method === 'none' ? '' : accChip(m.method)}</div></div>`}</div>`).join('') || '<div class="empty">No movements yet.</div>'}</div>`;
};

views.drivers = (q) => {
  const search = (q.get('q') || '').toLowerCase(); const owedOnly = q.get('owed') === '1';
  const list = S.drivers.map(d => ({ d, st: driverStats(d) }))
    .filter(({ d, st }) => (!search || (d.name + ' ' + (d.car || '') + ' ' + (d.phone || '')).toLowerCase().includes(search)) && (!owedOnly || st.owed > 0))
    .sort((a, b) => (b.st.last || '').localeCompare(a.st.last || '') || a.d.name.localeCompare(b.d.name));
  const noWaiver = S.drivers.filter(d => !d.waiver).length;
  const totalOwed = sum(S.entries.filter(e => e.method === 'owed'), e => e.amount);
  return `
  <div class="grid g3" style="margin-top:8px">
    <div class="stat"><div class="label">Drivers</div><div class="value">${S.drivers.length}</div><div class="sub">${S.drivers.filter(d => d.member).length} members</div></div>
    <div class="stat" data-nav-to="#drivers?owed=${owedOnly ? '' : '1'}" style="${owedOnly ? 'border-color:var(--accent)' : ''}"><div class="label">Owed to you</div><div class="value ${totalOwed ? 'warn' : ''}">${money(totalOwed)}</div></div>
    <div class="stat"><div class="label">No waiver</div><div class="value ${noWaiver ? 'bad' : ''}">${noWaiver}</div></div>
  </div>
  <div class="toolbar"><input type="search" id="driverSearch" placeholder="Search name, car, phone…" value="${esc(q.get('q') || '')}"><button class="btn primary" data-act="newDriver">＋ Driver</button></div>
  <div class="list">${list.map(({ d, st }) => `<div class="row" data-go="#driver/${d.id}">
    <div class="main"><div class="title">${esc(d.name)} ${d.member ? '<span class="chip accent">Member</span>' : ''} ${!d.waiver ? '<span class="chip bad">No waiver</span>' : ''} ${d.banned ? '<span class="chip bad">Banned</span>' : ''}</div>
    <div class="meta">${st.visits} visit${st.visits === 1 ? '' : 's'}${st.last ? ' · last ' + fmtDate(st.last, { day: 'numeric', month: 'short', year: '2-digit' }) : ''}${d.car ? ' · ' + esc(d.car) : ''}</div></div>
    <div class="amt">${money(st.spent)}${st.owed ? `<div class="meta warn">owes ${money(st.owed)}</div>` : '<div class="meta">spent</div>'}</div></div>`).join('') || '<div class="empty">No drivers yet — they are added automatically when you book someone into a track day.</div>'}</div>`;
};

views.driver = (q, id) => {
  const d = byId(S.drivers, id); if (!d) return '<div class="empty">Driver not found.</div>';
  setTitle(d.name);
  const st = driverStats(d);
  const ents = st.ents.map(e => ({ e, s: byId(S.sessions, e.sessionId) })).filter(x => x.s).sort((a, b) => b.s.date.localeCompare(a.s.date));
  return `
  <div class="card" style="margin-top:8px"><div style="display:flex;gap:10px;align-items:flex-start"><div class="grow"><h3>${esc(d.name)}</h3>
    <div class="chips" style="margin-top:6px">${d.member ? '<span class="chip accent">Member</span>' : ''}${d.waiver ? `<span class="chip cash">Waiver signed${d.waiverDate ? ' ' + fmtDate(d.waiverDate, { day: 'numeric', month: 'short', year: '2-digit' }) : ''}</span>` : '<span class="chip bad">No waiver</span>'}${d.banned ? '<span class="chip bad">Banned</span>' : ''}</div></div>
    <button class="btn sm" data-act="editDriver" data-id="${d.id}">Edit</button></div>
    <dl class="kv" style="margin-top:12px">${d.phone ? `<dt>Phone</dt><dd><a href="tel:${esc(d.phone)}" style="color:var(--accent)">${esc(d.phone)}</a></dd>` : ''}${d.email ? `<dt>Email</dt><dd>${esc(d.email)}</dd>` : ''}${d.car ? `<dt>Car</dt><dd>${esc(d.car)}</dd>` : ''}${d.emergency ? `<dt>Emergency</dt><dd>${esc(d.emergency)}</dd>` : ''}<dt>First visit</dt><dd>${st.first ? fmtDate(st.first) : '—'}</dd></dl>
    ${d.notes ? `<p class="small" style="white-space:pre-wrap;margin:10px 0 0">${esc(d.notes)}</p>` : ''}</div>
  <div class="grid g3" style="margin-top:10px">
    <div class="stat"><div class="label">Visits</div><div class="value">${st.visits}</div></div>
    <div class="stat"><div class="label">Total spent</div><div class="value">${money(st.spent)}</div></div>
    <div class="stat"><div class="label">Owes</div><div class="value ${st.owed ? 'warn' : ''}">${money(st.owed)}</div></div>
  </div>
  <h2>Visits</h2>
  <div class="list">${ents.map(({ e, s }) => `<div class="row" ${e.method === 'owed' ? `data-act="settle" data-id="${e.id}"` : `data-go="#day/${s.id}"`}>${dateBox(s.date)}<div class="main"><div class="title">${esc(s.type)}</div><div class="meta">${esc(e.type)}${e.method === 'owed' ? ' · tap to mark paid' : ''}</div></div><div class="amt">${money(e.amount)}<div>${accChip(e.method)}</div></div></div>`).join('') || '<div class="empty">No visits yet.</div>'}</div>
  ${st.buys.length ? `<h2>Bought from shop</h2><div class="list">${st.buys.map(m => `<div class="row" data-act="editMove" data-id="${m.id}"><div class="main"><div class="title">${m.qty} × ${esc(byId(S.items, m.itemId)?.name || '?')}</div><div class="meta">${fmtDate(m.date)}</div></div><div class="amt">${money(m.qty * m.unit)}</div></div>`).join('')}</div>` : ''}`;
};

views.tasks = (q) => {
  const showDone = q.get('done') === '1';
  const list = S.tasks.filter(t => showDone || !t.done).sort((a, b) => (a.done - b.done) || (a.due || '9999').localeCompare(b.due || '9999'));
  return `
  <div class="toolbar"><button class="btn primary" data-act="newTask">＋ New job</button><a class="btn ghost" href="#tasks?done=${showDone ? '' : '1'}">${showDone ? 'Hide done' : 'Show done'}</a></div>
  <div class="list">${list.map(t => `<div class="row ${t.done ? 'task-done' : ''}"><input type="checkbox" data-act="toggleTask" data-id="${t.id}" ${t.done ? 'checked' : ''} aria-label="Done">
    <div class="main" data-act="editTask" data-id="${t.id}"><div class="title">${esc(t.title)}</div><div class="meta">${esc(t.cat)}${t.due ? ` · due ${fmtDate(t.due, { day: 'numeric', month: 'short' })}` : ''}${t.notes ? ' · ' + esc(t.notes) : ''}</div></div>
    ${t.due && !t.done && t.due <= today() ? '<span class="chip bad">Due</span>' : ''}</div>`).join('') || '<div class="empty">Nothing to do 🎉 Add maintenance jobs, things to buy, layout changes…</div>'}</div>`;
};

views.reports = (q) => {
  const L = ledger();
  const years = [...new Set([String(new Date().getFullYear()), ...L.map(r => r.date.slice(0, 4)), ...S.sessions.map(s => s.date.slice(0, 4))])].sort().reverse();
  const months = [...new Set([thisMonth(), ...L.map(r => r.date.slice(0, 7)), ...S.sessions.map(s => s.date.slice(0, 7))])].sort().reverse();
  const period = q.get('p') || String(new Date().getFullYear());
  const pt = periodTotals(period, L);
  const cats = (sign) => { const o = {}; for (const r of pt.rows) if (Math.sign(r.amt) === sign) o[r.cat] = (o[r.cat] || 0) + Math.abs(r.amt); return Object.entries(o).sort((a, b) => b[1] - a[1]); };
  const inc = cats(1), exp = cats(-1);
  const sess = S.sessions.filter(s => inPeriod(s.date, period) && s.status !== 'cancelled' && s.date <= today()).sort((a, b) => b.date.localeCompare(a.date));
  const stats = sess.map(s => ({ s, st: sessionStats(s) }));
  const entCount = sum(stats, x => x.st.drivers);
  const unique = new Set(stats.flatMap(x => x.st.ents.map(e => e.driverId)));
  const newDrivers = [...unique].filter(id => { const ds = driverStats(byId(S.drivers, id) || { id }); return ds.first && inPeriod(ds.first, period); }).length;
  const byDow = {}; for (const x of stats) { const k = toDate(x.s.date).toLocaleDateString('en-GB', { weekday: 'long' }); (byDow[k] ||= []).push(x.st.drivers); }
  const sales = S.moves.filter(m => m.type === 'sell' && inPeriod(m.date, period));
  const top = {}; for (const m of sales) { const t = top[m.itemId] ||= { qty: 0, rev: 0, profit: 0 }; t.qty += num(m.qty); t.rev += m.qty * m.unit; t.profit += m.qty * (m.unit - m.cost); }
  const topList = Object.entries(top).sort((a, b) => b[1].rev - a[1].rev).slice(0, 10);
  // 12-month trend ending at selected period (or now)
  const end = period.length === 7 ? period : period === 'all' ? thisMonth() : (period === String(new Date().getFullYear()) ? thisMonth() : period + '-12');
  const trend = []; { let [y, m] = end.split('-').map(Number); for (let i = 0; i < 12; i++) { trend.unshift(`${y}-${pad(m)}`); m--; if (!m) { m = 12; y--; } } }
  const tvals = trend.map(ym => periodTotals(ym, L)); const tmax = Math.max(1, ...tvals.flatMap(t => [t.income, t.expenses]));
  const catTable = (rows, total) => rows.length ? `<div class="list">${rows.map(([c, v]) => `<div class="row" style="cursor:default"><div class="main"><div class="title">${esc(c)}</div><div class="meter"><div style="width:${(v / total * 100).toFixed(1)}%"></div></div></div><div class="amt">${money(v)}<div class="meta">${(v / total * 100).toFixed(0)}%</div></div></div>`).join('')}</div>` : '<div class="card empty">Nothing yet.</div>';
  return `
  <div class="toolbar"><select data-nav="#reports?p=">
    ${years.map(y => `<option value="${y}" ${y === period ? 'selected' : ''}>Year ${y}</option>`).join('')}
    ${months.map(m => `<option value="${m}" ${m === period ? 'selected' : ''}>${fmtMonth(m)}</option>`).join('')}
    <option value="all" ${period === 'all' ? 'selected' : ''}>All time</option></select></div>
  <div class="grid g3">
    <div class="stat"><div class="label">Money in</div><div class="value good">${money(pt.income)}</div></div>
    <div class="stat"><div class="label">Money out</div><div class="value bad">${money(pt.expenses)}</div></div>
    <div class="stat hero"><div class="label">Profit</div><div class="value">${money(pt.net)}</div></div>
  </div>
  <h2>Last 12 months</h2>
  <div class="card"><div class="bars">${trend.map((ym, i) => `<div class="col" title="${fmtMonth(ym)}: in ${money(tvals[i].income)}, out ${money(tvals[i].expenses)}"><div class="pair"><div class="b in" style="height:${tvals[i].income / tmax * 100}%"></div><div class="b out" style="height:${tvals[i].expenses / tmax * 100}%"></div></div><div class="lbl">${toDate(ym + '-01').toLocaleDateString('en-GB', { month: 'narrow' })}</div></div>`).join('')}</div>
  <div class="legend"><span><i style="background:var(--good)"></i>Money in</span><span><i style="background:var(--bad)"></i>Money out</span></div></div>
  <h2>Attendance</h2>
  <div class="grid g4">
    <div class="stat"><div class="label">Days open</div><div class="value">${sess.length}</div></div>
    <div class="stat"><div class="label">Entries</div><div class="value">${entCount}</div><div class="sub">${sess.length ? (entCount / sess.length).toFixed(1) : 0} per day</div></div>
    <div class="stat"><div class="label">Different drivers</div><div class="value">${unique.size}</div></div>
    <div class="stat"><div class="label">New drivers</div><div class="value">${newDrivers}</div></div>
  </div>
  ${Object.keys(byDow).length ? `<div class="card" style="margin-top:10px"><div class="small muted" style="margin-bottom:6px">Average drivers by day of week</div><dl class="kv">${Object.entries(byDow).sort((a, b) => sum(b[1]) / b[1].length - sum(a[1]) / a[1].length).map(([k, v]) => `<dt>${k} (${v.length} day${v.length > 1 ? 's' : ''})</dt><dd>${(sum(v) / v.length).toFixed(1)}</dd>`).join('')}</dl></div>` : ''}
  <h2>Income by category</h2>${catTable(inc, pt.income)}
  <h2>Spending by category</h2>${catTable(exp, pt.expenses)}
  <h2>Best sellers</h2>
  ${topList.length ? `<div class="table-wrap"><table><tr><th>Item</th><th class="r">Qty</th><th class="r">Sales</th><th class="r">Profit</th></tr>${topList.map(([id, t]) => `<tr><td>${esc(byId(S.items, id)?.name || '?')}</td><td class="r">${t.qty}</td><td class="r">${money(t.rev)}</td><td class="r">${money(t.profit)}</td></tr>`).join('')}</table></div>` : '<div class="card empty">No sales in this period.</div>'}
  <h2>Track days</h2>
  ${stats.length ? `<div class="table-wrap"><table><tr><th>Date</th><th>Type</th><th class="r">Drivers</th><th class="r">Takings</th><th class="r">Profit</th></tr>${stats.map(({ s, st }) => `<tr data-go="#day/${s.id}" style="cursor:pointer"><td class="nowrap">${fmtDate(s.date, { day: 'numeric', month: 'short', year: '2-digit' })}</td><td>${esc(s.type)}</td><td class="r">${st.drivers}</td><td class="r">${money(st.takings)}</td><td class="r ${st.net < 0 ? 'bad' : ''}">${money(st.net)}</td></tr>`).join('')}</table></div>` : '<div class="card empty">No track days in this period.</div>'}
  <h2>Export (for your accountant / spreadsheet)</h2>
  <div class="btns"><button class="btn sm" data-act="csv" data-what="ledger" data-p="${period}">Money (CSV)</button><button class="btn sm" data-act="csv" data-what="entries" data-p="${period}">Driver entries (CSV)</button><button class="btn sm" data-act="csv" data-what="days" data-p="${period}">Track days (CSV)</button><button class="btn sm" data-act="csv" data-what="stock">Stock list (CSV)</button></div>`;
};

views.more = () => {
  const link = (href, icon, label, sub) => `<a class="row" href="${href}"><span style="font-size:20px;width:26px;text-align:center">${icon}</span><div class="main"><div class="title">${label}</div><div class="meta">${sub}</div></div><span class="muted">›</span></a>`;
  return `<div class="list" style="margin-top:8px">
    ${link('#partners', '🤝', 'Partners', `What ${partners().join(' & ')} have put in and taken out`)}
    ${link('#drivers', '🧑‍🔧', 'Drivers', `${S.drivers.length} drivers · visits, waivers, money owed`)}
    ${link('#reports', '📊', 'Reports', 'Profit, attendance, best sellers, CSV export')}
    ${link('#tasks', '🔧', 'Jobs & maintenance', `${openTasks().length} open`)}
    ${link('#settings', '⚙️', 'Settings & backup', 'Prices, accounts, categories, backup/restore')}
  </div>
  <p class="small muted" style="margin-top:18px;text-align:center"><span class="sync-dot" data-s="${Sync.status}"></span> ${esc(syncText())}</p>`;
};

views.settings = () => {
  const st = S.settings; const b = balances();
  return `
  <h2>Track</h2>
  <div class="card"><div class="form-row"><div class="field"><label>Track name</label><input data-set="name" value="${esc(st.name)}"></div><div class="field"><label>Currency symbol</label><input data-set="currency" value="${esc(st.currency)}"></div></div></div>
  <h2>Entry prices<span class="grow"></span><button class="btn sm" data-act="addEntryType">＋ Add</button></h2>
  <div class="list">${st.entryTypes.map((t, i) => `<div class="row" data-act="editEntryType" data-i="${i}"><div class="main"><div class="title">${esc(t.name)}</div></div><div class="amt">${money(t.fee)}</div></div>`).join('')}</div>
  <h2>Money accounts<span class="grow"></span><button class="btn sm" data-act="addAccount">＋ Add</button></h2>
  <div class="list">${S.accounts.map(a => `<div class="row" data-act="editAccount" data-id="${a.id}"><div class="main"><div class="title">${esc(a.name)}</div><div class="meta">Starting balance ${money(a.opening)}</div></div><div class="amt">${money(b[a.id])}</div></div>`).join('')}</div>
  <p class="small muted">Set the starting balance to what was in each account on the day you started using this app.</p>
  <h2>Partners & day types</h2>
  <div class="card">
    <div class="field"><label>Partners (comma separated)</label><input data-setlist="partners" value="${esc(partners().join(', '))}"><div class="hint">Renaming someone updates their past records too.</div></div>
    <div class="field"><label>Types of track day</label><textarea data-setlist="sessionTypes">${esc(st.sessionTypes.join(', '))}</textarea></div>
  </div>
  <h2>Categories</h2>
  <div class="card">
    <div class="field"><label>Stock categories (comma separated)</label><textarea data-setlist="stockCats">${esc(st.stockCats.join(', '))}</textarea></div>
    <div class="field"><label>Expense categories</label><textarea data-setlist="expenseCats">${esc(st.expenseCats.join(', '))}</textarea></div>
    <div class="field"><label>Income categories</label><textarea data-setlist="incomeCats">${esc(st.incomeCats.join(', '))}</textarea></div>
  </div>
  <h2>Backup & restore</h2>
  <div class="card">
    <p class="small" style="margin-top:0"><span class="sync-dot" data-s="${Sync.status}"></span> <b id="syncText">${esc(syncText())}</b></p>
    <p class="small">${Sync.db ? 'Your data is saved to your Claude account, so it is safe if you clear your browser or change phone. A backup file is still a good idea once a month.' : 'Everything is stored on this device only. Download a backup file regularly and keep it somewhere safe (email it to yourself, Google Drive, iCloud).'} ${st.lastBackup ? `<br><b>Last backup: ${fmtDate(st.lastBackup.slice(0, 10))}</b>` : '<br><b class="warn">No backup made yet.</b>'}</p>
    <div class="btns"><button class="btn primary" data-act="backup">⬇ Download backup</button><label class="btn">⬆ Restore from file<input type="file" accept=".json,application/json" id="restoreFile" hidden></label></div>
  </div>
  <h2>Danger zone</h2>
  <div class="card"><div class="btns"><button class="btn sm" data-act="demo">Load example data</button><button class="btn danger sm" data-act="wipe">Erase everything</button></div>
  <p class="small muted">Example data lets you explore the app. Erase it before you start for real.</p></div>`;
};

/* ---------- CSV ---------- */
function csv(rows) { return rows.map(r => r.map(v => { v = String(v ?? ''); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',')).join('\n'); }
async function download(name, text, type = 'text/csv') {
  if (typeof window.claude !== 'undefined' && window.claude.use) {
    const dl = await window.claude.use('downloads').catch(() => null);
    if (dl) {
      try { await dl.save({ filename: name, data: text }); toast('File saved'); }
      catch (e) { if (e && e.code !== 'declined') toast(e && e.code === 'host_unavailable' ? 'This app can\'t save files — open the page in a browser to download' : 'Couldn\'t save the file'); }
      return;
    }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function exportCsv(what, period) {
  const tag = period ? `-${period}` : '';
  if (what === 'ledger') download(`sector13-money${tag}.csv`, csv([['Date', 'Account', 'Category', 'Description', 'Amount'], ...ledger().filter(r => inPeriod(r.date, period)).reverse().map(r => [r.date, accName(r.acc), r.cat, r.desc, r.amt.toFixed(2)])]));
  if (what === 'entries') download(`sector13-entries${tag}.csv`, csv([['Date', 'Session', 'Driver', 'Entry type', 'Amount', 'Paid by'], ...S.entries.map(e => ({ e, s: byId(S.sessions, e.sessionId) })).filter(x => x.s && inPeriod(x.s.date, period)).sort((a, b) => a.s.date.localeCompare(b.s.date)).map(({ e, s }) => [s.date, s.type, driverName(e.driverId), e.type, num(e.amount).toFixed(2), accName(e.method)])]));
  if (what === 'days') download(`sector13-days${tag}.csv`, csv([['Date', 'Type', 'Status', 'Drivers', 'Entry fees', 'Shop sales', 'Shop profit', 'Costs', 'Profit', 'Notes'], ...S.sessions.filter(s => inPeriod(s.date, period)).sort((a, b) => a.date.localeCompare(b.date)).map(s => { const st = sessionStats(s); return [s.date, s.type, s.status, st.drivers, st.entryTotal.toFixed(2), st.shop.toFixed(2), (st.shop - st.shopCost).toFixed(2), st.expTotal.toFixed(2), st.net.toFixed(2), s.notes]; })]));
  if (what === 'partners') { const st = partnerStats(period); download(`sector13-partners${tag}.csv`, csv([['Date', 'Partner', 'What', 'Detail', 'Amount (+ put in / − taken out)'], ...partners().flatMap(p => st[p].rows).sort((a, b) => a.date.localeCompare(b.date)).map(r => [r.date, r.p, r.title, r.meta, r.amt.toFixed(2)])])); }
  if (what === 'stock') download('sector13-stock.csv', csv([['Item', 'Category', 'Code', 'Qty', 'Cost', 'Price', 'Stock value', 'Supplier'], ...S.items.map(i => [i.name, i.cat, i.sku, itemQty(i), num(i.cost).toFixed(2), num(i.price).toFixed(2), (itemQty(i) * num(i.cost)).toFixed(2), i.supplier])]));
}

/* ---------- demo data ---------- */
function loadDemo() {
  const st = defaultState(); st.accounts[0].opening = 150; st.accounts[1].opening = 1200;
  const names = ['Jake M', 'Ryan T', 'Sophie K', 'Dan P', 'Liam W', 'Chris B', 'Aaron S', 'Megan L', 'Tom H', 'Kieran J', 'Harvey (Jr)', 'Marcus D'];
  const cars = ['Yokomo MD 2.0', 'Rhino Racing RR', 'Reve D RDX', 'MST RMX 2.5', 'Overdose Galm', 'Yokomo YD-2'];
  st.drivers = names.map((n, i) => ({ id: uid() + i, name: n, phone: '07' + String(700000000 + i * 1234567).slice(0, 9), car: cars[i % cars.length], waiver: i !== 7, member: i < 4, created: '2026-08-01' }));
  const items = [['DS Racing FFF Zero tyres (4)', 'Tyres', 14, 22, 6], ['Yokomo DRC tyres (4)', 'Tyres', 9, 15, 2], ['Pinion 22T 48dp', 'Pinions', 3, 6, 4], ['Pinion 24T 48dp', 'Pinions', 3, 6, 1], ['Spur 76T 48dp', 'Spur gears', 4, 8, 3], ['Lexan body - clear', 'Bodies', 18, 30, 2], ['Bearing set 5x10', 'Bearings', 4, 8, 5], ['Can of drink', 'Drinks & snacks', 0.45, 1.2, 44]];
  st.items = items.map(([name, cat, cost, price, q], i) => ({ id: 'it' + i, name, cat, sku: '', cost, price, startQty: q + 4, reorder: 2, supplier: i < 2 ? 'Drift HQ' : 'RC Spares UK' }));
  const add = (d) => { const x = new Date(); x.setDate(x.getDate() - d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
  const days = [84, 77, 70, 63, 56, 49, 42, 35, 28, 21, 14, 7, 3];
  for (const [k, ago] of days.entries()) {
    const s = { id: 's' + k, date: add(ago), type: k % 4 === 3 ? 'Club night' : 'Open practice', start: '10:00', end: '17:00', float: 50, status: 'open', notes: '', layout: k < 6 ? 'Layout A' : 'Layout B' };
    st.sessions.push(s);
    const count = 5 + ((k * 7) % 6);
    for (let j = 0; j < count; j++) {
      const d = st.drivers[(j + k) % st.drivers.length];
      st.entries.push({ id: uid() + k + j, sessionId: s.id, driverId: d.id, type: d.member ? 'Member' : 'Full day', amount: d.member ? 10 : 15, method: j === 2 && k === 12 ? 'owed' : j % 3 === 0 ? 'paypal' : 'cash', note: '' });
    }
    st.moves.push({ id: uid() + 'm' + k, type: 'sell', itemId: 'it' + (k % 5), qty: 1, unit: items[k % 5][3], cost: items[k % 5][2], method: 'cash', date: s.date, sessionId: s.id, driverId: '' });
    st.moves.push({ id: uid() + 'd' + k, type: 'sell', itemId: 'it7', qty: 3, unit: 1.2, cost: 0.45, method: 'cash', date: s.date, sessionId: s.id, driverId: '' });
    if (k % 2 === 0) st.txns.push({ id: uid() + 't' + k, kind: 'transfer', date: s.date, account: 'cash', toAccount: 'bank', amount: 60, note: 'Banked takings' });
  }
  st.sessions.push({ id: 'snext', date: add(-4), type: 'Competition', start: '09:30', end: '18:00', float: 50, status: 'planned', notes: 'Winter series round 1', layout: '' });
  for (let i = 0; i < 3; i++) { st.txns.push({ id: uid() + 'r' + i, kind: 'out', date: add(80 - i * 30), account: 'bank', amount: 450, category: 'Rent', note: 'Unit rent' }); st.txns.push({ id: uid() + 'e' + i, kind: 'out', date: add(75 - i * 30), account: 'bank', amount: 95, category: 'Electricity', note: 'Electric bill' }); }
  st.moves.push({ id: uid() + 'b', type: 'buy', itemId: 'it0', qty: 6, unit: 14, method: 'bank', date: add(40), supplier: 'Drift HQ' });
  st.txns.push({ id: uid() + 'h', kind: 'in', date: add(20), account: 'bank', amount: 120, category: 'Private hire', note: 'Birthday party hire' });
  st.tasks = [{ id: uid() + 'k1', title: 'Re-tape barrier joins on back straight', cat: 'Maintenance', due: add(1), notes: '', done: false }, { id: uid() + 'k2', title: 'Order more 24T pinions', cat: 'To buy', due: '', notes: '', done: false }, { id: uid() + 'k3', title: 'Book trophies for winter series', cat: 'Event', due: add(-2), notes: '', done: false }];
  S = st;
}

/* ---------- routing & events ---------- */
const TITLES = { home: '', partners: 'Partners', days: 'Track days', money: 'Money', stock: 'Stock', more: 'More', drivers: 'Drivers', reports: 'Reports', tasks: 'Jobs & maintenance', settings: 'Settings' };
const TAB_OF = { partners: 'money', day: 'days', item: 'stock', driver: 'more', drivers: 'more', reports: 'more', tasks: 'more', settings: 'more' };
function setTitle(t) { $('#pageTitle').textContent = t; }
// In-app router (no URL hash, so it works inside Claude's page viewer too)
let route = 'home'; const backStack = [];
function go(r, opts = {}) {
  r = String(r).replace(/^#/, '') || 'home';
  if (opts.tab) backStack.length = 0; else if (!opts.replace && r !== route) backStack.push(route);
  route = r; render();
}
function parseHash() {
  const h = route || 'home';
  const [path, qs] = h.split('?'); const [view, id] = path.split('/');
  return { view: views[view] ? view : 'home', id, q: new URLSearchParams(qs || '') };
}
function render() {
  const { view, id, q } = parseHash();
  setTitle(view in TITLES ? TITLES[view] : S.settings.name);
  const scroll = render._last === route ? window.scrollY : 0;
  $('#app').innerHTML = views[view](q, id);
  render._last = route;
  document.body.dataset.view = view;
  window.scrollTo(0, scroll);
  document.querySelectorAll('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === (TAB_OF[view] || view)));
  $('#backBtn').hidden = !['day', 'item', 'driver', 'drivers', 'reports', 'tasks', 'settings', 'partners'].includes(view);
  bindViewInputs();
}
function bindViewInputs() {
  const ss = $('#stockSearch'); if (ss) ss.oninput = debounce(() => { const q = parseHash().q; q.set('q', ss.value); go('stock?' + q, { replace: true }); const n = $('#stockSearch'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250);
  const ds = $('#driverSearch'); if (ds) ds.oninput = debounce(() => { const q = parseHash().q; q.set('q', ds.value); go('drivers?' + q, { replace: true }); const n = $('#driverSearch'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250);
  document.querySelectorAll('[data-set]').forEach(el => el.onchange = () => { S.settings[el.dataset.set] = el.value.trim() || (el.dataset.set === 'currency' ? '£' : 'Sector13'); save(); toast('Saved'); render(); });
  document.querySelectorAll('[data-setlist]').forEach(el => el.onchange = () => {
    const key = el.dataset.setlist; const list = [...new Set(el.value.split(',').map(x => x.trim()).filter(Boolean))]; if (!list.length) return;
    if (key === 'partners') {
      const old = partners();
      if (old.length === list.length) old.forEach((o, i) => { const n = list[i]; if (o === n) return;
        for (const t of S.txns) { if (t.account === 'p:' + o) t.account = 'p:' + n; if (t.partner === o) t.partner = n; if (t.toPartner === o) t.toPartner = n; }
        for (const m of S.moves) if (m.method === 'p:' + o) m.method = 'p:' + n; });
    }
    S.settings[key] = list; save(); toast('Saved'); render();
  });
  const rf = $('#restoreFile'); if (rf) rf.onchange = () => {
    const f = rf.files[0]; if (!f) return;
    f.text().then(async t => {
      const d = JSON.parse(t);
      if (!d.sessions || !d.accounts) throw new Error('that file is not a Sector13 backup');
      if (!(await ask(`Restore backup with ${d.sessions.length} track days, ${(d.drivers || []).length} drivers and ${(d.items || []).length} stock items? This replaces your current data.`, { ok: 'Restore', danger: true }))) return;
      S = mergeState(d); migrate(S); save(); toast('Backup restored'); go('#home');
    }).catch(err => toast('Could not restore: ' + err.message)).finally(() => { rf.value = ''; });
  };
}
function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

document.addEventListener('change', e => {
  const sel = e.target.closest('select[data-nav]'); if (sel) go(sel.dataset.nav + encodeURIComponent(sel.value));
});
document.addEventListener('click', e => {
  const link = e.target.closest('a[href^="#"]');
  if (link) { e.preventDefault(); go(link.getAttribute('href'), { tab: !!link.closest('.tabbar') }); return; }
  const act = e.target.closest('[data-act]');
  if (act && $('#app').contains(act)) {
    e.stopPropagation(); const id = act.dataset.id;
    const A = {
      newSession: () => sessionForm(),
      editSession: () => sessionForm(byId(S.sessions, id)),
      addEntry: () => entryForm(id),
      addRegular: () => quickEntry(id, byId(S.drivers, act.dataset.driver)),
      quickSell: () => quickSell(id, byId(S.items, act.dataset.item)),
      evenUp: () => { const P = partners(); const st = partnerStats('all'); const diff = round2((st[P[0]].net - st[P[1]].net) / 2); const [from, to] = diff > 0 ? [P[1], P[0]] : [P[0], P[1]]; txnForm('settle', null, { partner: from, amount: Math.abs(diff).toFixed(2) }); setTimeout(() => { const f = $('#mf'); if (f) { f.elements.toPartner.value = to; f.querySelectorAll('[data-seg=toPartner] button').forEach(b => b.classList.toggle('on', b.dataset.v === to)); } }, 0); },
      editEntry: () => { const en = byId(S.entries, id); entryForm(en.sessionId, en); },
      sell: () => sellForm(id),
      sellItem: () => sellForm(null, id),
      buy: () => buyForm(),
      buyItem: () => buyForm(id),
      adjust: () => adjustForm(id),
      newItem: () => itemForm(),
      editItem: () => itemForm(byId(S.items, id)),
      editMove: () => { const m = byId(S.moves, id); m.type === 'sell' ? sellForm(m.sessionId, m.itemId, m) : m.type === 'buy' ? buyForm(m.itemId, m) : adjustForm(null, m); },
      txn: () => txnForm(act.dataset.kind),
      editTxn: () => { const t = byId(S.txns, id); txnForm(t.kind, t); },
      dayExpense: () => txnForm('out', null, { sessionId: id, date: byId(S.sessions, id).date }),
      dayIncome: () => txnForm('in', null, { sessionId: id, date: byId(S.sessions, id).date }),
      cashCount: () => cashCountForm(),
      cashUp: () => { const s = byId(S.sessions, id); const st = sessionStats(s); openForm({ title: 'Count the cash tin', fields: [{ type: 'html', html: `<p class="muted">Should be <b>${money(st.expectedCash)}</b> (float ${money(s.float)} + cash taken − cash spent)</p>` }, { name: 'counted', label: 'Cash counted', type: 'number', value: s.counted ?? '', required: true }], onSave: v => { s.counted = v.counted; const diff = round2(num(v.counted) - st.expectedCash); toast(diff ? `Difference ${money(diff, true)}` : 'Spot on ✓'); } }); },
      bankCash: () => { const s = byId(S.sessions, id); const st = sessionStats(s); txnForm('transfer', null); setTimeout(() => { const f = $('#mf'); if (f) { f.elements.amount.value = Math.max(0, round2(st.expectedCash - num(s.float))).toFixed(2); f.elements.account.value = 'cash'; f.elements.toAccount.value = 'bank'; f.elements.note.value = 'Banked takings ' + fmtDate(s.date, { day: 'numeric', month: 'short' }); f.elements.date.value = today(); } }, 0); },
      newDriver: () => driverForm(),
      editDriver: () => driverForm(byId(S.drivers, id)),
      settle: () => settleOwedForm(byId(S.entries, id)),
      newTask: () => taskForm(),
      editTask: () => taskForm(byId(S.tasks, id)),
      toggleTask: () => { const t = byId(S.tasks, id); t.done = act.checked; t.doneDate = t.done ? today() : ''; save(); setTimeout(render, 150); },
      csv: () => exportCsv(act.dataset.what, act.dataset.p === 'all' ? '' : act.dataset.p),
      backup: async () => { await download(`sector13-backup-${today()}.json`, JSON.stringify(S, null, 1), 'application/json'); S.settings.lastBackup = new Date().toISOString(); save(); render(); },
      demo: async () => { if (await ask('Replace everything with example data?', { ok: 'Load example data', danger: true })) { loadDemo(); save(); go('#home'); toast('Example data loaded'); } },
      wipe: async () => { const v = await ask('Erase ALL data? Download a backup first. Type ERASE to confirm.', { ok: 'Erase everything', danger: true, input: 'ERASE' }); if (v === 'ERASE') { S = defaultState(); save(); go('#home'); toast('All data erased'); } else if (v !== null) toast('Not erased — type ERASE exactly'); },
      addEntryType: () => entryTypeForm(),
      editEntryType: () => entryTypeForm(+act.dataset.i),
      addAccount: () => accountForm(),
      editAccount: () => accountForm(byId(S.accounts, id)),
    };
    A[act.dataset.act]?.(); return;
  }
  const g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
  const n = e.target.closest('[data-nav-to]'); if (n) { go(n.dataset.navTo); return; }
  const l = e.target.closest('[data-ledger]');
  if (l) {
    const [src, id, itemId, sessionId] = l.dataset.ledger.split(':');
    if (src === 'txn') { const t = byId(S.txns, id); txnForm(t.kind, t); }
    else if (src === 'entry') go('#day/' + sessionId);
    else if (src === 'move') go('#item/' + itemId);
  }
});

function entryTypeForm(i) {
  const isNew = i === undefined; const t = isNew ? { name: '', fee: '' } : S.settings.entryTypes[i];
  openForm({ title: isNew ? 'New entry price' : 'Edit entry price', fields: [{ name: 'name', label: 'Name', value: t.name, required: true, placeholder: 'e.g. Evening session' }, { name: 'fee', label: 'Price', type: 'number', value: t.fee }],
    onSave: v => { const o = { name: v.name, fee: num(v.fee) }; if (isNew) S.settings.entryTypes.push(o); else S.settings.entryTypes[i] = o; },
    onDelete: isNew || S.settings.entryTypes.length < 2 ? null : () => S.settings.entryTypes.splice(i, 1) });
}
function accountForm(a) {
  const isNew = !a; a = a || { id: uid(), name: '', opening: 0, takesPayments: true };
  const used = !isNew && ledger().some(r => r.acc === a.id);
  openForm({ title: isNew ? 'New account' : 'Edit account', fields: [{ name: 'name', label: 'Name', value: a.name, required: true, placeholder: 'e.g. PayPal, SumUp, Savings' }, { name: 'opening', label: 'Starting balance', type: 'number', value: a.opening }, { name: 'takesPayments', label: 'Drivers and shop customers can pay into this', type: 'checkbox', value: a.takesPayments }],
    onSave: v => { Object.assign(a, v, { opening: num(v.opening) }); if (isNew) S.accounts.push(a); },
    onDelete: isNew || used || ['cash', 'bank'].includes(a.id) ? null : () => { S.accounts = S.accounts.filter(x => x.id !== a.id); } });
}

$('#backBtn').onclick = () => { route = backStack.pop() || 'home'; render(); };
$('#quickBtn').onclick = quickAdd;
render();
startSync();

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
