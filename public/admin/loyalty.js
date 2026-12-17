import { h, clear, t, call, toast, errorText, fields, sheet, closeSheet, state, has, imagePicker, imageProblem } from './core.js';

const stampText = (a) => (a ? `${a.date} ${state.lang === 'ar' ? a.time.ar : a.time.en}` : '');
const rname = (r) => (state.lang === 'ar' ? r.reward_name_ar : r.reward_name_en) || r.reward_name_en || r.reward_name_ar || '';

// ---------------------------------------------------------------- the rules (Super Admin only)
function settingsBox() {
  const cfg = (state.data.settings && state.data.settings.loyalty) || { enabled: false, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [] };
  const enabled = fields.bool(t('loy_enabled'), cfg.enabled);
  const earn = fields.number(t('loy_earn_points'), cfg.earn_points, { min: 1 });
  const per = fields.number(t('loy_per_lbp'), cfg.per_lbp, { min: 1000, hint: t('loy_per_hint') });
  const verified = fields.bool(t('loy_require_verified'), cfg.require_verified_phone);
  const rewards = (cfg.rewards || []).map((r) => ({ ...r }));
  const list = h('div', { id: 'loy-reward-list' }); const msg = h('div', { class: 'err', role: 'alert' });
  const input = (value, set, o = {}) => { const i = h('input', { class: 'input', type: o.type || 'text', value: value == null ? '' : String(value), maxlength: o.max, placeholder: o.placeholder, 'aria-label': o.label, dir: o.dir }); i.addEventListener('input', () => set(o.type === 'number' ? Number(i.value) : i.value)); return i; };
  function draw() {
    clear(list, rewards.length ? rewards.map((r, i) => h('div', { class: 'box reward-row', dataset: { reward: r.id } },
      h('div', { class: 'grid2' }, input(r.name_ar, (v) => { r.name_ar = v; }, { max: 100, placeholder: t('loy_reward_ar'), label: t('loy_reward_ar') }), input(r.name_en, (v) => { r.name_en = v; }, { max: 100, placeholder: t('loy_reward_en'), label: t('loy_reward_en'), dir: 'ltr' })),
      h('div', { class: 'row' }, input(r.points_cost, (v) => { r.points_cost = v; }, { type: 'number', placeholder: t('loy_reward_cost'), label: t('loy_reward_cost') }),
        h('label', { class: 'check' }, (() => { const c = h('input', { type: 'checkbox', checked: !!r.active }); c.addEventListener('change', () => { r.active = c.checked; }); return c; })(), h('span', null, t('loy_reward_active'))),
        h('button', { class: 'link', type: 'button', dataset: { act: 'remove-reward' }, onClick: () => { rewards.splice(i, 1); draw(); } }, t('loy_remove'))))) : h('p', { class: 'hint' }, t('loy_no_rewards')));
  }
  draw();
  const save = async () => {
    msg.textContent = '';
    if (!per.get() || !earn.get()) { msg.textContent = t('err_validation'); return; }
    if (rewards.some((r) => !String(r.name_ar).trim() || !String(r.name_en).trim() || !(Number(r.points_cost) >= 1))) { msg.textContent = t('loy_err_reward'); return; }
    try {
      const body = { enabled: enabled.get(), earn_points: earn.get(), per_lbp: per.get(), require_verified_phone: verified.get(), rewards: rewards.map((r) => ({ id: r.id, name_ar: String(r.name_ar).trim(), name_en: String(r.name_en).trim(), points_cost: Number(r.points_cost), active: !!r.active })) };
      const res = await call('/settings/loyalty', { method: 'PUT', body });
      state.data.settings.loyalty = res.value; toast(t('saved'));
    } catch (e) { msg.textContent = errorText(e); }
  };
  return h('section', { class: 'box', id: 'loy-settings' }, h('h3', null, t('loy_rules')), enabled.el, earn.el, per.el, verified.el,
    h('h4', null, t('loy_rewards')), list,
    h('button', { class: 'btn ghost small', type: 'button', dataset: { act: 'add-reward' }, onClick: () => { rewards.push({ id: `r${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`, name_ar: '', name_en: '', points_cost: 10, active: true }); draw(); } }, t('loy_add_reward')),
    msg, h('button', { class: 'btn', type: 'button', dataset: { act: 'save-loyalty' }, onClick: save }, t('save')));
}

