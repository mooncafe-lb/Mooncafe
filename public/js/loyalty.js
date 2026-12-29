import { h, clear } from './h.js';
import { api, ApiError } from './api.js';
import { createI18n } from './i18n.js';
import { googleWalletButton } from './walletButton.js';

function safeStorage() {
  try { const s = window.localStorage; s.setItem('mc_probe', '1'); s.removeItem('mc_probe'); return s; } catch (_) { return { getItem: () => null, setItem: () => {} }; }
}
const storage = safeStorage();
const i18n = createI18n(storage.getItem('mc_lang') || 'ar');
const t = (k, v) => i18n.t(k, v);
const root = document.getElementById('app');
const TOKEN = /[A-Za-z0-9_-]{43}/;
// the link inside the Google Wallet card looks like /loyalty#w=<key>: that key can only VIEW the points (never redeem). The part after # never reaches the server.
const fromCard = (() => { const m = /[#&]w=([A-Za-z0-9_.-]{20,120})/.exec((window.location && window.location.hash) || ''); if (m) { try { storage.setItem('mc_wallet_key', m[1]); if (window.history && window.history.replaceState) window.history.replaceState(null, '', window.location.pathname); } catch (_) { /* storage may be blocked */ } } return m ? m[1] : ''; })();
const state = { walletKey: fromCard || storage.getItem('mc_wallet_key') || '', walletGoogle: false, token: storage.getItem('mc_order_token') || '', data: null, loading: true, notFound: false, error: '', pendingReward: null, newCode: null, badLink: false };

function applyLang() {
  document.documentElement.lang = i18n.lang; document.documentElement.dir = i18n.dir; storage.setItem('mc_lang', i18n.lang);
  document.title = `${t('my_points')} | Moon Cafe`;
}
async function applyBranding() {
  try {
    const s = await api('/api/store'); const style = document.documentElement.style; const b = s.branding;
    style.setProperty('--primary', b.primary_color); style.setProperty('--bg', b.page_background); style.setProperty('--surface', b.surface_color);
    style.setProperty('--on-dark', b.text_on_dark); style.setProperty('--on-primary', b.text_on_primary);
    state.walletGoogle = !!(s.wallet && s.wallet.google); state.whatsapp = s.whatsapp_number || '';
    i18n.setCurrency({ ar: s.content.currency_ar, en: s.content.currency_en }); i18n.setOverrides(s.content.overrides); render();
  } catch (_) { /* the default colours are the brand colours already */ }
}

const when = (a) => (a ? `${a.date}  ${a.time[i18n.lang]}` : '');
const name = (o) => (i18n.lang === 'ar' ? o.name_ar : o.name_en);
const rname = (r) => (i18n.lang === 'ar' ? r.name_ar : r.name_en);

function historyText(h0) {
  if (h0.type === 'earn') return h0.order_number ? t('loy_earn', { n: h0.order_number }) : t('loy_earn_plain');
  if (h0.type === 'redeem') return t('loy_redeem_row', { name: h0.reward ? rname(h0.reward) : '' });
  if (h0.type === 'refund') return t('loy_refund', { name: h0.reward ? rname(h0.reward) : '' });
  return t('loy_adjust');
}
const errorText = (e) => {
  const code = e instanceof ApiError && e.body && e.body.error;
  if (code === 'phone_not_verified') return t('loy_err_unverified');
  if (code === 'insufficient_points') return t('loy_err_insufficient');
  if (code === 'loyalty_disabled') return t('loy_err_disabled');
  return t('loy_err_generic');
};

function pasteBox() {
  const input = h('input', { class: 'input', type: 'text', id: 'loy-link', placeholder: t('loy_paste'), dir: 'ltr', autocomplete: 'off' });
  return h('section', { class: 'card-t loy-paste', id: 'loy-paste' }, h('p', { style: { margin: 0 } }, t('loy_need_order')), input,
    state.badLink ? h('div', { class: 'err' }, t('loy_bad_link')) : null,
    h('button', { class: 'btn', type: 'button', id: 'loy-show', onClick: () => {
      const m = TOKEN.exec(input.value || '');
      if (!m) { state.badLink = true; render(); return; }
      state.badLink = false; state.token = m[0]; storage.setItem('mc_order_token', m[0]); load();
    } }, t('loy_show')));
}

async function redeem(reward) {
  state.error = '';
  try {
    state.newCode = await api('/api/loyalty/redeem', { method: 'POST', body: { token: state.token, reward_id: reward.id } });
    state.pendingReward = null; await load(false);
  } catch (e) { state.error = errorText(e); state.pendingReward = null; render(); }
}

function view(d) {
  const mine = d.redemptions || [];
  return [
    h('section', { class: 'card-t loy-balance' },
      h('div', { class: 'trk-word' }, t('loy_balance')), h('div', { class: 'loy-number', id: 'loy-balance' }, String(d.balance)), h('div', { class: 'loy-unit' }, t('loy_points')),
      h('div', null, h('span', { class: `loy-badge${d.verified ? ' ok' : ''}`, id: 'loy-verified' }, d.verified ? t('loy_verified') : t('loy_unverified'))),
      h('p', { class: 'loy-note', id: 'loy-rate' }, t('loy_rate', { amount: i18n.money(d.rate.per_lbp), points: d.rate.earn_points })),
      h('p', { class: 'loy-note' }, t('loy_how')),
      h('p', { class: 'loy-note' }, `${t('loy_account')}: `, h('span', { dir: 'ltr', style: { unicodeBidi: 'isolate' } }, d.phone_masked))),     // the number keeps its own left-to-right order inside Arabic text
    state.newCode ? h('section', { class: 'card-t loy-code', id: 'loy-code' }, h('div', null, t('loy_code_title')), h('b', null, state.newCode.code), h('div', { class: 'loy-note' }, rname(state.newCode.reward))) : null,
    state.error ? h('div', { class: 'card-t err', id: 'loy-error', role: 'alert' }, state.error) : null,
    h('section', { class: 'card-t', id: 'loy-rewards' }, h('h3', { style: { marginTop: 0 } }, t('loy_rewards')),
      d.can_redeem === false ? h('p', { class: 'loy-note', id: 'loy-view-only' }, t('loy_view_only')) : null,
      d.rewards.length ? d.rewards.map((r) => h('div', { class: 'loy-reward', dataset: { reward: r.id } },
        h('div', null, h('b', null, name(r)), h('small', null, r.affordable ? t('loy_cost', { n: r.points_cost }) : `${t('loy_cost', { n: r.points_cost })} · ${t('loy_need_more', { n: r.points_cost - d.balance })}`)),
        d.can_redeem === false ? null : state.pendingReward === r.id
          ? h('div', { class: 'chips' }, h('button', { class: 'btn small', type: 'button', dataset: { act: 'confirm' }, onClick: () => redeem(r) }, t('loy_confirm')), h('button', { class: 'btn small ghost', type: 'button', onClick: () => { state.pendingReward = null; render(); } }, t('loy_cancel')))
          : h('button', { class: 'btn small', type: 'button', dataset: { act: 'redeem' }, disabled: !r.affordable, onClick: () => { state.error = ''; state.pendingReward = r.id; render(); } }, t('loy_redeem')))) : h('p', { class: 'loy-note' }, t('loy_none'))),
    mine.length ? h('section', { class: 'card-t', id: 'loy-redemptions' }, h('h3', { style: { marginTop: 0 } }, t('loy_my_redemptions')),
      mine.map((r) => h('div', { class: 'loy-row' }, h('div', null, h('b', { dir: 'ltr' }, r.code), h('small', null, `${rname(r.reward)} · ${t(`loy_status_${r.status}`)}`)), h('small', { dir: 'ltr' }, when(r.at))))) : null,
    state.walletGoogle && state.token && d.can_redeem !== false ? h('section', { class: 'card-t' }, googleWalletButton({ api, t, getToken: () => state.token, onError: (m) => { state.error = m; render(); } })) : null,
    // optional subscription to offers: it only opens a WhatsApp chat with the word typed in. NOTHING is recorded by this page or by tapping the link.
    state.whatsapp ? h('section', { class: 'card-t', id: 'loy-offers' }, h('h3', null, t('loy_offers_title')), h('p', { class: 'loy-note' }, t('loy_offers_text')), h('a', { class: 'btn', id: 'loy-offers-link', href: `https://wa.me/${state.whatsapp}?text=${encodeURIComponent(t('loy_offers_word'))}`, target: '_blank', rel: 'noopener noreferrer' }, t('loy_offers_btn'))) : null,
    h('section', { class: 'card-t', id: 'loy-history' }, h('h3', { style: { marginTop: 0 } }, t('loy_history')),
      d.history.length ? d.history.map((x) => h('div', { class: 'loy-row' }, h('div', null, h('b', null, historyText(x)), h('small', { dir: 'ltr' }, when(x.at))),
        h('span', { class: `loy-pts ${x.points > 0 ? 'plus' : 'minus'}` }, `${x.points > 0 ? '+' : ''}${x.points}`))) : h('p', { class: 'loy-note' }, t('loy_none'))),
  ];
}

function render() {
  applyLang();
  const d = state.data;
  clear(root, h('div', { class: 'trk' },
    h('div', { class: 'trk-top' }, h('div', { class: 'logo-plate' }, h('img', { src: '/assets/moon-cafe-logo.png', alt: 'Moon Cafe' })),
      h('button', { class: 'lang', type: 'button', lang: i18n.lang === 'ar' ? 'en' : 'ar', dir: i18n.lang === 'ar' ? 'ltr' : 'rtl', onClick: () => { i18n.setLang(i18n.lang === 'ar' ? 'en' : 'ar'); render(); } }, t('lang_toggle'))),
    h('h2', { style: { textAlign: 'center', margin: '4px 0' } }, `★ ${t('loy_title')}`),
    state.loading ? h('div', { class: 'spinner', role: 'status' })
      : ((!state.token && !state.walletKey) || state.notFound) ? pasteBox()
        : d && d.enabled === false ? h('section', { class: 'card-t state', id: 'loy-off' }, t('loy_off'))
          : d ? view(d) : h('p', { class: 'err' }, t('loy_err_generic')),
    h('div', { style: { textAlign: 'center', marginTop: '14px' } }, h('a', { class: 'btn small ghost', href: '/' }, t('loy_back')))));
}

export async function load(showSpinner = true) {
  if (!state.token && !state.walletKey) { state.loading = false; render(); return; }
  if (showSpinner) { state.loading = true; render(); }
  try { state.data = await api('/api/loyalty/me', { method: 'POST', body: state.token ? { token: state.token } : { wallet_key: state.walletKey } }); state.notFound = false; }
  catch (e) { if (e instanceof ApiError && e.status === 404) { state.notFound = true; state.data = null; if (state.token) state.badLink = true; } else state.error = t('loy_err_generic'); }
  state.loading = false; render();
}

applyLang(); render();
export const ready = Promise.all([load(), applyBranding()]);
export { state, i18n };
