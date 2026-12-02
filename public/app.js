'use strict';
/* Vanagopal Kanakku – single-page frontend (no build step). */

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 0 });
const money = (p) => inr.format((p || 0) / 100);
const moneyOrDash = (p) => (p ? money(p) : '<span class="muted">–</span>');
const localISO = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => localISO();
const thisMonth = () => localISO().slice(0, 7);
const monthLabel = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
const dateLabel = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

let me = null;
let cache = { flats: null, categories: null };

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body !== undefined) {
    if (opts.raw) { init.body = opts.body; init.headers['Content-Type'] = opts.contentType; }
    else { init.body = JSON.stringify(opts.body); init.headers['Content-Type'] = 'application/json'; }
  }
  const res = await fetch(`/api${path}`, init);
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && path !== '/login') { me = null; route('#/login'); throw new Error('Session expired'); }
  if (!res.ok) {
    const e = new Error(data?.error || `Request failed (${res.status})`);
    e.details = data?.details;
    throw e;
  }
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 2500);
}

function openModal(html, onMount) {
  const d = $('#modal');
  $('#modal-body').innerHTML = html;
  d.showModal();
  onMount?.($('#modal-body'));
}
const closeModal = () => $('#modal').close();

async function flats(force) { if (force || !cache.flats) cache.flats = await api('/flats'); return cache.flats; }
async function categories(force) { if (force || !cache.categories) cache.categories = await api('/categories'); return cache.categories; }
const isAdmin = () => me?.role === 'admin';
// "Owners Shared" = one view-only login shared in the owners' WhatsApp group.
const roleLabel = (u, short) => (u.role === 'admin' ? 'Admin' : u.shared ? (short ? 'Shared' : 'Owners Shared')
  : (short ? 'View only' : 'Owner (view only)'));

// ---------------- Routing ----------------
const routes = {
  '/login': viewLogin,
  '/': viewDashboard,
  '/ledger': viewLedger,
  '/dues': viewDues,
  '/summary': viewSummary,
  '/manage': viewManage,
  '/users': viewUsers,
  '/account': viewAccount,
};

function navLinks() {
  const items = [['/', 'Dashboard'], ['/ledger', 'Ledger'], ['/dues', 'Dues'], ['/summary', 'Summary']];
  if (isAdmin()) items.push(['/manage', 'Flats & Settings'], ['/users', 'Users']);
  if (!me.shared) items.push(['/account', 'My account']); // shared login cannot change its password
  const cur = location.hash.slice(1) || '/';
  $('#nav').innerHTML = items.map(([h, l]) =>
    `<a href="#${h}" class="${cur.split('?')[0] === h ? 'active' : ''}">${l}</a>`).join('');
}

async function route(hash) {
  if (hash && location.hash !== hash) { location.hash = hash; return; }
  const path = (location.hash.slice(1) || '/').split('?')[0];
  const isJoin = path.startsWith('/join/');
  if (!me && path !== '/login' && !isJoin) {
    try { me = await api('/me'); } catch { me = null; }
    if (!me) { location.hash = '#/login'; return; }
  }
  const header = $('#topbar');
  header.hidden = !me;
  document.body.classList.toggle('auth', !me || path === '/login' || isJoin);
  if (isJoin) header.hidden = true;
  if (me) {
    $('#assoc-name').textContent = me.settings.association_name || 'Apartment';
    $('#who-name').textContent = me.display_name;
    $('#who-role').textContent = roleLabel(me, matchMedia('(max-width: 640px)').matches);
    $('#who-role').className = `pill ${me.role === 'admin' ? 'admin' : ''}`;
    navLinks();
  }
  if ($('#modal').open) closeModal(); // never leave a dialog over a different page
  const view = isJoin ? viewJoin : (routes[path] || viewDashboard);
  const el = $('#view');
  el.innerHTML = '<p class="muted">Loading…</p>';
  try { await view(el); } catch (e) { el.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', () => route());
$('#logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST', body: {} }).catch(() => {});
  me = null; cache = { flats: null, categories: null };
  route('#/login');
});
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ---------------- Login ----------------
function authShell(cardHtml) {
  return `
    <div class="auth-wrap">
      <div class="auth-photo" role="img" aria-label="Vanagopal Enclave building at night">
        <div class="caption"><span>Welcome home</span><b>${esc(me?.settings?.association_name || 'Vanagopal Enclave')}</b></div>
      </div>
      <div class="auth-panel">
        <div style="width:100%;display:grid;justify-items:center">
          <div class="auth-card">${cardHtml}</div>
          <div class="auth-foot">Owners' maintenance &amp; corpus fund accounts</div>
        </div>
      </div>
    </div>`;
}

async function viewLogin(el) {
  $('#topbar').hidden = true;
  document.body.classList.add('auth');
  const setup = await api('/setup').catch(() => ({}));
  if (setup.needs_setup) return viewSetup(el, setup);
  el.innerHTML = authShell(`
      <h1>Sign in</h1>
      <p class="lead">View the apartment's maintenance accounts, dues and expenses.</p>
      <form id="f">
        <label>Username <input name="username" autocomplete="username" autocapitalize="none" required autofocus></label>
        <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
        <div class="err" id="err"></div>
        <button class="btn primary">Sign in</button>
      </form>`);
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/login', { method: 'POST', body: Object.fromEntries(fd) });
      me = await api('/me');
      route(me.must_change_password ? '#/account' : '#/');
    } catch (err) { $('#err').textContent = err.message; }
  });
}

