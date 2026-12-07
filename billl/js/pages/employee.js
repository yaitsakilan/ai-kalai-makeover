// billl/js/pages/employee.js
// Role & PIN system — 4-digit PINs: Owner 1610 · Employee 1234 (shared, then pick your name)

import { state } from '../state.js';
import { 
  fetchCustomers, 
  fetchEvents, 
  fetchExpenses, 
  fetchClassEnrollments, 
  fetchJewels,
  fetchEmployees,
  fetchAttendance,
  fetchPayslips,
  saveAttendance
} from '../db.js';
import { showToast, showModal, closeModal } from '../ui.js';
import { handleLocationCheckIn } from '../location.js';

// Forms an employee can open from their page; the owner picks which ones in the employee's profile
export const EMPLOYEE_FORMS = [
  { key: 'shop', title: 'Shop Customer', sub: 'Service, amount, payment &amp; rating', icon: 'ti-scissors', cls: 'ea-shop', onclick: 'window.openShopCustomerForm()', btnId: 'emp-add-customer-btn' },
  { key: 'class', title: 'Class Enrollment', sub: 'Student name, fee &amp; date', icon: 'ti-school', cls: 'ea-class', onclick: 'window.openClassesForm()', btnId: 'emp-add-class-btn' },
  { key: 'jewel', title: 'Add Jewel Purchase', sub: 'Jewel type, price, photo &amp; details', icon: 'ti-diamond', cls: 'ea-jewel', onclick: 'window.openAddJewelModal()', btnId: 'emp-add-jewel-btn' },
  { key: 'expense', title: 'Add General Expense', sub: 'Rent, salary, products, utilities &amp; method', icon: 'ti-receipt', cls: 'ea-expense-single', onclick: 'window.showAddExpenseModal()', btnId: 'emp-add-expense-btn' },
  { key: 'bulk_expense', title: 'Bulk Expense Form', sub: 'Add multiple expense rows at once', icon: 'ti-receipt-2', cls: 'ea-expense-bulk', onclick: 'window.openBulkExpenseForm()', btnId: 'emp-add-bulk-expense-btn' },
  { key: 'event', title: 'Book Event', sub: 'Bridal makeup, function dates &amp; advance', icon: 'ti-calendar-heart', cls: 'ea-event', onclick: 'window.openEventCustomerForm()', btnId: 'emp-add-event-btn' }
];

// Keys of the forms turned on for this employee; every form until the owner has chosen
export function getEmployeeFormKeys(emp) {
  return Array.isArray(emp?.allowed_forms) ? emp.allowed_forms : EMPLOYEE_FORMS.map(f => f.key);
}

// ─────────────────────────────────────────────
//  SIGN-IN SCREEN (shown on every load)
//  Step 1: Owner or Employee · Step 2: 4-digit PIN keypad
//  Employee PIN is shared by the team, so step 3 asks which employee is signing in
//  (their entries are tagged with that name). An employee's own 4-digit password also works.
//  Fingerprint: after a PIN sign-in the app offers to save the person's fingerprint on this phone;
//  from then on either the fingerprint or the PIN opens the app.
// ─────────────────────────────────────────────

const OWNER_PIN = '1610';
const EMPLOYEE_PIN = '1234';

const LOGIN_ROLES = {
  owner:    { icon: 'ti-crown',       title: 'Owner',    sub: 'Full access — all features',            pinLabel: 'Enter owner PIN' },
  employee: { icon: 'ti-user-circle', title: 'Employee', sub: 'Add customers &amp; classes, see your day', pinLabel: 'Enter employee PIN' }
};

let _login = freshLogin(null, false);
function freshLogin(role, canClose) {
  return { role, step: role ? 'pin' : 'role', pin: '', busy: false, err: '', tries: 0, employees: [], canClose };
}

// ── Fingerprint unlock ──
// Uses the phone's own fingerprint / face lock through WebAuthn (needs https or localhost).
// The fingerprint never leaves the phone: we keep only a credential id per person in this browser.
// NOTE: checked in the browser only (no server check yet), so it is a convenience lock like the PIN.
const BIO_KEY = 'km-bio';
const BIO_SKIP_DAYS = 7;
let _bioReady = false;
(async () => {
  try {
    _bioReady = !!(window.isSecureContext && window.PublicKeyCredential &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch (e) { _bioReady = false; }
  if (_bioReady && document.getElementById('kl-card') && (_login.step === 'role' || _login.step === 'pin')) paintLogin();
})();

function bioList() { try { return JSON.parse(localStorage.getItem(BIO_KEY)) || []; } catch (e) { return []; } }
function bioSave(list) { localStorage.setItem(BIO_KEY, JSON.stringify(list)); }
function bioKey(role, emp) { return role === 'owner' ? 'owner' : 'emp:' + (emp ? emp.id : ''); }
function bioFind(key) { return bioList().find(b => b.key === key); }
function bioRemove(key) { bioSave(bioList().filter(b => b.key !== key)); }
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const rndBytes = n => crypto.getRandomValues(new Uint8Array(n));

function bioShouldOffer(role, emp) {
  if (!_bioReady || (role === 'employee' && !emp)) return false;
  const key = bioKey(role, emp);
  if (bioFind(key)) return false;
  const skipped = +localStorage.getItem('km-bio-skip:' + key) || 0;
  return Date.now() - skipped > BIO_SKIP_DAYS * 864e5;
}

async function bioEnroll(role, emp) {
  const name = role === 'owner' ? 'Kalai' : (emp && emp.name) || 'Employee';
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: rndBytes(32),
    rp: { name: 'Kalai Makeover' },
    user: { id: rndBytes(16), name: bioKey(role, emp), displayName: role === 'owner' ? 'Kalai (Owner)' : name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    attestation: 'none',
    timeout: 60000
  } });
  const key = bioKey(role, emp);
  bioSave(bioList().filter(b => b.key !== key).concat({ key, role, empId: emp ? emp.id : null, name, credId: b64u(cred.rawId), added: Date.now() }));
}

async function bioVerify(entry) {
  await navigator.credentials.get({ publicKey: {
    challenge: rndBytes(32),
    allowCredentials: [{ type: 'public-key', id: unb64u(entry.credId), transports: ['internal'] }],
    userVerification: 'required',
    timeout: 60000
  } });
}