// ---------------------------------------------------------------- one customer
async function openAccount(id, refresh) {
  let data;
  try { data = await call(`/loyalty/accounts/${id}`); } catch (e) { toast(errorText(e), true); return; }
  const { account, history, redemptions } = data;
  const canManage = has('loyalty.manage');
  sheet(account.phone, (body) => {
    const points = fields.number(t('loy_points_amount'), null, { min: 1 }); const reason = fields.text(t('loy_reason'), '', { max: 200 }); const msg = h('div', { class: 'err', role: 'alert' });
    const act = (fn) => async () => { msg.textContent = ''; try { await fn(); toast(t('saved')); closeSheet(); await openAccount(id, refresh); if (refresh) refresh(); } catch (e) { msg.textContent = errorText(e); } };
    const change = (sign) => act(async () => {
      const n = points.get();
      if (!n || n < 1 || !Number.isInteger(n)) throw Object.assign(new Error('points'), { status: 400, body: { error: 'validation' } });
      if (reason.get().trim().length < 3) throw Object.assign(new Error('reason'), { status: 400, body: { error: 'reason_required' } });
      await call(`/loyalty/accounts/${id}/adjust`, { method: 'POST', body: { points: sign * n, reason: reason.get().trim() } });
    });
    body.appendChild(h('div', null,
      h('p', null, h('b', null, account.name || '—'), ' · ', h('span', { dir: 'ltr' }, account.phone)),
      h('div', { class: 'sum' }, h('div', { class: 'row big' }, h('span', null, t('loy_balance')), h('span', { id: 'acc-balance' }, String(account.balance))), h('div', { class: 'row' }, h('span', null, t('loy_lifetime')), h('span', null, String(account.lifetime)))),
      h('p', { id: 'acc-verified' }, account.verified ? `${t('loy_verified_badge')} (${stampText(account.verified_at)})` : t('loy_unverified_badge'),
        !account.verified && canManage ? h('button', { class: 'btn small', type: 'button', dataset: { act: 'verify' }, style: { marginInlineStart: '8px' }, onClick: act(() => call(`/loyalty/accounts/${id}/verify`, { method: 'POST' })) }, t('loy_verify')) : null),
      canManage ? h('div', { class: 'box', id: 'acc-adjust' }, h('h4', null, t('loy_adjust_title')), points.el, reason.el, msg,
        h('div', { class: 'chips' }, h('button', { class: 'btn small', type: 'button', dataset: { act: 'add' }, onClick: change(1) }, t('loy_add_points')), h('button', { class: 'btn small ghost', type: 'button', dataset: { act: 'deduct' }, onClick: change(-1) }, t('loy_deduct_points')))) : null,
      redemptions.length ? h('div', null, h('h4', null, t('loy_my_redemptions')), redemptions.map((r) => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, r.code), h('small', { class: 'hint' }, ` ${rname(r)} · ${t('loy_cost', { n: r.points_cost })} · ${t(`loy_status_${r.status}`)}${r.handled_name ? ` · ${r.handled_name}` : ''}`))))) : null,
      h('h4', null, t('loy_history')),
      h('ol', { class: 'log', id: 'acc-history' }, history.length ? history.map((x) => h('li', { class: `log-row tx-${x.type}` },
        h('time', null, stampText(x.at)), h('b', { dir: 'ltr' }, ` ${x.points > 0 ? '+' : ''}${x.points} `), h('span', null, `(${t(`loy_type_${x.type}`)}${x.order_number ? ` #${x.order_number}` : ''}) → ${x.balance_after}`),
        x.reason ? h('small', { class: 'hint' }, ` — ${x.reason}`) : null, x.actor_name ? h('small', { class: 'hint' }, ` · ${x.actor_name}`) : null)) : h('li', { class: 'hint' }, t('empty')))));
  });
}