// ---------------- Join via invite link ----------------
async function viewJoin(el) {
  document.body.classList.add('auth');
  const token = (location.hash.split('/join/')[1] || '').split('?')[0];
  let inv;
  try { inv = await api('/invite/check', { method: 'POST', body: { token } }); } catch (e) {
    el.innerHTML = authShell(`<h1>Invite link</h1><p class="lead">${esc(e.message)}</p>
      <a class="btn primary" href="#/login" style="justify-content:center">Go to sign in</a>`);
    return;
  }
  el.innerHTML = authShell(`
      <h1>Create your login</h1>
      <p class="lead">For flat <b>${esc(inv.flat_code)}</b> (${esc(inv.owner_name)}). You'll be able to view the
        apartment's accounts, dues and expenses. This link works once.</p>
      <form id="f">
        <label>Your name <input name="display_name" required maxlength="80" value="${esc(inv.owner_name)}"></label>
        <label>Choose a username <input name="username" required autocapitalize="none" autocomplete="username"
          pattern="[a-zA-Z0-9._\\-]{3,32}" placeholder="e.g. ${esc(inv.flat_code.toLowerCase())}-name"></label>
        <label>Choose a password (min 8 characters) <input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <label>Confirm password <input name="confirm" type="password" minlength="8" required autocomplete="new-password"></label>
        <div class="err" id="err"></div>
        <button class="btn primary">Create login</button>
      </form>`);
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    if (b.password !== b.confirm) { $('#err').textContent = 'Passwords do not match'; return; }
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      await api('/invite/accept', { method: 'POST', body: { token, display_name: b.display_name, username: b.username, password: b.password } });
      me = await api('/me');
      history.replaceState(null, '', '#/'); // drop the token from the address bar
      toast('Welcome! Your login is ready.');
      route();
    } catch (err) { $('#err').textContent = err.message; btn.disabled = false; }
  });
}

async function viewSetup(el, setup) {
  if (!setup.setup_enabled) {
    el.innerHTML = authShell(`<h1>Setup required</h1>
      <p class="lead">No admin account exists yet. Set the <code>SETUP_TOKEN</code> environment variable on the server,
      or run <code>npm run create-admin</code>, then reload this page.</p>`);
    return;
  }
  el.innerHTML = authShell(`
      <h1>Create the first admin</h1>
      <p class="lead">This screen only works once. After an admin exists, it is disabled.</p>
      <form id="f">
        <label>Setup code <input name="setup_token" required autocomplete="off"></label>
        <label>Your name <input name="display_name" required></label>
        <label>Username <input name="username" required pattern="[a-zA-Z0-9._\\-]{3,32}" autocomplete="username"></label>
        <label>Password (min 8 chars) <input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <div class="err" id="err"></div>
        <button class="btn primary">Create admin & sign in</button>
      </form>`);
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/setup', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      me = await api('/me');
      route('#/');
    } catch (err) { $('#err').textContent = err.message; }
  });
}

// ---------------- Dashboard ----------------
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Phone-friendly list of entries (used on the dashboard). */
function txnList(rows) {
  if (!rows.length) return '<p class="muted">No transactions yet.</p>';
  return `<ul class="list">${rows.map((t) => {
    const inc = t.type === 'INC';
    const total = t.maint_paise + t.corpus_paise;
    // Short fund split, e.g. "1,500 + 500" (maintenance + corpus); omitted when only one fund is used.
    const split = t.maint_paise && t.corpus_paise ? `${money(t.maint_paise)} + ${money(t.corpus_paise)}` : '';
    return `<li>
      <div class="ico ${inc ? 'inc' : 'exp'}">${inc ? esc(t.flat_code) : '₹'}</div>
      <div class="main">
        <div class="title">${inc ? esc(t.owner_name) : esc(t.category)}</div>
        <div class="meta">${esc(dateLabel(t.txn_date))} · ${inc ? `for ${esc(monthLabel(t.month))}` : esc(t.description || monthLabel(t.month))}${t.corpus_paise && !t.maint_paise ? ' · corpus' : ''}</div>
      </div>
      <div class="amt ${inc ? 'inc' : 'exp'}">${inc ? '+' : '−'}${money(total)}${split ? `<small>${split}</small>` : ''}</div>
    </li>`;
  }).join('')}</ul>`;
}

async function viewDashboard(el) {
  const month = thisMonth();
  const [sum, dues, recent] = await Promise.all([
    api('/summary'), api(`/dues?month=${month}`), api('/transactions'),
  ]);
  const cur = sum.months.find((m) => m.month === month) || { income_maint_paise: 0, income_corpus_paise: 0, expense_maint_paise: 0, expense_corpus_paise: 0 };
  const paid = dues.rows.filter((r) => r.status === 'paid').length;
  const pending = dues.rows.reduce((a, r) => a + r.pending_maint_paise + r.pending_corpus_paise, 0);
  const pct = dues.rows.length ? Math.round((paid / dues.rows.length) * 100) : 0;
  const notPaid = dues.rows.filter((r) => r.status !== 'paid');
  const last = recent.slice(-8).reverse();
  const first = String(me.display_name || '').split(/\s+/)[0];
  const mine = me.flat_id ? dues.rows.find((r) => r.flat_id === me.flat_id) : null;
  el.innerHTML = `
    ${me.must_change_password ? '<div class="notice">You are using a temporary password. <a href="#/account">Change it now</a>.</div>' : ''}
    <section class="hero">
      <div class="inner">
        <div class="hello">
          <small>${esc(me.settings.association_name || 'Vanagopal Enclave')}</small>
          <h1>${greeting()}, ${esc(first)}</h1>
          <p>${esc(monthLabel(month))} · ${paid} of ${dues.rows.length} flats paid</p>
          ${mine ? `<div class="mine ${mine.status}">Your flat ${esc(mine.flat_code)}: ${mine.status === 'paid' ? `paid for ${esc(monthLabel(month))} ✓`
            : `${money(mine.pending_maint_paise + mine.pending_corpus_paise)} due for ${esc(monthLabel(month))}`}</div>` : ''}
        </div>
        <div class="actions no-print">
          ${isAdmin() ? '<button class="btn primary" id="add">+ Add entry</button>' : ''}
          <a class="btn" href="#/dues">Dues</a>
        </div>
      </div>
    </section>
    <div class="grid">
      <div class="card stat"><div class="label">Maintenance fund</div><div class="value">${money(sum.balances.maint_paise)}</div><div class="sub">Current balance</div></div>
      <div class="card stat amber"><div class="label">Corpus fund</div><div class="value">${money(sum.balances.corpus_paise)}</div><div class="sub">Reserved for major works</div></div>
      <div class="card stat green"><div class="label">${esc(monthLabel(month))} collection</div>
        <div class="value">${paid}<span class="muted" style="font-size:1rem;font-weight:500"> / ${dues.rows.length} flats</span></div>
        <div class="progress" aria-label="${pct}% collected"><span style="width:${pct}%"></span></div>
        <div class="sub">${pending ? `${money(pending)} pending` : 'All dues collected'}</div></div>
      <div class="card stat red"><div class="label">${esc(monthLabel(month))} spend</div><div class="value exp">${money(cur.expense_maint_paise + cur.expense_corpus_paise)}</div><div class="sub">Income ${money(cur.income_maint_paise + cur.income_corpus_paise)}</div></div>
    </div>
    ${notPaid.length ? `<div class="card">
      <div class="toolbar" style="margin-bottom:.6rem"><h2 style="margin:0">Yet to pay for ${esc(monthLabel(month))}</h2><span class="spacer"></span><a href="#/dues">Details</a></div>
      <div class="chips">${notPaid.map((r) => `<span class="chip ${r.status}"><b>${esc(r.flat_code)}</b> ${esc(r.owner_name)}</span>`).join('')}</div>
    </div>` : ''}
    <div class="card">
      <div class="toolbar" style="margin-bottom:.25rem"><h2 style="margin:0">Recent entries</h2><span class="spacer"></span><a href="#/ledger">Full ledger →</a></div>
      ${txnList(last)}
    </div>`;
  $('#add')?.addEventListener('click', () => txnForm());
}

