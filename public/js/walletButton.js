import { h } from './h.js';

// "Add to Google Wallet". The picture must be Google's official button (see WALLET_SETUP.md: put it in /assets/wallet/).
// Until that file exists the button shows plain text, so the feature works either way.
const OFFICIAL_IMAGE = '/assets/wallet/add-to-google-wallet.svg';
const LABEL = 'Add to Google Wallet';

export function googleWalletButton({ api, t, getToken, onError }) {
  let busy = false;
  const note = h('p', { class: 'loy-note wallet-note' }, t('loy_wallet_note'));
  const btn = h('button', { class: 'wallet-btn', id: 'wallet-google', type: 'button', dir: 'ltr', 'aria-label': LABEL, onClick: async () => {
    if (busy) return;
    busy = true; btn.disabled = true;
    try {
      const res = await api('/api/wallet/google', { method: 'POST', body: { token: getToken() } });
      window.location.href = res.url;                                   // Google's own "save this card" page
    } catch (_) { onError(t('loy_wallet_error')); } finally { busy = false; btn.disabled = false; }
  } });
  const img = h('img', { class: 'wallet-img', src: OFFICIAL_IMAGE, alt: LABEL, height: '48' });
  img.addEventListener('error', () => { btn.classList.add('wallet-fallback'); btn.textContent = `＋ ${LABEL}`; });     // the official picture is not installed yet
  btn.appendChild(img);
  return h('div', { class: 'wallet-box', id: 'wallet-box' }, btn, note);
}
