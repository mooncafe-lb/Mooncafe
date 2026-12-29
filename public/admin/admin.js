import { h, clear, t, call, toast, errorText, fields, state, closeSheet, CallError, has } from './core.js';
import { renderMenu } from './menu.js';
import { renderOrders } from './orders.js';
import { renderStaff } from './staff.js';
import { renderLoyalty } from './loyalty.js';
import { renderMarketing } from './marketing.js';
import { renderStore, renderBrand, renderContent, renderTexts, renderWhatsapp } from './settings.js';

const root = document.getElementById('admin');
const TAB_PERMISSION = { orders: 'orders.view', staff: 'staff.view', loyalty: 'loyalty.view', marketing: 'marketing.view', menu: 'settings.manage', store: 'settings.manage', brand: 'settings.manage', content: 'settings.manage', whatsapp: 'settings.manage', texts: 'settings.manage', account: null };
const allowedTabs = () => Object.keys(TAB_PERMISSION).filter((k) => !TAB_PERMISSION[k] || has(TAB_PERMISSION[k]));
let tab = 'orders';
try { state.lang = localStorage.getItem('mc_admin_lang') === 'en' ? 'en' : 'ar'; } catch (_) { /* default */ }

function applyLang() { document.documentElement.lang = state.lang; document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr'; try { localStorage.setItem('mc_admin_lang', state.lang); } catch (_) { /* ignore */ } }
const langButton = (rerender) => h('button', { class: 'lang', type: 'button', onClick: () => { state.lang = state.lang === 'ar' ? 'en' : 'ar'; applyLang(); rerender(); } }, t('lang_toggle'));
const shell = (...children) => clear(root, h('div', { class: 'wrap admin' }, ...children));

// -------------------------------------------------------------- screens
function notReady() {
  shell(h('div', { class: 'top' }, h('h1', null, t('title')), langButton(notReady)),
    h('section', { class: 'box' }, h('h2', null, t('not_ready')), h('p', null, t('not_ready_help'))));
}

let sessionInfo = {};

function authScreen({ setup, tokenMissing, notice }) {
  const email = fields.text(setup ? t('email') : t('login_id'), '', { dir: 'ltr' }); const pw = fields.text(t('password'), '', { dir: 'ltr' });
  const token = fields.text(t('setup_token'), '', { dir: 'ltr' }); const pw2 = fields.text(t('repeat_password'), '', { dir: 'ltr' });
  const fullName = fields.text(t('full_name'), '', { max: 80 });
  const inputOf = (f) => f.el.children[1];
  inputOf(pw).setAttribute('type', 'password'); inputOf(pw2).setAttribute('type', 'password'); inputOf(email).setAttribute('autocomplete', 'username'); inputOf(pw).setAttribute('autocomplete', setup ? 'new-password' : 'current-password');
  const msg = h('div', { class: 'err', role: 'alert' });
  async function submit() {
    msg.textContent = '';
    try {
      if (setup) {
        if (pw.get().length < 10) { msg.textContent = t('err_pw_short'); return; }
        if (pw.get() !== pw2.get()) { msg.textContent = t('err_pw_match'); return; }
        await call('/setup', { method: 'POST', body: { token: token.get(), full_name: fullName.get(), email: email.get(), password: pw.get() } });
      }
      const r = await call('/login', { method: 'POST', body: { login: email.get(), password: pw.get() } });
      state.admin = r.admin; await start();
    } catch (e) { msg.textContent = errorText(e); }
  }
  shell(h('div', { class: 'top' }, h('h1', null, t('title')), langButton(() => authScreen({ setup, tokenMissing }))),
    h('section', { class: 'box narrow' }, h('h2', null, setup ? t('setup') : t('login')),
      tokenMissing ? h('p', { class: 'err' }, t('setup_missing')) : null, setup ? h('p', { class: 'hint' }, t('setup_help')) : null,
      notice ? h('div', { class: 'notice info', role: 'status' }, notice) : null,
      setup ? token.el : null, setup ? fullName.el : null, email.el, pw.el,
      setup ? null : h('button', { class: 'link forgot', type: 'button', id: 'forgot-link', onClick: () => forgotScreen() }, t('forgot_password')),     // directly under the password field
      setup ? pw2.el : null, msg,
      tokenMissing ? null : h('button', { class: 'btn wide', type: 'button', onClick: submit }, setup ? t('setup') : t('login'))));
}

// ---- forgotten password. No e-mail exists, so: recovery key (Render account holder) or a one-time link from an administrator.
function forgotScreen() {
  const login = fields.text(t('login_id'), '', { dir: 'ltr' }); const key = fields.text(t('recovery_key'), '', { dir: 'ltr' });
  key.el.children[1].setAttribute('type', 'password'); key.el.children[1].setAttribute('autocomplete', 'off');
  const msg = h('div', { class: 'err', role: 'alert' });
  const configured = sessionInfo.recovery_configured && sessionInfo.reset_ready;
  async function submit() {
    msg.textContent = '';
    try { const r = await call('/password/recover', { method: 'POST', body: { login: login.get(), recovery_key: key.get() } }); resetScreen(r.token); }
    catch (e) { msg.textContent = errorText(e); }
  }
  shell(h('div', { class: 'top' }, h('h1', null, t('title')), langButton(forgotScreen)),
    h('section', { class: 'box narrow' }, h('h2', null, t('forgot_title')),
      !sessionInfo.reset_ready ? h('p', { class: 'err' }, t('reset_not_ready')) : null,
      !sessionInfo.recovery_configured ? h('p', { class: 'err' }, t('recovery_not_configured')) : null,
      h('p', { class: 'hint', id: 'recovery-help' }, t('recovery_help')),
      configured ? [login.el, key.el, msg, h('button', { class: 'btn wide', type: 'button', onClick: submit }, t('continue'))] : null,
      h('button', { class: 'link', type: 'button', onClick: () => authScreen({ setup: false }) }, t('back_to_login'))));
}

async function resetScreen(token) {
  const pw = fields.text(t('new_password'), '', { dir: 'ltr' }); const pw2 = fields.text(t('repeat_password'), '', { dir: 'ltr' });
  for (const f of [pw, pw2]) { f.el.children[1].setAttribute('type', 'password'); f.el.children[1].setAttribute('autocomplete', 'new-password'); }
  const msg = h('div', { class: 'err', role: 'alert' });
  shell(h('div', { class: 'top' }, h('h1', null, t('title')), langButton(() => resetScreen(token))), h('section', { class: 'box narrow' }, h('p', { class: 'hint' }, t('reset_checking'))));
  try { await call('/password/check', { method: 'POST', body: { token } }); } catch (e) {
    shell(h('div', { class: 'top' }, h('h1', null, t('title')), langButton(() => resetScreen(token))),
      h('section', { class: 'box narrow' }, h('p', { class: 'err', id: 'reset-invalid' }, e.status === 0 ? errorText(e) : t('err_reset_invalid')), h('button', { class: 'link', type: 'button', onClick: () => authScreen({ setup: false }) }, t('back_to_login'))));
    return;
  }
  async function submit() {
    msg.textContent = '';
    if (pw.get().length < 10) { msg.textContent = t('err_pw_short'); return; }
    if (pw.get() !== pw2.get()) { msg.textContent = t('err_pw_match'); return; }
    try { await call('/password/reset', { method: 'POST', body: { token, new_password: pw.get() } }); authScreen({ setup: false, notice: t('reset_done') }); }
    catch (e) { msg.textContent = e.status === 404 ? t('err_reset_invalid') : errorText(e); }
  }
  shell(h('div', { class: 'top' }, h('h1', null, t('title')), langButton(() => resetScreen(token))),
    h('section', { class: 'box narrow' }, h('h2', null, t('reset_title')), pw.el, pw2.el, msg, h('button', { class: 'btn wide', type: 'button', onClick: submit }, t('save'))));
}

function accountView() {
  const cur = fields.text(t('current_password'), '', { dir: 'ltr' }); const n1 = fields.text(t('new_password'), '', { dir: 'ltr' }); const n2 = fields.text(t('repeat_password'), '', { dir: 'ltr' });
  for (const f of [cur, n1, n2]) f.el.children[1].setAttribute('type', 'password');
  const msg = h('div', { class: 'err' });
  return h('div', null, h('h2', null, t('tab_account')), h('p', { class: 'hint' }, `${state.admin.name} · ${t('roles')[state.admin.role]}`),
    h('section', { class: 'box narrow' }, h('h3', null, t('change_password')), cur.el, n1.el, n2.el, msg,
      h('button', { class: 'btn', type: 'button', onClick: async () => {
        msg.textContent = '';
        if (n1.get().length < 10) { msg.textContent = t('err_pw_short'); return; }
        if (n1.get() !== n2.get()) { msg.textContent = t('err_pw_match'); return; }
        try { await call('/change-password', { method: 'POST', body: { current_password: cur.get(), new_password: n1.get() } }); toast(t('saved')); for (const f of [cur, n1, n2]) f.el.children[1].value = ''; } catch (e) { msg.textContent = errorText(e); }
      } }, t('save'))));
}

async function reload() { state.data = await call('/bootstrap'); draw(); }

function draw() {
  if (!allowedTabs().includes(tab)) tab = allowedTabs()[0];
  const content = h('main', { class: 'content', id: 'tab-content' });
  const views = {
    orders: () => renderOrders(content), staff: () => renderStaff(content), loyalty: () => renderLoyalty(content), marketing: () => renderMarketing(content), menu: () => renderMenu(content, reload),
    store: () => clear(content, renderStore()), brand: () => clear(content, renderBrand()), content: () => clear(content, renderContent()),
    whatsapp: () => clear(content, renderWhatsapp()), texts: () => clear(content, renderTexts()), account: () => clear(content, accountView()),
  };
  const label = (k) => t(`tab_${k}`);
  shell(
    h('div', { class: 'top' }, h('h1', null, `${t('title')} · ${state.admin.name}`),
      langButton(draw), h('button', { class: 'lang', type: 'button', onClick: async () => { try { await call('/logout', { method: 'POST' }); } catch (_) { /* ignore */ } state.admin = null; await start(); } }, t('logout'))),
    h('nav', { class: 'tabs' }, allowedTabs().map((k) => h('button', { class: `tab${k === tab ? ' active' : ''}`, type: 'button', dataset: { tab: k }, onClick: () => { tab = k; closeSheet(); draw(); } }, label(k)))),
    content);
  views[tab]();
}

async function start() {
  applyLang();
  let session;
  try { session = await (await fetch('/api/admin/session', { credentials: 'same-origin' })).json(); } catch (_) { clear(root, h('p', { class: 'boot' }, t('err_network'))); return; }
  sessionInfo = session;
  if (!session.ready) { notReady(); return; }
  // a reset link looks like /admin/#/reset/<token>; the part after # never reaches the server, and it is removed from the address bar at once
  const link = /^#\/reset\/([A-Za-z0-9_-]{20,100})$/.exec((window.location && window.location.hash) || '');
  if (link) { if (window.history && window.history.replaceState) window.history.replaceState(null, '', window.location.pathname); await resetScreen(link[1]); return; }
  if (!session.admin) { authScreen({ setup: !!session.setup_available, tokenMissing: !!session.setup_token_missing }); return; }
  state.admin = session.admin;
  try { state.data = await call('/bootstrap'); } catch (e) { if (e instanceof CallError && e.status === 503) { notReady(); return; } authScreen({ setup: false }); return; }
  draw();
}

state.onUnauthorized = () => { state.admin = null; authScreen({ setup: false }); };
export const ready = start();
export { state };