// ---------------- Ledger ----------------
function txnTable(rows, { compact } = {}) {
  if (!rows.length) return '<p class="muted">No transactions yet.</p>';
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th>Date</th>${compact ? '' : '<th class="hide-sm">Month</th>'}<th>Type</th><th>Flat / Category</th><th class="hide-sm">Description</th>
      <th class="num">Maint. fund</th><th class="num">Corpus fund</th>
      ${compact ? '' : '<th class="num hide-sm">Bal. maint.</th><th class="num hide-sm">Bal. corpus</th>'}
      ${isAdmin() && !compact ? '<th class="no-print"></th>' : ''}
    </tr></thead><tbody>
    ${rows.map((t) => {
      const sign = t.type === 'INC' ? '+' : '−';
      const cls = t.type === 'INC' ? 'inc' : 'exp';
      return `<tr>
        <td>${esc(dateLabel(t.txn_date))}</td>
        ${compact ? '' : `<td class="hide-sm">${esc(monthLabel(t.month))}</td>`}
        <td><span class="pill ${cls}">${t.type === 'INC' ? 'Income' : 'Expense'}</span></td>
        <td>${t.type === 'INC' ? `<b>${esc(t.flat_code)}</b> ${esc(t.owner_name)}` : esc(t.category)}</td>
        <td class="hide-sm">${esc(t.description)}</td>
        <td class="num ${cls}">${t.maint_paise ? sign + money(t.maint_paise) : '<span class="muted">–</span>'}</td>
        <td class="num ${cls}">${t.corpus_paise ? sign + money(t.corpus_paise) : '<span class="muted">–</span>'}</td>
        ${compact ? '' : `<td class="num hide-sm">${money(t.running_maint_paise)}</td><td class="num hide-sm">${money(t.running_corpus_paise)}</td>`}
        ${isAdmin() && !compact ? `<td class="no-print" style="white-space:nowrap">
          <button class="btn small" data-edit="${t.id}">Edit</button>
          <button class="btn small danger" data-del="${t.id}">Delete</button></td>` : ''}
      </tr>`;
    }).join('')}
    </tbody></table></div>`;
}

async function viewLedger(el) {
  const [fl, cats] = await Promise.all([flats(), categories()]);
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  el.innerHTML = `
    <h1>Ledger</h1>
    <div class="toolbar">
      <label>Month <input type="month" placeholder="YYYY-MM" id="f-month" value="${esc(q.get('month') || '')}"></label>
      <label>Type <select id="f-type"><option value="">All</option><option value="INC">Income</option><option value="EXP">Expense</option></select></label>
      <label>Flat <select id="f-flat"><option value="">All</option>${fl.map((f) => `<option value="${f.id}">${esc(f.code)} – ${esc(f.owner_name)}</option>`).join('')}</select></label>
      <label>Category <select id="f-cat"><option value="">All</option>${cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <span class="spacer"></span>
      <a class="btn" href="/api/export.xlsx">⬇ Excel</a>
      <button class="btn" onclick="window.print()">Print</button>
      ${isAdmin() ? '<button class="btn primary" id="add">+ Add entry</button>' : ''}
    </div>
    <div class="card" id="tbl"></div>`;
  $('#f-type').value = q.get('type') || '';
  $('#f-flat').value = q.get('flat_id') || '';
  $('#f-cat').value = q.get('category_id') || '';

  const load = async () => {
    const p = new URLSearchParams();
    if ($('#f-month').value) p.set('month', $('#f-month').value);
    if ($('#f-type').value) p.set('type', $('#f-type').value);
    if ($('#f-flat').value) p.set('flat_id', $('#f-flat').value);
    if ($('#f-cat').value) p.set('category_id', $('#f-cat').value);
    history.replaceState(null, '', `#/ledger${p.toString() ? `?${p}` : ''}`);
    const rows = await api(`/transactions?${p}`);
    const tot = rows.reduce((a, t) => {
      const s = t.type === 'INC' ? 1 : -1;
      a.m += s * t.maint_paise; a.c += s * t.corpus_paise; return a;
    }, { m: 0, c: 0 });
    $('#tbl').innerHTML = txnTable(rows) + (rows.length
      ? `<p class="muted" style="margin:.75rem 0 0">${rows.length} entries · Net for this view: maintenance <b>${money(tot.m)}</b>, corpus <b>${money(tot.c)}</b></p>` : '');
    $('#tbl').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => txnForm(rows.find((r) => r.id === Number(b.dataset.edit)), load)));
    $('#tbl').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const t = rows.find((r) => r.id === Number(b.dataset.del));
      if (!confirm(`Delete this ${t.type === 'INC' ? 'income' : 'expense'} entry of ${money(t.maint_paise + t.corpus_paise)} on ${dateLabel(t.txn_date)}?`)) return;
      try { await api(`/transactions/${t.id}`, { method: 'DELETE', body: {} }); toast('Deleted'); load(); } catch (e) { alert(e.message); }
    }));
  };
  ['#f-month', '#f-type', '#f-flat', '#f-cat'].forEach((s) => $(s).addEventListener('change', load));
  $('#add')?.addEventListener('click', () => txnForm(null, load));
  await load();
}