// ---------------------------------------------------------------- search + pending rewards
function searchBox() {
  const q = h('input', { class: 'input', type: 'search', id: 'loy-search', placeholder: t('loy_search_ph'), 'aria-label': t('loy_search_ph'), dir: 'ltr' });
  const out = h('div', { id: 'loy-results' }); const msg = h('div', { class: 'err', role: 'alert' });
  const run = async () => {
    msg.textContent = ''; const term = q.value.trim(); if (!term) { clear(out); return; }
    try {
      const { accounts } = await call(`/loyalty/accounts?q=${encodeURIComponent(term)}`);
      clear(out, accounts.length ? accounts.map((a) => h('button', { class: 'list-row', type: 'button', dataset: { account: String(a.id) }, onClick: () => openAccount(a.id, refreshPending) },
        h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, a.phone), h('small', { class: 'hint' }, ` ${a.name || ''}`)), h('div', null, h('b', null, String(a.balance)), h('small', { class: 'hint' }, a.verified ? ' ✓' : ''))))
        : [h('p', { class: 'hint' }, t('loy_no_results')), has('loyalty.manage') && /\d{6,}/.test(term) ? h('button', { class: 'btn small', type: 'button', dataset: { act: 'create-account' }, onClick: async () => {
          try { const r = await call('/loyalty/accounts', { method: 'POST', body: { phone: term } }); openAccount(r.id, refreshPending); } catch (e) { msg.textContent = errorText(e); }
        } }, t('loy_create_account')) : null]);
    } catch (e) { msg.textContent = errorText(e); }
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  return h('section', { class: 'box', id: 'loy-lookup' }, h('h3', null, t('loy_customers')), h('div', { class: 'row' }, h('div', { class: 'grow' }, q), h('button', { class: 'btn small', type: 'button', id: 'loy-search-go', onClick: run }, t('loy_search'))), msg, out);
}

let refreshPending = () => {};
function pendingBox() {
  const box = h('div', { id: 'loy-pending' });
  async function load() {
    try {
      const { redemptions } = await call('/loyalty/redemptions');
      const act = (id, action) => async () => { try { await call(`/loyalty/redemptions/${id}/${action}`, { method: 'POST' }); toast(t('saved')); await load(); } catch (e) { toast(errorText(e), true); await load(); } };
      clear(box, redemptions.length ? redemptions.map((r) => h('div', { class: 'list-row', dataset: { redemption: String(r.id) } },
        h('div', { class: 'grow' }, h('b', { dir: 'ltr' }, r.code), h('small', { class: 'hint' }, ` ${rname(r)} · ${t('loy_cost', { n: r.points_cost })}`), h('small', { class: 'hint', dir: 'ltr' }, ` ${r.phone}${r.name ? ` · ${r.name}` : ''} ${r.verified ? '✓' : `(${t('loy_unverified_badge')})`}`)),
        has('loyalty.manage') ? h('div', { class: 'chips' }, h('button', { class: 'btn small', type: 'button', dataset: { act: 'fulfill' }, onClick: act(r.id, 'fulfill') }, t('loy_fulfill')), h('button', { class: 'btn small ghost', type: 'button', dataset: { act: 'cancel-redemption' }, onClick: act(r.id, 'cancel') }, t('loy_cancel_red'))) : null))
        : h('p', { class: 'hint' }, t('loy_no_pending')));
    } catch (e) { clear(box, h('p', { class: 'err' }, errorText(e))); }
  }
  refreshPending = load; load();
  return h('section', { class: 'box' }, h('h3', null, t('loy_pending')), box);
}

