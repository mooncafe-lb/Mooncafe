import { h, clear, t, call, toast, errorText, fields, sheet, closeSheet, state, has } from './core.js';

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

export function renderLoyalty(container) {
  const ready = !!(state.data.features && state.data.features.loyalty);
  clear(container, h('h2', null, t('tab_loyalty')),
    ready ? null : h('div', { class: 'notice info', id: 'loy-not-ready' }, t('loy_not_ready')),
    has('settings.manage') ? settingsBox() : null,
    ready ? searchBox() : null, ready ? pendingBox() : null);
}