async function txnForm(t, after) {
  const [fl, cats] = await Promise.all([flats(), categories()]);
  let type = t?.type || 'INC';
  const s = me.settings;
  openModal(`
    <h2>${t ? 'Edit entry' : 'New entry'}</h2>
    <form class="form" id="tf">
      <div class="seg" id="seg"><button type="button" data-t="INC">Income (owner payment)</button><button type="button" data-t="EXP">Expense</button></div>
      <div class="row">
        <label>Date paid <input type="date" name="txn_date" required value="${esc(t?.txn_date || today())}"></label>
        <label>For month <input type="month" placeholder="YYYY-MM" name="month" required value="${esc(t?.month || thisMonth())}"></label>
      </div>
      <label class="inc-only">Flat & owner <select name="flat_id">${fl.filter((f) => f.active || f.id === t?.flat_id).map((f) => `<option value="${f.id}">${esc(f.code)} – ${esc(f.owner_name)}</option>`).join('')}</select></label>
      <label class="exp-only">Expense category <select name="category_id">${cats.filter((c) => c.active || c.id === t?.category_id).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <div class="row">
        <label><span class="inc-only">Maintenance fund received (₹)</span><span class="exp-only">Paid from maintenance fund (₹)</span>
          <input type="number" name="maint_amount" min="0" step="0.01" inputmode="decimal" value="${t ? t.maint_paise / 100 || '' : ''}"></label>
        <label><span class="inc-only">Corpus fund received (₹)</span><span class="exp-only">Paid from corpus fund (₹)</span>
          <input type="number" name="corpus_amount" min="0" step="0.01" inputmode="decimal" value="${t ? t.corpus_paise / 100 || '' : ''}"></label>
      </div>
      <label>Description <input name="description" maxlength="500" placeholder="e.g. vendor, bill no., UPI ref" value="${esc(t?.description || '')}"></label>
      <div class="err" id="terr"></div>
      <div class="actions"><button type="button" class="btn" id="cancel">Cancel</button><button class="btn primary">${t ? 'Save' : 'Add'}</button></div>
    </form>`, (m) => {
    const f = $('#tf', m);
    if (t?.flat_id) f.flat_id.value = t.flat_id;
    if (t?.category_id) f.category_id.value = t.category_id;
    const paint = () => {
      m.querySelectorAll('#seg button').forEach((b) => b.classList.toggle('on', b.dataset.t === type));
      m.querySelectorAll('.inc-only').forEach((e) => { e.hidden = type !== 'INC'; });
      m.querySelectorAll('.exp-only').forEach((e) => { e.hidden = type !== 'EXP'; });
    };
    m.querySelectorAll('#seg button').forEach((b) => b.addEventListener('click', () => {
      type = b.dataset.t;
      if (!t && type === 'INC' && !f.maint_amount.value && !f.corpus_amount.value) prefillDues();
      paint();
    }));
    const prefillDues = () => {
      f.maint_amount.value = Number(s.monthly_maint_due_paise) / 100 || '';
      f.corpus_amount.value = Number(s.monthly_corpus_due_paise) / 100 || '';
    };
    if (!t) prefillDues();
    paint();
    $('#cancel', m).addEventListener('click', closeModal);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(f));
      body.type = type;
      try {
        await api(t ? `/transactions/${t.id}` : '/transactions', { method: t ? 'PUT' : 'POST', body });
        closeModal(); toast(t ? 'Saved' : 'Entry added');
        if (after) after(); else route();
      } catch (err) { $('#terr', m).textContent = err.message; }
    });
  });
}