// ── Fingerprint setup from inside the app (sidebar "Fingerprint" / employee header button) ──
// States: unavailable · off (steps + Turn on) · on (Remove) · done (just turned on)
let _bioSetup = null;
function bioSetupWho() {
  if (state.userRole === 'owner') return { role: 'owner', emp: null, name: 'Kalai' };
  if (state.userRole === 'employee') {
    const emp = (window._cachedEmployees || []).find(e => e.id === window._selectedPortalEmployeeId) || null;
    return { role: 'employee', emp, name: emp ? emp.name : null };
  }
  return null;
}

export function openFingerprintSetup() {
  const who = bioSetupWho();
  if (!who) return;
  _bioSetup = { who, busy: false, err: '', done: false };
  document.getElementById('kl-bio-modal')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<div id="kl-bio-modal" class="kl-modal" role="dialog" aria-modal="true" aria-labelledby="kl-bio-h">
    <div class="kl-modal-card"><button class="kl-close" data-kl-bm-close aria-label="Close"><i class="ti ti-x"></i></button><div id="kl-bm-body"></div></div></div>`);
  paintBioSetup();
}
window.openFingerprintSetup = openFingerprintSetup;

function paintBioSetup() {
  const body = document.getElementById('kl-bm-body');
  if (!body || !_bioSetup) return;
  const { who, busy, err, done } = _bioSetup;
  const key = bioKey(who.role, who.emp);
  const entry = bioFind(key);
  const icon = (cls = '') => `<span class="kl-bio-icon ${cls}" aria-hidden="true"><i class="ti ${cls ? 'ti-check' : 'ti-fingerprint'}"></i></span>`;
  const errHtml = err ? `<div class="kl-err" role="alert">${escLogin(err)}</div>` : '';
  let html;
  if (!_bioReady) {
    html = `${icon()}<h2 class="kl-h" id="kl-bio-h">Fingerprint isn’t available here</h2>
      <p class="kl-lead">Open the app on a phone that has fingerprint or face lock turned on in its settings. The app must open with <b>https://</b>.</p>
      <button class="kl-btn kl-btn-primary" data-kl-bm-close>OK</button>`;
  } else if (who.role === 'employee' && !who.emp) {
    html = `${icon()}<h2 class="kl-h" id="kl-bio-h">Select your name first</h2>
      <p class="kl-lead">Sign out, sign in with the employee PIN and pick your name. Then set up fingerprint here.</p>
      <button class="kl-btn kl-btn-primary" data-kl-bm-close>OK</button>`;
  } else if (done) {
    html = `${icon('is-ok')}<h2 class="kl-h" id="kl-bio-h">Fingerprint is on</h2>
      <p class="kl-lead">Next time, tap <b>${escLogin(who.name)}</b> on the sign-in screen and touch the sensor. Your PIN still works too.</p>
      <button class="kl-btn kl-btn-primary" data-kl-bm-close>Done</button>`;
  } else if (entry) {
    html = `${icon('is-ok')}<h2 class="kl-h" id="kl-bio-h">Fingerprint is on</h2>
      <p class="kl-lead">${escLogin(who.name)} can unlock with fingerprint on this phone. Set up on ${new Date(entry.added).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}.</p>
      <button class="kl-btn kl-btn-primary" data-kl-bm-close>Done</button>
      <button class="kl-btn kl-btn-ghost kl-btn-danger" data-kl-bm-remove>Remove from this phone</button>`;
  } else {
    html = `${icon()}<h2 class="kl-h" id="kl-bio-h">Set up fingerprint</h2>
      <p class="kl-lead">Unlock the app with your fingerprint instead of the PIN, on this phone.</p>
      <ol class="kl-steps">
        <li><span>1</span><p>Tap <b>Turn on fingerprint</b></p></li>
        <li><span>2</span><p>Touch the sensor when your phone asks</p></li>
        <li><span>3</span><p>Next time, tap <b>${escLogin(who.name)}</b> on the sign-in screen</p></li>
      </ol>
      ${who.role === 'owner' ? `<p class="kl-note">Only if your fingerprint is the only one saved on this phone.</p>` : ''}
      ${errHtml}
      <button class="kl-btn kl-btn-primary" data-kl-bm-on ${busy ? 'disabled' : ''}><i class="ti ti-fingerprint"></i> ${busy ? 'Waiting for your finger…' : 'Turn on fingerprint'}</button>
      <button class="kl-btn kl-btn-ghost" data-kl-bm-close>Not now</button>`;
  }
  body.innerHTML = html;
}

function closeBioSetup() {
  const m = document.getElementById('kl-bio-modal');
  if (!m) return;
  m.classList.add('is-leaving');
  setTimeout(() => m.remove(), 250);
  _bioSetup = null;
}

document.addEventListener('click', async (e) => {
  if (!e.target.closest || !e.target.closest('#kl-bio-modal') || !_bioSetup) return;
  if (e.target.id === 'kl-bio-modal' || e.target.closest('[data-kl-bm-close]')) { if (!_bioSetup.busy) closeBioSetup(); return; }
  if (e.target.closest('[data-kl-bm-remove]')) {
    const { who } = _bioSetup;
    if (!window.confirm(`Remove fingerprint unlock for ${who.name} on this phone? The PIN still works.`)) return;
    bioRemove(bioKey(who.role, who.emp));
    closeBioSetup();
    showToast('Fingerprint removed from this phone', 'success');
    return;
  }
  if (e.target.closest('[data-kl-bm-on]') && !_bioSetup.busy) {
    _bioSetup.busy = true; _bioSetup.err = ''; paintBioSetup();
    try {
      await bioEnroll(_bioSetup.who.role, _bioSetup.who.emp);
      _bioSetup.done = true;
    } catch (err) {
      console.error(err);
      _bioSetup.err = bioErrorText(err, 'Couldn’t turn on fingerprint. Try again.');
    }
    if (_bioSetup) { _bioSetup.busy = false; paintBioSetup(); }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.getElementById('kl-bio-modal') && _bioSetup && !_bioSetup.busy) closeBioSetup();
});

function escLogin(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* lotus kolam: two rings of pointed petals, a scalloped band and a dotted outer ring */
function loginMandala() {
  let s = '', dots = '', scallop = '';
  const big = 'M200 152 C 226 120 230 78 200 30 C 170 78 174 120 200 152 Z';
  const mid = 'M200 152 C 214 132 216 104 200 78 C 184 104 186 132 200 152 Z';
  const small = 'M200 160 C 210 146 211 128 200 112 C 189 128 190 146 200 160 Z';
  const pt = (r, deg) => { const a = deg * Math.PI / 180; return (200 + r * Math.sin(a)).toFixed(1) + ' ' + (200 - r * Math.cos(a)).toFixed(1); };
  for (let i = 0; i < 12; i++) s += `<path d="${big}" transform="rotate(${i * 30} 200 200)"/><path d="${mid}" transform="rotate(${i * 30} 200 200)"/>`;
  for (let i = 0; i < 12; i++) s += `<path d="${small}" transform="rotate(${i * 30 + 15} 200 200)"/>`;
  for (let i = 0; i < 36; i++) scallop += (i ? ' Q ' : 'M ' + pt(172, 0) + ' Q ') + pt(184, i * 10 + 5) + ' ' + pt(172, (i + 1) * 10);
  for (let i = 0; i < 36; i++) { const [x, y] = pt(194, i * 10 + 5).split(' '); dots += `<circle cx="${x}" cy="${y}" r="2.2"/>`; }
  for (let i = 0; i < 12; i++) { const [x, y] = pt(150, i * 30 + 15).split(' '); dots += `<circle cx="${x}" cy="${y}" r="3"/>`; }
  return `<svg class="kl-mandala" viewBox="0 0 400 400" aria-hidden="true" focusable="false">
    <g fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round">${s}
      <circle cx="200" cy="200" r="30"/><circle cx="200" cy="200" r="44"/><circle cx="200" cy="200" r="166"/><path d="${scallop}"/></g>
    <g fill="currentColor">${dots}<circle class="kl-mandala-core" cx="200" cy="200" r="9"/></g></svg>`;
}

// opts.role preselects a role (skips step 1); opts.canClose shows a close button (switching from inside the app)
export function renderRoleSelector(opts = {}) {
  _login = freshLogin(opts.role || null, !!opts.canClose);
  return `
  <div id="role-selector-overlay" class="km-login" role="dialog" aria-modal="true" aria-label="Sign in to Kalai Makeover">
    <div class="kl-art">
      ${loginMandala()}
      <div class="kl-art-inner">
        <span class="kl-mark" aria-hidden="true">K</span>
        <h1 class="kl-brand">Kalai Makeover</h1>
        <p class="kl-tag">Bridal Studio · Beauty Parlour · Academy</p>
      </div>
    </div>
    <div class="kl-panel">
      ${_login.canClose ? `<button class="kl-close" data-kl-close aria-label="Close"><i class="ti ti-x"></i></button>` : ''}
      <div class="kl-card" id="kl-card">${loginStepHtml()}</div>
    </div>
  </div>`;
}

function loginStepHtml() {
  if (_login.step === 'who') return loginWhoHtml();
  if (_login.step === 'pin') return loginPinHtml();
  if (_login.step === 'offer') return loginOfferHtml();
  const quick = _bioReady ? bioList() : [];
  return `<div class="kl-step" tabindex="-1">
    <h2 class="kl-h kl-center">Welcome</h2>
    <p class="kl-lead kl-center">Sign in to continue</p>
    ${quick.length ? `<div class="kl-quick">
      ${quick.map(b => `<div class="kl-quick-row">
        <button class="kl-person" data-kl-bio="${escLogin(b.key)}" ${_login.busy ? 'disabled' : ''}>
          <span class="kl-avatar kl-avatar-bio" aria-hidden="true"><i class="ti ti-fingerprint"></i></span>
          <span class="kl-role-text"><b>${escLogin(b.name)}</b><span>${b.role === 'owner' ? 'Owner' : 'Employee'} · Unlock with fingerprint</span></span>
        </button>
        <button class="kl-quick-x" data-kl-bio-del="${escLogin(b.key)}" aria-label="Remove fingerprint for ${escLogin(b.name)}" title="Remove from this phone"><i class="ti ti-x"></i></button>
      </div>`).join('')}
    </div>
    ${_login.err ? `<div class="kl-err" role="alert">${escLogin(_login.err)}</div>` : ''}
    <div class="kl-divider"><span>or sign in with PIN</span></div>` : ''}
    <div class="kl-roles">
      ${['owner', 'employee'].map(k => {
        const r = LOGIN_ROLES[k];
        return `<button class="kl-role kl-role-${k}" data-kl-role="${k}" id="select-${k}-btn">
          <span class="kl-role-icon" aria-hidden="true"><i class="ti ${r.icon}"></i></span>
          <span class="kl-role-text"><b>${r.title}</b><span>${r.sub}</span></span>
          <i class="ti ti-chevron-right kl-role-arrow" aria-hidden="true"></i>
        </button>`;
      }).join('')}
    </div>
  </div>`;
}

function loginDotsHtml() {
  return [0, 1, 2, 3].map(i => `<span class="kl-dot ${i < _login.pin.length ? 'is-filled' : ''}"></span>`).join('');
}

function loginPinHtml() {
  const r = LOGIN_ROLES[_login.role];
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  return `<div class="kl-step" tabindex="-1">
    ${_login.canClose ? '' : `<button class="kl-back" data-kl-back><i class="ti ti-arrow-left"></i> Back</button>`}
    <div class="kl-sel">
      <span class="kl-role-icon kl-role-icon-lg kl-role-${_login.role}" aria-hidden="true"><i class="ti ${r.icon}"></i></span>
      <div><div class="kl-sel-name">${r.title}</div><div class="kl-sel-sub">${r.sub}</div></div>
    </div>
    <div class="kl-pin-label" id="kl-pin-label">${r.pinLabel}</div>
    <div class="kl-dots" id="kl-dots" role="status" aria-labelledby="kl-pin-label">${loginDotsHtml()}</div>
    <div class="kl-err" id="kl-err" role="alert">${escLogin(_login.err)}</div>
    <div class="kl-keypad">
      ${keys.map(k => `<button class="kl-key" data-kl-key="${k}">${k}</button>`).join('')}
      <button class="kl-key is-ghost" data-kl-key="clear">Clear</button>
      <button class="kl-key" data-kl-key="0">0</button>
      <button class="kl-key is-ghost" data-kl-key="back" aria-label="Delete last digit"><i class="ti ti-backspace"></i></button>
    </div>
    ${_login.role === 'owner' && _bioReady && bioFind('owner')
      ? `<button class="kl-btn kl-btn-ghost kl-bio-alt" data-kl-bio="owner"><i class="ti ti-fingerprint"></i> Use fingerprint</button>` : ''}
  </div>`;
}

/* after a PIN sign-in: offer to save this person's fingerprint on this phone */
function loginOfferHtml() {
  const p = _login.pending || {};
  return `<div class="kl-step kl-offer" tabindex="-1">
    <span class="kl-bio-icon" aria-hidden="true"><i class="ti ti-fingerprint"></i></span>
    <h2 class="kl-h kl-center">Use fingerprint next time?</h2>
    <p class="kl-lead kl-center">Unlock with your fingerprint on this phone. Your PIN keeps working too.</p>
    ${p.role === 'owner' ? `<p class="kl-note">Turn this on only if your fingerprint is the only one saved on this phone.</p>` : ''}
    ${_login.err ? `<div class="kl-err" role="alert">${escLogin(_login.err)}</div>` : ''}
    <button class="kl-btn kl-btn-primary" data-kl-bio-on ${_login.busy ? 'disabled' : ''}><i class="ti ti-fingerprint"></i> Turn on fingerprint</button>
    <button class="kl-btn kl-btn-ghost" data-kl-bio-skip ${_login.busy ? 'disabled' : ''}>Not now</button>
  </div>`;
}

function loginWhoHtml() {
  return `<div class="kl-step" tabindex="-1">
    <button class="kl-back" data-kl-back><i class="ti ti-arrow-left"></i> Back</button>
    <h2 class="kl-h">Select your name</h2>
    <p class="kl-lead">Your entries are saved under this name</p>
    <div class="kl-people">
      ${_login.employees.map(e => `<button class="kl-person" data-kl-emp="${escLogin(e.id)}">
        <span class="kl-avatar" aria-hidden="true">${escLogin((e.name || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="kl-role-text"><b>${escLogin(e.name)}</b><span>${escLogin(e.role || 'Team member')}</span></span>
        <i class="ti ti-chevron-right kl-role-arrow" aria-hidden="true"></i>
      </button>`).join('')}
    </div>
  </div>`;
}

function paintLogin() {
  const card = document.getElementById('kl-card');
  if (!card) return;
  card.innerHTML = loginStepHtml();
  const step = card.querySelector('.kl-step');
  if (step) try { step.focus({ preventScroll: true }); } catch (e) {}
}

function paintLoginPin() {
  const dots = document.getElementById('kl-dots');
  const err = document.getElementById('kl-err');
  if (dots) { dots.innerHTML = loginDotsHtml(); dots.setAttribute('aria-label', `${_login.pin.length} of 4 digits entered`); }
  if (err) err.textContent = _login.err;
}

function loginPress(k) {
  if (_login.busy || _login.step !== 'pin') return;
  if (k === 'clear') _login.pin = '';
  else if (k === 'back') _login.pin = _login.pin.slice(0, -1);
  else if (/^\d$/.test(k) && _login.pin.length < 4) _login.pin += k;
  _login.err = '';
  paintLoginPin();
  if (_login.pin.length === 4) { _login.busy = true; setTimeout(loginVerify, 140); }
}

function isActiveEmployee(e) {
  return !/inactive|resign|terminat|left|relieved/i.test(e.status || '');
}

async function loginVerify() {
  const pin = _login.pin;
  if (_login.role === 'owner') {
    if (pin === OWNER_PIN) return loginSuccess('owner');
    return loginFail('That PIN didn’t match. Try again.');
  }
  let employees;
  try {
    employees = await fetchEmployees();
  } catch (err) {
    console.error(err);
    return loginFail('Couldn’t connect. Check the internet and try again.');
  }
  window._cachedEmployees = employees;
  const own = employees.find(e => e.password && String(e.password).trim() === pin);
  if (own) return loginSuccess('employee', own);
  if (pin !== EMPLOYEE_PIN) return loginFail('That PIN didn’t match. Try again.');
  const team = employees.filter(isActiveEmployee);
  if (team.length === 0) return loginSuccess('employee', null);
  if (team.length === 1) return loginSuccess('employee', team[0]);
  _login.employees = team;
  _login.step = 'who';
  _login.busy = false;
  paintLogin();
}

function loginFail(msg) {
  _login.tries++;
  const dots = document.getElementById('kl-dots');
  if (dots) { dots.classList.remove('is-shake'); void dots.offsetWidth; dots.classList.add('is-shake'); }
  setTimeout(() => {
    _login.pin = '';
    _login.busy = false;
    _login.err = _login.tries >= 3 && _login.role === 'employee' ? 'Forgot the PIN? Ask Kalai.' : msg;
    paintLoginPin();
  }, 420);
}

// PIN accepted: offer fingerprint first (once per person per phone, again 7 days after "Not now"), then go in
function loginSuccess(role, emp) {
  const dots = document.getElementById('kl-dots');
  if (dots) dots.classList.add('is-ok');
  if (bioShouldOffer(role, emp)) {
    setTimeout(() => {
      _login.pending = { role, emp };
      _login.step = 'offer';
      _login.busy = false;
      _login.err = '';
      paintLogin();
    }, dots ? 240 : 0);
    return;
  }
  loginFinish(role, emp, dots ? 180 : 0);
}

function loginFinish(role, emp, delay = 0) {
  window._selectedPortalEmployeeId = role === 'employee' && emp ? emp.id : null;
  const overlay = document.getElementById('role-selector-overlay');
  setTimeout(() => {
    if (overlay) {
      overlay.classList.add('is-leaving');
      setTimeout(() => overlay.remove(), 300);
    }
    enterRole(role, emp ? emp.name : null);
  }, delay);
}

function bioErrorText(err, fallback) {
  return err && err.name === 'NotAllowedError' ? 'Fingerprint was cancelled or didn’t match.' : fallback;
}

async function bioTurnOn() {
  const p = _login.pending;
  if (!p || _login.busy) return;
  _login.busy = true; _login.err = ''; paintLogin();
  try {
    await bioEnroll(p.role, p.emp);
    loginFinish(p.role, p.emp);
    setTimeout(() => showToast('Fingerprint turned on for this phone', 'success'), 900);
  } catch (err) {
    console.error(err);
    _login.busy = false;
    _login.err = bioErrorText(err, 'Couldn’t turn on fingerprint. You can try again next time.');
    paintLogin();
  }
}

function bioSkip() {
  const p = _login.pending;
  if (!p) return;
  try { localStorage.setItem('km-bio-skip:' + bioKey(p.role, p.emp), String(Date.now())); } catch (e) {}
  loginFinish(p.role, p.emp);
}

async function bioUnlock(key) {
  const entry = bioFind(key);
  if (!entry || _login.busy) return;
  _login.busy = true; _login.err = ''; paintLogin();
  try {
    await bioVerify(entry);
  } catch (err) {
    console.error(err);
    _login.busy = false;
    _login.err = bioErrorText(err, 'Fingerprint didn’t work.') + ' Try again or use your PIN.';
    paintLogin();
    return;
  }
  if (entry.role === 'owner') return loginFinish('owner', null);
  try {
    const employees = await fetchEmployees();
    window._cachedEmployees = employees;
    const emp = employees.find(e => String(e.id) === String(entry.empId));
    if (!emp || !isActiveEmployee(emp)) {
      bioRemove(key);
      _login = freshLogin(_login.step === 'pin' ? 'employee' : null, _login.canClose);
      _login.err = `${entry.name} can’t sign in any more. Ask Kalai.`;
      paintLogin();
      return;
    }
    loginFinish('employee', emp);
  } catch (err) {
    console.error(err);
    _login.busy = false;
    _login.err = 'Couldn’t connect. Check the internet and try again.';
    paintLogin();
  }
}

function bioDelete(key) {
  const entry = bioFind(key);
  if (!entry) return;
  if (!window.confirm(`Remove fingerprint unlock for ${entry.name} on this phone? The PIN still works.`)) return;
  bioRemove(key);
  _login.err = '';
  paintLogin();
}

function closeLogin() {
  const overlay = document.getElementById('role-selector-overlay');
  if (!overlay) return;
  overlay.classList.add('is-leaving');
  setTimeout(() => overlay.remove(), 300);
}

document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('#role-selector-overlay')) return;
  let t;
  if ((t = e.target.closest('[data-kl-role]'))) { _login = freshLogin(t.getAttribute('data-kl-role'), _login.canClose); paintLogin(); return; }
  if (e.target.closest('[data-kl-back]')) {
    _login = _login.step === 'who' ? freshLogin('employee', _login.canClose) : freshLogin(null, _login.canClose);
    paintLogin(); return;
  }
  if (e.target.closest('[data-kl-close]')) { if (_login.step === 'offer') bioSkip(); else closeLogin(); return; }
  if (e.target.closest('[data-kl-bio-on]')) { bioTurnOn(); return; }
  if (e.target.closest('[data-kl-bio-skip]')) { bioSkip(); return; }
  if ((t = e.target.closest('[data-kl-bio-del]'))) { bioDelete(t.getAttribute('data-kl-bio-del')); return; }
  if ((t = e.target.closest('[data-kl-bio]'))) { bioUnlock(t.getAttribute('data-kl-bio')); return; }
  if ((t = e.target.closest('[data-kl-emp]'))) {
    const emp = _login.employees.find(x => String(x.id) === t.getAttribute('data-kl-emp'));
    if (emp) loginSuccess('employee', emp);
    return;
  }
  if ((t = e.target.closest('[data-kl-key]'))) loginPress(t.getAttribute('data-kl-key'));
});

document.addEventListener('keydown', (e) => {
  if (!document.getElementById('role-selector-overlay')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (_login.step === 'offer') { if (!_login.busy) bioSkip(); }
    else if (_login.canClose) closeLogin();
    else if (_login.step !== 'role') { _login = _login.step === 'who' ? freshLogin('employee', false) : freshLogin(null, false); paintLogin(); }
    return;
  }
  if (_login.step !== 'pin') return;
  if (/^\d$/.test(e.key)) { e.preventDefault(); loginPress(e.key); }
  else if (e.key === 'Backspace') { e.preventDefault(); loginPress('back'); }
});

// ─────────────────────────────────────────────
//  ENTER ROLE (after correct PIN)
// ─────────────────────────────────────────────

export function enterRole(role, empName = null) {
  state.userRole = role;
  applyRoleLayout(role);
  if (typeof window.render === 'function') window.render();
  const msg = role === 'owner' 
    ? 'Welcome back, Kalai! 👑' 
    : `Welcome back, ${empName || 'Employee'}! 👋`;
  if (typeof window.showToast === 'function') window.showToast(msg, 'success');
}

export function applyRoleLayout(role) {
  const app = document.getElementById('app');
  if (!app) return;
  if (role === 'employee') {
    app.classList.add('employee-mode');
    state.currentPage = 'employee';
  } else {
    app.classList.remove('employee-mode');
    if (state.currentPage === 'employee') state.currentPage = 'dashboard';
    // Update sidebar label
    const lbl = document.getElementById('sidebar-role-label');
    const name = document.getElementById('sidebar-user-name');
    if (lbl) lbl.textContent = 'Parlour Owner';
    if (name) name.textContent = 'Kalai';
  }
}

// ─────────────────────────────────────────────
//  IN-APP SWITCH (same sign-in screen, opened at the PIN step with a close button)
// ─────────────────────────────────────────────

export function openSwitchModal(toRole) {
  const existing = document.getElementById('role-selector-overlay');
  if (existing) existing.remove();
  document.body.insertAdjacentHTML('beforeend', renderRoleSelector({ role: toRole === 'owner' ? 'owner' : 'employee', canClose: true }));
}

window.closeSwitchModal = closeLogin;

window._logoutEmployee = function() {
  window._selectedPortalEmployeeId = null;
  state.userRole = null;
  applyRoleLayout(null);
  // Re-insert role selector overlay
  const overlay = document.getElementById('role-selector-overlay');
  if (overlay) overlay.remove();
  document.body.insertAdjacentHTML('beforeend', renderRoleSelector());
  if (typeof window.render === 'function') window.render();
};

// ─────────────────────────────────────────────
//  EMPLOYEE PAGE RENDER
// ─────────────────────────────────────────────

export async function renderEmployeePage() {
  const [customers, events, expenses, students, jewels, employees, attendance, payslips] = await Promise.all([
    fetchCustomers().catch(() => []),
    fetchEvents().catch(() => []),
    fetchExpenses().catch(() => []),
    fetchClassEnrollments().catch(() => []),
    fetchJewels().catch(() => []),
    fetchEmployees().catch(() => []),
    fetchAttendance().catch(() => []),
    fetchPayslips().catch(() => [])
  ]);

  window._cachedAttendance = attendance;
  window._cachedPayslips = payslips;
  window._cachedEmployees = employees;
  window._cachedCustomers = customers;
  window._cachedEvents = events;
  window._cachedExpenses = expenses;
  window._cachedStudents = students;
  window._cachedJewels = jewels;

  const selectedEmp = window._selectedPortalEmployeeId
    ? employees.find(e => e.id === window._selectedPortalEmployeeId)
    : null;
  const allowedFormKeys = getEmployeeFormKeys(selectedEmp);
  const empForms = EMPLOYEE_FORMS.filter(f => allowedFormKeys.includes(f.key));

  let selectedEmpName = null;
  if (selectedEmp) {
    selectedEmpName = selectedEmp.name.toLowerCase();
  }

  const isEmpContribution = (val) => {
    if (!val) return false;
    const valLower = val.toLowerCase();
    const match = valLower.match(/\[emp(?::\s*([^\]]+))?\]/);
    if (!match) return false;
    if (selectedEmpName) {
      const nameInTag = match[1] ? match[1].trim() : '';
      return nameInTag === selectedEmpName;
    }
    return true;
  };

  const empCustomersCount = customers.filter(c => isEmpContribution(c.name)).length;
  const empEventsCount = events.filter(e => isEmpContribution(e.customer)).length;
  const empExpensesCount = expenses.filter(e => isEmpContribution(e.note)).length;
  const empStudentsCount = students.filter(s => isEmpContribution(s.name)).length;
  const empJewelsCount = jewels.filter(j => isEmpContribution(j.name)).length;

  const totalContributions = empCustomersCount + empEventsCount + empExpensesCount + empStudentsCount + empJewelsCount;

  let portalStatusHtml = '<span style="font-size:12.5px; color:var(--text-muted, #cbd5e1);">Select your name to check in or out</span>';
  let portalDetailsHtml = '';

  const colors = ['av-gold', 'av-teal', 'av-rose', 'av-purple'];
  const empIndex = selectedEmp ? employees.findIndex(e => e.id === selectedEmp.id) : 0;
  const initials = selectedEmp ? (selectedEmp.name || '').split(' ').map(n => n[0]).join('').slice(0, 2) : '';

  if (selectedEmp) {
    const empId = selectedEmp.id;
    const todayStr = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
    const todayLog = attendance.find(a => a.employee_id === empId && a.date === todayStr);

    if (!todayLog) {
      portalStatusHtml = `
        <button class="btn btn-gold" onclick="window.handleEmpCheckIn('${empId}')" style="background:#22c55e; color:#fff; font-weight:600; padding:10px 20px; border-radius:8px; border:none; cursor:pointer;">
          <i class="ti ti-login"></i> Tap to Check In Today
        </button>
        <span style="font-size:11px; color:var(--text-muted, #cbd5e1); margin-top:6px;">Work shift starts now</span>
      `;
    } else if (todayLog.check_in && !todayLog.check_out) {
      const checkInTime = new Date(todayLog.check_in).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      portalStatusHtml = `
        <div style="font-size:12.5px; color:#22c55e; font-weight:600; margin-bottom:6px;"><i class="ti ti-circle-check"></i> Checked In at ${checkInTime}</div>
        <button class="btn btn-gold" onclick="window.handleEmpCheckOut('${todayLog.id}')" style="background:#eab308; color:#fff; font-weight:600; padding:10px 20px; border-radius:8px; border:none; cursor:pointer;">
          <i class="ti ti-logout"></i> Tap to Check Out
        </button>
      `;
    } else {
      const checkInTime = new Date(todayLog.check_in).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const checkOutTime = new Date(todayLog.check_out).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      portalStatusHtml = `
        <div style="color:#22c55e; font-weight:700; font-size:14px;"><i class="ti ti-circle-check"></i> Shift Completed!</div>
        <span style="font-size:11.5px; color:var(--text-secondary, #cbd5e1); margin-top:4px;">In: <strong style="color:var(--text-primary, #ffffff);">${checkInTime}</strong> · Out: <strong style="color:var(--text-primary, #ffffff);">${checkOutTime}</strong></span>
      `;
    }

  }

  // 1. Build profile Header Info (Left)
  const profileHeaderHtml = selectedEmp ? `
    <div onclick="window.showEmployeePerformance('${selectedEmp.id}')" style="display:flex; align-items:center; gap:10px; cursor:pointer;" title="Click to view profile & performance">
      ${selectedEmp.photo_url ? `
        <img src="${selectedEmp.photo_url}" style="width:38px; height:38px; border-radius:50%; object-fit:cover; border:1.5px solid #f5c842; flex-shrink:0;" />
      ` : `
        <div class="avatar ${colors[empIndex >= 0 ? empIndex % 4 : 0]}" style="width:38px; height:38px; font-size:12.5px; font-weight:700; border-radius:50%; display:flex; align-items:center; justify-content:center; flex-shrink:0; background:#f5c842; color:#1a1005;">${initials}</div>
      `}
      <div>
        <div style="font-size:13px; font-weight:700; color:#fff; display:flex; align-items:center; gap:4px; line-height:1.2;">
          ${selectedEmp.name}
          <i class="ti ti-chart-bar" style="color:#f5c842; font-size:11px;"></i>
        </div>
        <div style="font-size:9.5px; color:rgba(255,255,255,0.5); font-weight:600; margin-top:2px;">ID: ${selectedEmp.emp_id || 'kalai-emp-01'}</div>
      </div>
    </div>
  ` : `
    <div style="display:flex; align-items:center; gap:8px;">
      <span class="employee-logo-icon">✨</span>
      <div>
        <div class="employee-logo-title" style="font-size:13.5px; font-weight:700; color:#f5c842;">Kalai Makeover</div>
        <div class="employee-logo-sub" style="font-size:10px; color:rgba(255,255,255,0.4);">Employee Panel</div>
      </div>
    </div>
  `;

  // 2. Build header check-in/out button
  let headerAttendanceHtml = '';
  if (selectedEmp) {
    const empId = selectedEmp.id;
    const todayStr = new Date().toLocaleDateString('sv-SE');
    const todayLog = attendance.find(a => a.employee_id === empId && a.date === todayStr);

    if (!todayLog) {
      headerAttendanceHtml = `
        <button class="btn btn-gold" onclick="window.handleEmpCheckIn('${empId}')" style="background:#22c55e; color:#fff; font-weight:600; padding:4px 12px; font-size:11px; height:30px; border-radius:8px; border:none; cursor:pointer; display:flex; align-items:center; gap:4px; margin-top:0; box-shadow:0 4px 12px rgba(34,197,94,0.2);">
          <i class="ti ti-login"></i> Check In
        </button>
      `;
    } else if (todayLog.status === 'Rejected') {
      headerAttendanceHtml = `
        <span style="font-size:10.5px; color:#dc2626; font-weight:600; background:rgba(220,38,38,0.08); padding:4px 8px; border-radius:8px; border:1px solid rgba(220,38,38,0.25); display:inline-flex; align-items:center; gap:4px;">
          <i class="ti ti-x"></i> Check-in not approved
        </span>
      `;
    } else if (todayLog.check_in && !todayLog.check_out) {
      const checkInTime = new Date(todayLog.check_in).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const isPending = todayLog.status === 'Pending';
      headerAttendanceHtml = `
        <div style="display:flex; align-items:center; gap:8px;">
          <span style="font-size:10.5px; color:${isPending ? '#d97706' : '#22c55e'}; font-weight:600; background:${isPending ? 'rgba(217,119,6,0.1)' : 'rgba(34,197,94,0.1)'}; padding:4px 8px; border-radius:8px; border:1px solid ${isPending ? 'rgba(217,119,6,0.3)' : 'rgba(34,197,94,0.25)'};">In: ${checkInTime}${isPending ? ' · Awaiting approval' : ''}</span>
          <button class="btn btn-gold" onclick="window.handleEmpCheckOut('${todayLog.id}')" style="background:#eab308; color:#fff; font-weight:600; padding:4px 12px; font-size:11px; height:30px; border-radius:8px; border:none; cursor:pointer; display:flex; align-items:center; gap:4px; margin-top:0; box-shadow:0 4px 12px rgba(234,179,8,0.2);">
            <i class="ti ti-logout"></i> Check Out
          </button>
        </div>
      `;
    } else {
      const checkInTime = new Date(todayLog.check_in).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const checkOutTime = new Date(todayLog.check_out).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const isPending = todayLog.status === 'Pending';
      headerAttendanceHtml = `
        <span style="font-size:10.5px; color:${isPending ? '#d97706' : '#22c55e'}; font-weight:700; background:${isPending ? 'rgba(217,119,6,0.1)' : 'rgba(34,197,94,0.1)'}; padding:4px 8px; border-radius:8px; border:1px solid ${isPending ? 'rgba(217,119,6,0.3)' : 'rgba(34,197,94,0.25)'}; display:inline-flex; align-items:center; gap:4px;" title="In: ${checkInTime} · Out: ${checkOutTime}">
          <i class="ti ti-circle-check"></i> Shift Done${isPending ? ' · Awaiting approval' : ''}
        </span>
      `;
    }
  }

  return `
  <div class="employee-page">
    <style>
      @media (max-width: 600px) {
        .employee-header {
          flex-direction: column !important;
          align-items: stretch !important;
          gap: 12px !important;
          padding: 12px 16px !important;
        }
        .emp-header-profile-section {
          display: flex;
          justify-content: space-between;
          align-items: center;
          width: 100%;
        }
        .emp-header-controls-section {
          display: flex !important;
          justify-content: space-between !important;
          width: 100% !important;
          gap: 8px !important;
          align-items: center !important;
        }
        .emp-btn-text {
          display: none !important;
        }
        .employee-header .emp-switch-btn {
          padding: 0 10px !important;
          width: 36px !important;
          justify-content: center !important;
        }
        .emp-header-attendance-wrap {
          flex-grow: 1;
        }
        .emp-header-attendance-wrap button, 
        .emp-header-attendance-wrap span {
          width: 100% !important;
          justify-content: center !important;
          box-sizing: border-box !important;
          display: inline-flex !important;
        }
      }
    </style>
    <!-- Header with Profile and Check-in Action -->
    <div class="employee-header" style="display:flex; justify-content:space-between; align-items:center; padding:12px 20px; background:rgba(26,16,5,0.9); backdrop-filter:blur(8px); border-bottom:1px solid rgba(245,200,66,0.15); position:sticky; top:0; z-index:100; margin-bottom:20px; width:100%; flex-wrap:wrap; gap:10px;">
      <div class="emp-header-profile-section">
        ${profileHeaderHtml}
      </div>
      
      <div class="emp-header-controls-section" style="display:flex; align-items:center; gap:12px;">
        <div class="emp-header-attendance-wrap">
          ${headerAttendanceHtml}
        </div>
        
        <div class="emp-header-actions-wrap" style="display:flex; align-items:center; gap:6px;">
          <button class="emp-switch-btn" onclick="window.openFingerprintSetup()" id="emp-fingerprint-btn" title="Fingerprint" aria-label="Fingerprint" style="height:30px; width:30px; padding:0; font-size:16px; display:grid; place-items:center; margin-top:0; border-radius:8px; background:rgba(245,200,66,0.12); color:#f5c842; border:0.5px solid rgba(245,200,66,0.3);">
            <i class="ti ti-fingerprint"></i>
          </button>
          <button class="emp-switch-btn" onclick="window.openSwitchModal('owner')" id="emp-switch-to-owner-btn" title="Switch to Owner" style="height:30px; padding:0 12px; font-size:10.5px; display:flex; align-items:center; gap:4px; margin-top:0; border-radius:8px; background:linear-gradient(135deg, #f5c842, #e8a020); color:#1a1005; border:none; font-weight:600;">
            <i class="ti ti-crown"></i> <span class="emp-btn-text">Switch to Owner</span>
          </button>
        </div>
      </div>
    </div>



    <div class="employee-welcome">
      <div class="employee-welcome-icon">
        <i class="ti ti-users"></i>
      </div>
      <h1 class="employee-welcome-title">Employee Actions</h1>
      <p class="employee-welcome-sub">${empForms.length ? 'Choose what you want to record below' : 'The owner hasn\'t turned on any forms for you yet'}</p>
    </div>

    <div class="employee-action-grid">
      ${empForms.map(f => `
      <button class="employee-action-btn ${f.cls}" onclick="${f.onclick}" id="${f.btnId}">
        <div class="ea-icon"><i class="ti ${f.icon}"></i></div>
        <div class="ea-content">
          <div class="ea-title">${f.title}</div>
          <div class="ea-sub">${f.sub}</div>
        </div>
        <i class="ti ti-chevron-right ea-arrow"></i>
      </button>
      `).join('')}
    </div>

    <div class="employee-notice">
      <i class="ti ti-lock" style="font-size:14px;color:#d97706;flex-shrink:0"></i>
      All other features are owner-only. Click "Switch to Owner" above to get full access.
    </div>
  </div>`;
}

// ─────────────────────────────────────────────
//  WINDOW BINDINGS
// ─────────────────────────────────────────────

window.openSwitchModal = openSwitchModal;

window.updateEmpPortalStatus = function() {
  const select = document.getElementById('emp-portal-select');
  if (!select) return;
  const empId = select.value;
  window._selectedPortalEmployeeId = empId || null;
  if (typeof window.render === 'function') {
    window.render();
  }
};

// Staff check in through the shop location check
window.handleEmpCheckIn = async function(empId) {
  return await handleLocationCheckIn(empId);
};

window.handleEmpCheckOut = async function(logId) {
  const attendance = window._cachedAttendance || [];
  const activeLog = attendance.find(a => a.id === logId);
  if (!activeLog) return;

  const result = await saveAttendance({
    ...activeLog,
    check_out: new Date().toISOString()
  });

  if (result) {
    showToast('Checked out successfully! Shift logged.');
    if (typeof window.render === 'function') await window.render();
  }
};

window.viewPayslipReceipt = function(payslipId) {
  const payslip = (window._cachedPayslips || []).find(p => p.id === payslipId);
  if (!payslip) return;

  const emp = (window._cachedEmployees || []).find(e => e.id === payslip.employee_id);
  if (!emp) return;

  showModal('Salary Payslip', `
    <div id="payslip-print-section" style="padding:10px; font-family:'Courier New', monospace; color:#000; background:#fff;">
      <div style="text-align:center; border-bottom: 2px dashed #000; padding-bottom:12px; margin-bottom:12px;">
        <h2 style="font-size:17px; font-weight:700; margin:0;">KALAI MAKEOVER</h2>
        <p style="font-size:11px; margin:2px 0;">Premium Makeup & Hair Salon</p>
        <p style="font-size:11px; margin:0;">EMPLOYEE SALARY PAYSLIP</p>
      </div>

      <div style="font-size:12px; line-height:1.5; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between;">
          <span>Employee Name:</span>
          <strong>${emp.name}</strong>
        </div>
        <div style="display:flex; justify-content:space-between;">
          <span>Designation:</span>
          <strong>${emp.role || 'Staff'}</strong>
        </div>
        <div style="display:flex; justify-content:space-between;">
          <span>Salary Month:</span>
          <strong>${payslip.month}</strong>
        </div>
        <div style="display:flex; justify-content:space-between;">
          <span>Wage Type:</span>
          <strong>${emp.salary_type === 'monthly' ? 'Monthly Contract' : 'Daily wage basis'}</strong>
        </div>
        <div style="display:flex; justify-content:space-between;">
          <span>Status:</span>
          <strong>${payslip.status.toUpperCase()}</strong>
        </div>
        ${payslip.paid_date ? `
        <div style="display:flex; justify-content:space-between;">
          <span>Paid Date:</span>
          <strong>${payslip.paid_date}</strong>
        </div>
        ` : ''}
      </div>

      <div style="border-top: 1px solid #000; border-bottom: 1px solid #000; padding: 6px 0; margin-bottom:14px; font-size:12px;">
        <div style="display:flex; justify-content:space-between; font-weight:700; margin-bottom:4px;">
          <span>Earnings Description</span>
          <span>Amount</span>
        </div>
        <div style="display:flex; justify-content:space-between; padding:2px 0;">
          <span>Base Salary / Wages:</span>
          <span>₹${(payslip.base_pay || 0).toLocaleString()}</span>
        </div>
        <div style="display:flex; justify-content:space-between; padding:2px 0;">
          <span>Event Commissions / Allowances:</span>
          <span>+₹${(payslip.allowances || 0).toLocaleString()}</span>
        </div>
        <div style="display:flex; justify-content:space-between; padding:2px 0; color:#dc2626;">
          <span>Deductions:</span>
          <span>-₹${(payslip.deductions || 0).toLocaleString()}</span>
        </div>
      </div>

      <div style="display:flex; justify-content:space-between; font-size:15px; font-weight:700; border-bottom: 2px dashed #000; padding-bottom:8px; margin-bottom:20px;">
        <span>NET TAKE-HOME:</span>
        <span>₹${(payslip.net_pay || 0).toLocaleString()}</span>
      </div>

      <div style="display:flex; justify-content:space-between; margin-top:50px; font-size:10px;">
        <div style="text-align:center; width:45%;">
          <div style="border-top: 1px solid #000; padding-top:4px;">Employee Signature</div>
        </div>
        <div style="text-align:center; width:45%;">
          <div style="border-top: 1px solid #000; padding-top:4px;">Authorized Signatory</div>
        </div>
      </div>
    </div>
    <div style="display:flex; gap:10px; margin-top:16px;">
      <button class="btn btn-gold" onclick="window.printPayslipElement()" style="flex:1; justify-content:center;">
        <i class="ti ti-printer"></i> Print Payslip
      </button>
    </div>
  `, null);

  // Hide default save button in Modal
  const saveBtn = document.getElementById('modal-save-btn');
  if (saveBtn) saveBtn.style.display = 'none';
  const cancelBtn = document.querySelector('#modal-container .btn-outline');
  if (cancelBtn) cancelBtn.textContent = 'Close';
};

window.printPayslipElement = function() {
  const content = document.getElementById('payslip-print-section').innerHTML;
  const printWindow = window.open('', '_blank', 'width=600,height=600');
  printWindow.document.write(`
    <html>
      <head>
        <title>Payslip - Print</title>
        <style>
          body { padding: 40px; margin: 0; }
        </style>
      </head>
      <body>
        ${content}
        <script>
          window.onload = function() {
            window.print();
            window.close();
          };
        </script>
      </body>
    </html>
  `);
  printWindow.document.close();
};

// Auto-run status update if employee pre-selected on load
setTimeout(() => {
  if (window._selectedPortalEmployeeId) {
    window.updateEmpPortalStatus();
  }
}, 150);