// ---------------------------------------------------------------- Google Wallet card (Super Admin only)
function walletBox() {
  const cfg = (state.data.settings && state.data.settings.wallet) || {};
  const enabled = fields.bool(t('wal_enable'), cfg.google_enabled);
  const nameEn = fields.text(t('wal_name_en'), cfg.program_name_en, { max: 40, dir: 'ltr' }); const nameAr = fields.text(t('wal_name_ar'), cfg.program_name_ar, { max: 40 });
  const color = fields.color(t('wal_color'), cfg.background_color || '#FFC000');
  const logo = imagePicker(t('wal_logo'), cfg.logo_image_id || null, { kind: 'logo' });
  const site = fields.text(t('wal_site'), cfg.site_url, { max: 200, dir: 'ltr' });
  const lat = fields.number(t('wal_lat'), cfg.latitude, { step: 'any' }); const lng = fields.number(t('wal_lng'), cfg.longitude, { step: 'any' });
  const nearby = fields.bool(t('wal_nearby'), cfg.nearby_enabled); const showName = fields.bool(t('wal_show_name'), cfg.show_name);
  const msg = h('div', { class: 'err', role: 'alert' });
  const statusEl = h('div', { id: 'wal-status', class: 'box' });
  // The answer to the three action buttons appears RIGHT UNDER them (the box is long: a message at the top would never be seen on a phone).
  const result = h('div', { class: 'wal-result', id: 'wal-info', role: 'status', 'aria-live': 'polite', style: { display: 'none' } });
  function show(kind, title, lines = []) {
    result.className = `wal-result ${kind}`; result.style.display = '';
    clear(result, h('b', { class: 'wal-result-title' }, title), lines.filter(Boolean).map((l) => h('div', { class: 'wal-result-line' }, l)));
    if (result.scrollIntoView) result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  const detail = (r) => [r.http_status ? `HTTP ${r.http_status}` : '', r.google_message || r.message || ''].filter(Boolean).join(' — ');
  // what went wrong when OUR server (not Google) did not answer properly: the real HTTP status and message, never a vague sentence
  function failureLines(e) {
    const status = e && e.status; const body = (e && e.body) || {};
    if (!status) return [t('wal_net_error')];
    if (status === 401) return [t('wal_session'), 'HTTP 401'];
    if (status === 403) return [t('wal_forbidden'), 'HTTP 403'];
    return [`HTTP ${status}${body.error ? ` — ${body.error}` : ''}`, body.message || ''];
  }
  const actionButtons = [];
  const action = (name, label, working, fn, cls = 'btn small ghost') => {
    const b = h('button', { class: cls, type: 'button', dataset: { act: name }, onClick: async () => {
      actionButtons.forEach((x) => { x.disabled = true; }); show('busy', working);
      try { await fn(); } catch (e) { console.error(`[wallet] ${name} failed:`, e); show('bad', t('wal_action_failed'), failureLines(e)); }
      finally { actionButtons.forEach((x) => { x.disabled = false; }); await loadStatus(); }
    } }, label);
    actionButtons.push(b); return b;
  };

  async function loadStatus() {
    try {
      const s = await call('/wallet/status');
      const p = s.credentials.problem; const reason = s.available && s.available.reason;
      clear(statusEl, h('h4', null, t('wal_status')),
        h('ul', { class: 'wal-list' },
          h('li', null, s.database.loyalty ? '✓ ' : '✗ ', s.database.loyalty ? (s.database.wallet ? t('wal_db_ok') : t('wal_db_missing')) : t('wal_loyalty_missing')),
          h('li', null, s.credentials.configured ? '✓ ' : '✗ ', s.credentials.configured ? t('wal_creds_ok') : `${t('wal_creds_missing')}${p ? `: ${t('wal_problems')[p] || p}` : ''}`),
          s.credentials.service_account_email ? h('li', { dir: 'ltr' }, `${t('wal_account')}: ${s.credentials.service_account_email}`) : null,
          s.credentials.class_id ? h('li', { dir: 'ltr' }, `${t('wal_class')}: ${s.credentials.class_id}`) : null,
          s.passes ? h('li', null, t('wal_passes', s.passes)) : null,
          h('li', { id: 'wal-available' }, s.available.ok ? t('wal_available') : `${t('wal_unavailable')}${reason ? ` (${t('wal_reasons')[reason] || reason})` : ''}`),
          s.recent_error ? h('li', { class: 'err' }, `${t('wal_last_error')}: ${s.recent_error}`) : null));
    } catch (e) { clear(statusEl, h('p', { class: 'err' }, errorText(e))); }
  }
  const save = async () => {
    msg.textContent = '';
    try {
    const problem = imageProblem(logo); if (problem) { msg.textContent = problem; return; }
    const la = lat.get(); const lo = lng.get();
    if (la === null || lo === null || la < -90 || la > 90 || lo < -180 || lo > 180) { msg.textContent = t('wal_err_coords'); return; }
    const body = { google_enabled: enabled.get(), program_name_en: nameEn.get().trim(), program_name_ar: nameAr.get().trim(), background_color: color.get().toUpperCase(), logo_image_id: logo.get(), site_url: site.get().trim().replace(/\/+$/, ''), latitude: la, longitude: lo, nearby_enabled: nearby.get(), show_name: showName.get() };
    const res = await call('/settings/wallet', { method: 'PUT', body }); state.data.settings.wallet = res.value; toast(t('saved'));
    } catch (e) { msg.textContent = errorText(e); } finally { await loadStatus(); }
  };
  loadStatus();
  return h('section', { class: 'box', id: 'wal-settings' }, h('h3', null, t('wal_title')), statusEl,
    enabled.el, nameEn.el, nameAr.el, color.el, logo.el, site.el, h('div', { class: 'grid2' }, lat.el, lng.el), nearby.el, h('p', { class: 'hint' }, t('wal_nearby_hint')), showName.el, msg,
    h('button', { class: 'btn', type: 'button', dataset: { act: 'wal-save' }, onClick: save }, t('wal_save')),
    h('div', { class: 'chips', style: { marginTop: '10px' } },
      action('wal-check', t('wal_check'), t('wal_check_working'), async () => {
        const r = await call('/wallet/check', { method: 'POST' });
        const steps = r.steps ? [r.steps.key ? '✓' : '✗', t('wal_step_key'), ' · ', r.steps.issuer === null ? '–' : r.steps.issuer ? '✓' : '✗', t('wal_step_issuer'), ' · ', r.steps.class === null ? '–' : r.steps.class ? '✓' : '○', t('wal_step_class')].join(' ').replace(/ · /g, ' · ') : '';
        if (r.ok) show('ok', t('wal_connected'), [t('wal_checks')[r.state] || r.state, steps]);
        else show('bad', t('wal_not_connected'), [t('wal_checks')[r.state] || r.message || r.state, r.problem ? (t('wal_problems')[r.problem] || r.problem) : '', detail(r), steps]);
      }),
      action('wal-sync', t('wal_sync_class'), t('wal_sync_working'), async () => {
        const r = await call('/wallet/sync-class', { method: 'POST' });
        if (r.ok) show('ok', t('wal_synced'), [r.result === 'created' ? t('wal_class_created') : t('wal_class_updated')]);
        else show('bad', t('wal_sync_failed'), [r.error === 'not_configured' ? t('wal_checks').no_credentials : '', detail(r)]);
      }),
      action('wal-refresh', t('wal_refresh_all'), t('wal_refresh_working'), async () => { await call('/wallet/refresh-all', { method: 'POST' }); show('ok', t('wal_refreshed')); })),
    result);
}

export function renderLoyalty(container) {
  const ready = !!(state.data.features && state.data.features.loyalty);
  clear(container, h('h2', null, t('tab_loyalty')),
    ready ? null : h('div', { class: 'notice info', id: 'loy-not-ready' }, t('loy_not_ready')),
    has('settings.manage') ? settingsBox() : null,
    has('settings.manage') ? walletBox() : null,
    ready ? searchBox() : null, ready ? pendingBox() : null);
}