// ---------------- Dues ----------------
async function viewDues(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const month = q.get('month') || thisMonth();
  const d = await api(`/dues?month=${encodeURIComponent(month)}`);
  const tot = d.rows.reduce((a, r) => {
    a.due += r.due_maint_paise + r.due_corpus_paise;
    a.paid += r.paid_maint_paise + r.paid_corpus_paise;
    a.pend += r.pending_maint_paise + r.pending_corpus_paise; return a;
  }, { due: 0, paid: 0, pend: 0 });
  const paidN = d.rows.filter((r) => r.status === 'paid').length;
  const pctN = d.rows.length ? Math.round((paidN / d.rows.length) * 100) : 0;
  el.innerHTML = `
    <h1>Monthly dues</h1>
    <div class="card stat green" style="max-width:420px">
      <div class="label">${esc(monthLabel(month))}: ${paidN} of ${d.rows.length} flats paid</div>
      <div class="progress"><span style="width:${pctN}%"></span></div>
      <div class="sub">${money(tot.paid)} collected of ${money(tot.due)}${tot.pend ? ` · ${money(tot.pend)} pending` : ''}</div>
    </div>
    <div class="toolbar">
      <label>Month <input type="month" placeholder="YYYY-MM" id="m" value="${esc(month)}"></label>
      <span class="spacer"></span>
      <span class="muted">Expected per flat: maintenance ${money(+me.settings.monthly_maint_due_paise)}, corpus ${money(+me.settings.monthly_corpus_due_paise)}</span>
    </div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Flat</th><th class="hide-sm">Owner</th><th>Status</th><th class="num hide-sm">Maint. paid</th><th class="num hide-sm">Corpus paid</th><th class="num">Pending</th><th class="hide-sm">Last paid on</th>${isAdmin() ? '<th class="no-print"></th>' : ''}</tr></thead>
      <tbody>${d.rows.map((r) => `<tr>
        <td><b>${esc(r.flat_code)}</b><div class="show-sm muted" style="font-size:.8rem">${esc(r.owner_name)}</div></td><td class="hide-sm">${esc(r.owner_name)}</td>
        <td><span class="pill ${r.status}">${r.status}</span></td>
        <td class="num hide-sm">${moneyOrDash(r.paid_maint_paise)}</td><td class="num hide-sm">${moneyOrDash(r.paid_corpus_paise)}</td>
        <td class="num ${r.pending_maint_paise + r.pending_corpus_paise ? 'exp' : ''}">${moneyOrDash(r.pending_maint_paise + r.pending_corpus_paise)}</td>
        <td class="hide-sm">${r.last_paid_on ? esc(dateLabel(r.last_paid_on)) : '<span class="muted">–</span>'}</td>
        ${isAdmin() ? `<td class="no-print">${r.status !== 'paid' ? `<button class="btn small" data-pay="${r.flat_id}" data-m="${r.pending_maint_paise}" data-c="${r.pending_corpus_paise}">Record payment</button>` : ''}</td>` : ''}
      </tr>`).join('')}</tbody>
      <tfoot><tr><td>Total</td><td class="hide-sm"></td><td>${d.rows.filter((r) => r.status === 'paid').length}/${d.rows.length} paid</td>
        <td class="num hide-sm" colspan="2">${money(tot.paid)} of ${money(tot.due)}</td><td class="num exp">${moneyOrDash(tot.pend)}</td><td class="hide-sm"></td>${isAdmin() ? '<td class="no-print"></td>' : ''}</tr></tfoot>
    </table></div></div>
    <p class="muted">Payments count toward the month chosen in "For month" on the entry, not the date paid. Advance or late payments are therefore attributed correctly.</p>`;
  $('#m').addEventListener('change', (e) => { location.hash = `#/dues?month=${e.target.value}`; });
  el.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', async () => {
    await txnForm(null, () => route());
    const f = $('#tf');
    f.flat_id.value = b.dataset.pay;
    f.month.value = month;
    f.maint_amount.value = Number(b.dataset.m) / 100 || '';
    f.corpus_amount.value = Number(b.dataset.c) / 100 || '';
  }));
}

// ---------------- Summary ----------------
async function viewSummary(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const from = q.get('from') || '';
  const to = q.get('to') || '';
  const p = new URLSearchParams(); if (from) p.set('from', from); if (to) p.set('to', to);
  const s = await api(`/summary?${p}`);
  el.innerHTML = `
    <h1>Summary</h1>
    <div class="toolbar">
      <label>From <input type="month" placeholder="YYYY-MM" id="from" value="${esc(from)}"></label>
      <label>To <input type="month" placeholder="YYYY-MM" id="to" value="${esc(to)}"></label>
      <span class="spacer"></span>
      <a class="btn" href="/api/export.xlsx">⬇ Excel</a>
      <button class="btn" onclick="window.print()">Print</button>
    </div>
    <div class="grid">
      <div class="card stat"><div class="label">Income (period)</div><div class="value inc">${money(s.totals.income_maint_paise + s.totals.income_corpus_paise)}</div>
        <div class="sub">Maint. ${money(s.totals.income_maint_paise)} · Corpus ${money(s.totals.income_corpus_paise)}</div></div>
      <div class="card stat"><div class="label">Expenses (period)</div><div class="value exp">${money(s.totals.expense_maint_paise + s.totals.expense_corpus_paise)}</div>
        <div class="sub">Maint. ${money(s.totals.expense_maint_paise)} · Corpus ${money(s.totals.expense_corpus_paise)}</div></div>
      <div class="card stat"><div class="label">Current balances</div><div class="value">${money(s.balances.maint_paise + s.balances.corpus_paise)}</div>
        <div class="sub">Maint. ${money(s.balances.maint_paise)} · Corpus ${money(s.balances.corpus_paise)}</div></div>
    </div>
    ${s.months.length ? '' : '<div class="card muted">No data for this period.</div>'}
    ${s.months.map((m) => `
      <div class="card">
        <h2>${esc(monthLabel(m.month))}</h2>
        <div class="grid" style="margin:0">
          <div class="table-wrap"><table>
            <thead><tr><th>Income · flat</th><th class="num">Maint.</th><th class="num">Corpus</th></tr></thead>
            <tbody>${m.income.map((r) => `<tr><td><b>${esc(r.flat_code)}</b> ${esc(r.owner_name)}</td><td class="num">${moneyOrDash(r.maint_paise)}</td><td class="num">${moneyOrDash(r.corpus_paise)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}</tbody>
            <tfoot><tr><td>Total</td><td class="num inc">${money(m.income_maint_paise)}</td><td class="num inc">${money(m.income_corpus_paise)}</td></tr></tfoot>
          </table></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Expense · category</th><th class="num">Maint.</th><th class="num">Corpus</th></tr></thead>
            <tbody>${m.expense.map((r) => `<tr><td>${esc(r.category)}</td><td class="num">${moneyOrDash(r.maint_paise)}</td><td class="num">${moneyOrDash(r.corpus_paise)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}</tbody>
            <tfoot><tr><td>Total</td><td class="num exp">${money(m.expense_maint_paise)}</td><td class="num exp">${money(m.expense_corpus_paise)}</td></tr></tfoot>
          </table></div>
        </div>
      </div>`).join('')}`;
  const go = () => {
    const n = new URLSearchParams();
    if ($('#from').value) n.set('from', $('#from').value);
    if ($('#to').value) n.set('to', $('#to').value);
    location.hash = `#/summary${n.toString() ? `?${n}` : ''}`;
  };
  $('#from').addEventListener('change', go);
  $('#to').addEventListener('change', go);
}

// ---------------- Admin: flats, categories, settings, import ----------------
async function viewManage(el) {
  if (!isAdmin()) { el.innerHTML = '<div class="card">Admins only.</div>'; return; }
  const [fl, cats, audit, backups] = await Promise.all([flats(true), categories(true), api('/audit'), api('/backups').catch(() => null)]);
  const s = me.settings;
  el.innerHTML = `
    <h1>Flats & settings</h1>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
      <div class="card">
        <h2>Flats</h2>
        <table><thead><tr><th>Flat</th><th>Owner</th><th></th></tr></thead><tbody>
        ${fl.map((f) => `<tr class="${f.active ? '' : 'muted'}"><td><b>${esc(f.code)}</b></td><td>${esc(f.owner_name)}${f.active ? '' : ' (inactive)'}</td>
          <td><button class="btn small" data-flat="${f.id}">Edit</button></td></tr>`).join('')}
        </tbody></table>
        <form class="toolbar" id="addflat" style="margin:.75rem 0 0">
          <label>Code <input name="code" placeholder="F1" size="4" required></label>
          <label style="flex:1">Owner name <input name="owner_name" required></label>
          <button class="btn">Add flat</button>
        </form>
      </div>
      <div class="card">
        <h2>Expense categories</h2>
        <table><tbody>
        ${cats.map((c) => `<tr class="${c.active ? '' : 'muted'}"><td>${esc(c.name)}${c.active ? '' : ' (hidden)'}</td>
          <td class="num"><button class="btn small" data-cat="${c.id}">${c.active ? 'Hide' : 'Show'}</button></td></tr>`).join('')}
        </tbody></table>
        <form class="toolbar" id="addcat" style="margin:.75rem 0 0">
          <label style="flex:1">New category <input name="name" required></label>
          <button class="btn">Add</button>
        </form>
      </div>
      <div class="card">
        <h2>Settings</h2>
        <form class="form" id="settings">
          <label>Association name <input name="association_name" value="${esc(s.association_name)}"></label>
          <div class="row">
            <label>Monthly maintenance due per flat (₹) <input type="number" min="0" step="0.01" name="monthly_maint_due" value="${+s.monthly_maint_due_paise / 100}"></label>
            <label>Monthly corpus due per flat (₹) <input type="number" min="0" step="0.01" name="monthly_corpus_due" value="${+s.monthly_corpus_due_paise / 100}"></label>
          </div>
          <div class="actions"><button class="btn primary">Save settings</button></div>
        </form>
      </div>
      <div class="card">
        <h2>Import from Excel</h2>
        <p class="muted">Upload a workbook in the same format as <i>Vanagopal_Enclave_Accounts.xlsx</i>.
          Import only <b>adds</b> entries: anything already in the ledger is skipped, and nothing is ever deleted or overwritten.</p>
        <form class="form" id="imp">
          <input type="file" name="file" accept=".xlsx" required>
          <div class="err" id="imperr"></div>
          <div class="actions"><button class="btn primary">Import</button></div>
        </form>
      </div>
    </div>
    <div class="card">
      <div class="toolbar" style="margin-bottom:.5rem"><h2 style="margin:0">Backups</h2><span class="spacer"></span>
        <button class="btn primary" id="backup-now">Back up now</button></div>
      <p class="muted" style="margin-top:0">An automatic backup is saved every 3 days to private storage outside the database. Backups are never deleted.
        Take one before any big change. <b>Excel</b> is for reading; <b>Full</b> (JSON, includes logins) is for a complete restore. Keep both private.</p>
      ${backups === null ? '<p class="err">Could not load backups.</p>' : backups.length ? `<div class="table-wrap"><table>
        <thead><tr><th>When</th><th>Type</th><th class="num">Entries</th><th class="num hide-sm">Maint.</th><th class="num hide-sm">Corpus</th><th>Download</th></tr></thead>
        <tbody>${backups.map((b) => `<tr>
          <td>${esc(new Date(b.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }))}</td>
          <td>${b.reason === 'scheduled' ? 'Automatic' : `Manual${b.created_by ? ` · ${esc(b.created_by)}` : ''}`}</td>
          <td class="num">${b.txn_count}</td><td class="num hide-sm">${money(b.maint_paise)}</td><td class="num hide-sm">${money(b.corpus_paise)}</td>
          <td style="white-space:nowrap"><a class="btn small" href="/api/backups/${b.id}/download">Excel</a>
            <a class="btn small" href="/api/backups/${b.id}/download?format=json">Full</a></td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="muted">No backups yet. Press "Back up now" to take the first one.</p>'}
    </div>
    <div class="card">
      <h2>Activity log</h2>
      <div class="table-wrap"><table><thead><tr><th>When (UTC)</th><th>User</th><th>Action</th><th>Item</th></tr></thead><tbody>
      ${audit.map((a) => `<tr><td>${esc(a.at)}</td><td>${esc(a.username || 'system')}</td><td>${esc(a.action)}</td><td>${esc(a.entity)}${a.entity_id ? ` #${a.entity_id}` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No activity yet</td></tr>'}
      </tbody></table></div>
    </div>`;

  el.querySelectorAll('[data-flat]').forEach((b) => b.addEventListener('click', () => {
    const f = fl.find((x) => x.id === Number(b.dataset.flat));
    openModal(`<h2>Flat ${esc(f.code)}</h2><form class="form" id="ef">
      <label>Owner name <input name="owner_name" value="${esc(f.owner_name)}" required></label>
      <label><span><input type="checkbox" name="active" ${f.active ? 'checked' : ''}> Active (counts for dues)</span></label>
      <div class="err" id="e"></div>
      <div class="actions"><button type="button" class="btn" id="c">Cancel</button><button class="btn primary">Save</button></div></form>`, (m) => {
      $('#c', m).addEventListener('click', closeModal);
      $('#ef', m).addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/flats/${f.id}`, { method: 'PUT', body: { owner_name: e.target.owner_name.value, active: e.target.active.checked } });
          closeModal(); toast('Saved'); route();
        } catch (err) { $('#e', m).textContent = err.message; }
      });
    });
  }));
  el.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', async () => {
    const c = cats.find((x) => x.id === Number(b.dataset.cat));
    await api(`/categories/${c.id}`, { method: 'PUT', body: { name: c.name, active: !c.active } });
    route();
  }));
  $('#addflat').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/flats', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Flat added'); route(); }
    catch (err) { alert(err.message); }
  });
  $('#addcat').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/categories', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Category added'); route(); }
    catch (err) { alert(err.message); }
  });
  $('#settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      me.settings = await api('/settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
      toast('Settings saved'); route();
    } catch (err) { alert(err.message); }
  });
  $('#backup-now').addEventListener('click', async (e) => {
    e.target.disabled = true; e.target.textContent = 'Backing up…';
    try { await api('/backups', { method: 'POST', body: {} }); toast('Backup saved'); route(); }
    catch (err) { alert(`Backup failed: ${err.message}`); e.target.disabled = false; e.target.textContent = 'Back up now'; }
  });
  $('#imp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = e.target.file.files[0];
    try {
      const r = await api('/import', {
        method: 'POST', raw: true, body: await file.arrayBuffer(),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      cache = { flats: null, categories: null };
      alert(`Added ${r.transactions} new entries.` +
        (r.duplicates ? `\nSkipped ${r.duplicates} already in the ledger.` : '') +
        (r.flats ? `\nAdded ${r.flats} new flats.` : '') + (r.categories ? `\nAdded ${r.categories} new categories.` : ''));
      route();
    } catch (err) {
      $('#imperr').textContent = err.message + (err.details ? `: ${err.details.join('; ')}` : '');
    }
  });
}

// ---------------- Admin: users ----------------
async function viewUsers(el) {
  if (!isAdmin()) { el.innerHTML = '<div class="card">Admins only.</div>'; return; }
  const [users, fl, invites] = await Promise.all([api('/users'), flats(true), api('/invites')]);
  const loginsByFlat = {}; users.filter((u) => u.active && u.flat_id).forEach((u) => { loginsByFlat[u.flat_id] = (loginsByFlat[u.flat_id] || 0) + 1; });
  const pendingByFlat = {}; invites.filter((i) => i.status === 'pending').forEach((i) => { pendingByFlat[i.flat_id] = (pendingByFlat[i.flat_id] || 0) + 1; });
  const inviteLabel = { pending: 'Waiting', used: 'Used', expired: 'Expired', cancelled: 'Cancelled' };
  const flatOpts = (sel) => `<option value="">—</option>${fl.map((f) => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>${esc(f.code)} – ${esc(f.owner_name)}</option>`).join('')}`;
  el.innerHTML = `
    <h1>Users</h1>
    <p class="muted"><b>Admin</b> can add, edit and delete entries and manage users. <b>Owner</b> can view the ledger, dues and summaries, and download Excel, but cannot change anything.</p>
    <div class="card">
      <h2>Invite owners</h2>
      <p class="muted" style="margin-top:0">Create a personal link for a flat and send it to that owner on WhatsApp. They open it and set their own
        username and password. The login is <b>view-only</b>, the link works <b>once</b> and expires in <b>7 days</b>.
        Send each link privately; anyone who opens it first gets that flat's login.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Flat</th><th class="hide-sm">Owner</th><th>Logins</th><th class="hide-sm">Pending links</th><th></th></tr></thead>
        <tbody>${fl.filter((f) => f.active).map((f) => `<tr>
          <td><b>${esc(f.code)}</b><div class="show-sm muted" style="font-size:.8rem">${esc(f.owner_name)}</div></td>
          <td class="hide-sm">${esc(f.owner_name)}</td>
          <td>${loginsByFlat[f.id] ? `<span class="pill paid">${loginsByFlat[f.id]}</span>` : '<span class="pill">none</span>'}</td>
          <td class="hide-sm">${pendingByFlat[f.id] || '–'}</td>
          <td class="num"><button class="btn small" data-invite="${f.id}">Invite link</button></td></tr>`).join('')}</tbody>
      </table></div>
      ${invites.length ? `<h2 style="margin-top:1rem">Invite links</h2><div class="table-wrap"><table>
        <thead><tr><th>Flat</th><th>Status</th><th class="hide-sm">Created</th><th>Used by</th><th></th></tr></thead>
        <tbody>${invites.map((i) => `<tr>
          <td><b>${esc(i.flat_code)}</b></td>
          <td><span class="pill ${i.status === 'used' ? 'paid' : i.status === 'pending' ? 'partial' : ''}">${inviteLabel[i.status]}</span></td>
          <td class="hide-sm">${esc(new Date(i.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }))}${i.created_by ? ` · ${esc(i.created_by)}` : ''}</td>
          <td>${i.used_by_username ? `${esc(i.used_by_name)} <span class="muted">(${esc(i.used_by_username)})</span>` : '<span class="muted">–</span>'}</td>
          <td class="num">${i.status === 'pending' ? `<button class="btn small danger" data-cancel-invite="${i.id}">Cancel</button>` : ''}</td></tr>`).join('')}</tbody>
      </table></div>` : ''}
    </div>
    <div class="toolbar"><h2 style="margin:0">All logins</h2><span class="spacer"></span><button class="btn" id="add">+ Add user manually</button></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Flat</th><th>Status</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr class="${u.active ? '' : 'muted'}">
        <td>${esc(u.username)}</td><td>${esc(u.display_name)}</td>
        <td><span class="pill ${u.role === 'admin' ? 'admin' : u.shared ? 'partial' : ''}">${esc(roleLabel(u))}</span></td>
        <td>${esc(u.flat_code || '–')}</td>
        <td>${u.active ? (u.must_change_password ? 'Temp. password' : 'Active') : 'Disabled'}</td>
        <td><button class="btn small" data-u="${u.id}">Edit</button></td></tr>`).join('')}</tbody>
    </table></div></div>`;

  const form = (u) => openModal(`
    <h2>${u ? `Edit ${esc(u.username)}` : 'New user'}</h2>
    <form class="form" id="uf">
      ${u ? '' : '<label>Username <input name="username" required pattern="[a-zA-Z0-9._\\-]{3,32}" placeholder="e.g. s3-niranjan"></label>'}
      <label>Display name <input name="display_name" value="${esc(u?.display_name || '')}" required></label>
      <div class="row">
        <label>Role <select name="role"><option value="owner">Owner (view only)</option>
          <option value="shared">Owners Shared (one view-only login for the group)</option><option value="admin">Admin</option></select></label>
        <label>Flat <select name="flat_id">${flatOpts(u?.flat_id)}</select></label>
      </div>
      <label><span id="pwlabel">${u ? 'Reset password (leave blank to keep)' : 'Temporary password'}</span> <input name="password" type="text" minlength="8" ${u ? '' : 'required'} autocomplete="new-password"></label>
      ${u ? `<label><span><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account enabled</span></label>` : ''}
      <p class="muted" style="margin:0" id="pwnote">The user will be asked to change a temporary password after signing in.</p>
      <div class="err" id="ue"></div>
      <div class="actions"><button type="button" class="btn" id="c">Cancel</button><button class="btn primary">${u ? 'Save' : 'Create'}</button></div>
    </form>`, (m) => {
    const f = $('#uf', m);
    f.role.value = u?.shared ? 'shared' : (u?.role || 'owner');
    const paintRole = () => {
      const sh = f.role.value === 'shared';
      f.flat_id.disabled = sh;
      if (sh) f.flat_id.value = '';
      if (sh && !u && !f.display_name.value) f.display_name.value = 'Owners (shared)';
      $('#pwlabel', m).textContent = u ? 'Reset password (leave blank to keep)' : sh ? 'Password (to share in the group)' : 'Temporary password';
      $('#pwnote', m).textContent = sh
        ? 'Share the username and password in the owners\' WhatsApp group. It is view-only, members cannot change its password, and resetting it here signs out everyone using it.'
        : 'The user will be asked to change a temporary password after signing in.';
    };
    if (u?.shared) f.role.disabled = true; // a shared login stays shared and can never become admin
    f.role.addEventListener('change', paintRole);
    paintRole();
    f.flat_id.addEventListener('change', () => {
      if (!f.display_name.value) {
        const fo = fl.find((x) => x.id === Number(f.flat_id.value));
        if (fo) f.display_name.value = fo.owner_name;
      }
    });
    $('#c', m).addEventListener('click', closeModal);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(f));
      if (u) body.active = f.active.checked;
      if (u && !body.password) delete body.password;
      try {
        await api(u ? `/users/${u.id}` : '/users', { method: u ? 'PUT' : 'POST', body });
        closeModal(); toast('Saved'); route();
      } catch (err) { $('#ue', m).textContent = err.message; }
    });
  });
  $('#add').addEventListener('click', () => form(null));
  el.querySelectorAll('[data-invite]').forEach((b) => b.addEventListener('click', async () => {
    const f = fl.find((x) => x.id === Number(b.dataset.invite));
    if (loginsByFlat[f.id] && !confirm(`Flat ${f.code} already has ${loginsByFlat[f.id]} login(s). Create another invite link (e.g. for a family member)?`)) return;
    let inv;
    try { inv = await api('/invites', { method: 'POST', body: { flat_id: f.id } }); } catch (err) { alert(err.message); return; }
    const link = `${location.origin}/#/join/${inv.token}`;
    const assoc = me.settings.association_name || 'Vanagopal Enclave';
    const msg = `Hi ${f.owner_name}, here is your personal link to view the ${assoc} maintenance accounts for flat ${f.code}.\n\n` +
      `Open it to create your own login (view only):\n${link}\n\nThe link works once and expires in 7 days. Please don't forward it.`;
    openModal(`
      <h2>Invite link for ${esc(f.code)}</h2>
      <p class="muted" style="margin-top:0">Send this to <b>${esc(f.owner_name)}</b> only. It is shown just once; if you lose it, cancel it and create a new one.</p>
      <textarea id="invmsg" rows="7" style="width:100%" readonly>${esc(msg)}</textarea>
      <div class="actions" style="display:flex;gap:.5rem;justify-content:flex-end;margin-top:.75rem;flex-wrap:wrap">
        <button class="btn" id="copy">Copy message</button>
        <a class="btn primary" id="wa" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">Share on WhatsApp</a>
        <button class="btn" id="done">Done</button>
      </div>`, (m) => {
      $('#copy', m).addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(msg); } catch { $('#invmsg', m).select(); document.execCommand('copy'); }
        toast('Copied');
      });
      $('#done', m).addEventListener('click', () => { closeModal(); route(); });
    });
  }));
  el.querySelectorAll('[data-cancel-invite]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Cancel this invite link? It will stop working. Existing logins are not affected.')) return;
    try { await api(`/invites/${b.dataset.cancelInvite}/cancel`, { method: 'POST', body: {} }); toast('Link cancelled'); route(); }
    catch (err) { alert(err.message); }
  }));
  el.querySelectorAll('[data-u]').forEach((b) => b.addEventListener('click', () => form(users.find((x) => x.id === Number(b.dataset.u)))));
}

// ---------------- Account ----------------
async function viewAccount(el) {
  if (me.shared) {
    el.innerHTML = `<h1>My account</h1><div class="card" style="max-width:460px">
      <p>This is the shared owners' login. Its password can only be changed by an admin.</p></div>`;
    return;
  }
  el.innerHTML = `
    <h1>My account</h1>
    ${me.must_change_password ? '<div class="notice">Please set your own password before continuing.</div>' : ''}
    <div class="card" style="max-width:420px">
      <p><b>${esc(me.display_name)}</b> · ${esc(me.username)} · ${esc(roleLabel(me))}</p>
      <form class="form" id="pf">
        <label>Current password <input type="password" name="current_password" required autocomplete="current-password"></label>
        <label>New password (min 8 chars) <input type="password" name="new_password" minlength="8" required autocomplete="new-password"></label>
        <label>Confirm new password <input type="password" name="confirm" minlength="8" required autocomplete="new-password"></label>
        <div class="err" id="pe"></div>
        <div class="actions"><button class="btn primary">Change password</button></div>
      </form>
    </div>`;
  $('#pf').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    if (b.new_password !== b.confirm) { $('#pe').textContent = 'Passwords do not match'; return; }
    try {
      await api('/me/password', { method: 'POST', body: b });
      me.must_change_password = 0; toast('Password changed'); route('#/');
    } catch (err) { $('#pe').textContent = err.message; }
  });
}

route();
