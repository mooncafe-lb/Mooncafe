// Marketing (PHASE 1 - SIMULATION ONLY): customer directory, segments, campaigns, consent, settings, audit.
// Nothing on this page can send a real message: it only talks to our own dashboard API, which has no connection to WhatsApp or Meta.
import { h, clear, t, call, toast, errorText, fields, sheet, closeSheet, state, has, confirmDialog } from './core.js';

const SEGMENTS = ['all', 'new', 'returning', 'frequent', 'inactive', 'loyalty', 'opted_in'];
const when = (s) => { if (!s) return '—'; const time = s.time ? (state.lang === 'ar' ? s.time.ar : s.time.en) : (state.lang === 'ar' ? s.time_ar : s.time_en); return `${s.date} ${time}`; };
const lbp = (n) => `${Number(n || 0).toLocaleString('en-US')} LBP`;
const banner = () => h('div', { class: 'notice sim', role: 'status', dataset: { sim: 'true' } }, h('b', null, t('mk_sim_title')), ' ', t('mk_sim_text'));
const badge = (c) => h('span', { class: `mk-badge ${c}` }, t('mk_consent')[c] || c);
const segmentOptions = () => SEGMENTS.map((s) => ({ value: s, label: t('mk_segments')[s] }));
let sub = 'customers'; let presetSegment = 'all';

export function renderMarketing(container) {
  const ready = !!(state.data.features && state.data.features.marketing);
  const subs = [['customers', true], ['segments', true], ['campaigns', true], ['consent', has('marketing.optout')], ['settings', has('marketing.manage')], ['audit', has('marketing.manage')]].filter((x) => x[1]).map((x) => x[0]);
  if (!subs.includes(sub)) sub = 'customers';
  const pane = h('div', { id: 'mk-pane' });
  const nav = h('div', { class: 'chips', id: 'mk-nav' }, subs.map((k) => h('button', { class: `btn small${k === sub ? '' : ' ghost'}`, type: 'button', dataset: { sub: k }, onClick: () => { sub = k; renderMarketing(container); } }, t(`mk_sub_${k}`))));
  clear(container, h('h2', null, t('tab_marketing')), banner(), ready ? null : h('div', { class: 'notice info', id: 'mk-not-ready' }, t('mk_not_ready')), ready ? nav : null, ready ? pane : null);
  if (!ready) return;
  const panes = { customers: customersPane, segments: segmentsPane, campaigns: campaignsPane, consent: consentPane, settings: settingsPane, audit: auditPane };
  clear(pane, h('p', { class: 'hint' }, t('mk_loading')));
  panes[sub](pane, () => renderMarketing(container)).catch((e) => clear(pane, h('div', { class: 'err', role: 'alert' }, errorText(e))));
}

// ---------------------------------------------------------------- customers (read-only directory)
async function customersPane(pane) {
  const q = fields.text(t('mk_search'), '', { max: 60, placeholder: t('mk_search_hint') }); const seg = fields.select(t('mk_segment'), presetSegment, segmentOptions());
  const list = h('div', { id: 'mk-list' }); const meta = h('p', { class: 'hint', id: 'mk-total' }); let page = 1;
  async function load() {
    clear(list, h('p', { class: 'hint' }, t('mk_loading')));
    try {
      const r = await call('/marketing/customers/list', { method: 'POST', body: { q: q.get().trim(), segment: seg.get(), page } });
      presetSegment = seg.get(); meta.textContent = t('mk_total', { n: r.total });
      clear(list, r.customers.length ? r.customers.map((c) => h('button', { class: 'mk-row', type: 'button', dataset: { ref: c.ref }, onClick: () => openCard(c.ref, load) },
        h('div', { class: 'mk-row-main' }, h('b', null, c.name || t('mk_unnamed')), h('span', { class: 'mk-phone', dir: 'ltr' }, c.phone_masked)),
        h('div', { class: 'mk-row-sub' }, badge(c.consent_state), h('span', null, `${t('mk_orders')}: ${c.orders_completed}`), h('span', null, lbp(c.spend_lbp)), h('span', null, `${t('mk_points')}: ${c.points_balance}`), h('span', null, `${t('mk_last_order')}: ${when(c.last_order_at)}`)))) : h('p', { class: 'hint' }, t('mk_none')),
        r.total > r.page * r.page_size ? h('button', { class: 'btn small ghost', type: 'button', onClick: () => { page += 1; load(); } }, t('mk_more')) : null,
        page > 1 ? h('button', { class: 'btn small ghost', type: 'button', onClick: () => { page -= 1; load(); } }, t('mk_prev')) : null);
    } catch (e) { clear(list, h('div', { class: 'err', role: 'alert' }, errorText(e))); }
  }
  clear(pane, h('div', { class: 'box' }, q.el, seg.el, h('button', { class: 'btn small', type: 'button', id: 'mk-search-btn', onClick: () => { page = 1; load(); } }, t('mk_search_btn'))), meta, list);
  await load();
}

async function openCard(ref, reload) {
  let c;
  try { c = await call(`/marketing/customers/${ref}`); } catch (e) { toast(errorText(e), true); return; }
  sheet(c.name || t('mk_unnamed'), (body) => {
    const msg = h('div', { class: 'err', role: 'alert' });
    const act = (fn) => async () => { msg.textContent = ''; try { await fn(); closeSheet(); if (reload) reload(); openCard(ref, reload); } catch (e) { msg.textContent = errorText(e); } };
    body.appendChild(h('div', { class: 'box', id: 'mk-card' },
      h('div', { class: 'mk-phone big', dir: 'ltr', id: 'mk-card-phone' }, c.phone),                              // the ONLY place a full number is shown
      h('p', null, badge(c.consent_state), ' ', c.marketing_eligible ? t('mk_eligible') : t('mk_not_eligible')),
      h('div', { class: 'sum' }, h('div', null, `${t('mk_orders')}: ${c.orders_completed} / ${c.orders_placed}`), h('div', null, `${t('mk_spend')}: ${lbp(c.spend_lbp)}`),
        h('div', null, `${t('mk_first_order')}: ${when(c.first_order_at)}`), h('div', null, `${t('mk_last_order')}: ${when(c.last_order_at)}`),
        h('div', null, `${t('mk_points')}: ${c.points_balance}`))));
    body.appendChild(h('div', { class: 'box' }, h('h4', null, t('mk_history')), c.orders.length ? c.orders.map((o) => h('div', { class: 'list-row' }, h('span', null, `${o.number ? `#${o.number}` : o.code} · ${when(o.at)}`), h('span', null, `${t('order_status')[o.status] || o.status} · ${lbp(o.total_lbp)}`))) : h('p', { class: 'hint' }, t('mk_none'))));
    body.appendChild(h('div', { class: 'box' }, h('h4', null, t('mk_consent_history')), c.consent_history.length ? c.consent_history.map((x) => h('div', { class: 'list-row' }, h('span', null, `${t('mk_consent')[x.action]} · ${when(x.at)}`), h('span', { class: 'hint' }, `${x.recorded_by}: ${x.evidence}`))) : h('p', { class: 'hint' }, t('mk_no_consent_yet'))));
    const actions = h('div', { class: 'box' }, msg);
    if (c.consent_state === 'opt_in' && has('marketing.optout')) actions.appendChild(h('button', { class: 'btn small danger', type: 'button', dataset: { act: 'opt-out' }, onClick: async () => { if (!confirmDialog(t('mk_confirm_optout'))) return; await act(() => call('/marketing/consents', { method: 'POST', body: { phone: c.phone, action: 'opt_out' } }))(); } }, t('mk_optout_now')));
    if (c.consent_state !== 'opt_in' && has('marketing.manage')) {
      const evidence = fields.area(t('mk_evidence'), '', { max: 500, rows: 3, hint: t('mk_evidence_hint') });
      actions.appendChild(h('p', { class: 'hint' }, t('mk_optin_help'))); actions.appendChild(evidence.el);
      actions.appendChild(h('button', { class: 'btn small', type: 'button', dataset: { act: 'opt-in' }, onClick: act(() => call('/marketing/consents', { method: 'POST', body: { phone: c.phone, action: 'opt_in', source: 'whatsapp_message', evidence: evidence.get().trim() } })) }, t('mk_optin_record')));
    }
    body.appendChild(actions);
  });
}

// ---------------------------------------------------------------- segments
async function segmentsPane(pane, again) {
  const r = await call('/marketing/segments');
  clear(pane, h('p', { class: 'hint' }, t('mk_segments_help')), r.segments.map((s) => h('div', { class: 'box mk-seg', dataset: { segment: s.segment } },
    h('b', null, t('mk_segments')[s.segment]), h('div', { class: 'sum' }, h('div', null, `${t('mk_in_segment')}: ${s.in_segment}`), h('div', null, `${t('mk_with_consent')}: ${s.consented}`), h('div', null, h('b', null, `${t('mk_eligible_now')}: ${s.eligible_now}`)),
      s.blocked_too_soon ? h('div', { class: 'hint' }, `${t('mk_too_soon')}: ${s.blocked_too_soon}`) : null),
    h('button', { class: 'btn small ghost', type: 'button', onClick: () => { presetSegment = s.segment; sub = 'customers'; again(); } }, t('mk_show_customers')))));
}

// ---------------------------------------------------------------- campaigns (simulated)
async function campaignsPane(pane, again) {
  const r = await call('/marketing/campaigns');
  clear(pane, has('marketing.manage') ? h('button', { class: 'btn', type: 'button', id: 'mk-new', onClick: () => openCampaign(null, again) }, t('mk_new_campaign')) : null,
    r.campaigns.length ? r.campaigns.map((c) => h('button', { class: 'mk-row', type: 'button', dataset: { campaign: String(c.id) }, onClick: () => openCampaign(c.id, again) },
      h('div', { class: 'mk-row-main' }, h('b', null, c.name), h('span', { class: `mk-badge st-${c.status}` }, t('mk_status')[c.status])),
      h('div', { class: 'mk-row-sub' }, h('span', null, t('mk_segments')[c.segment]), h('span', null, `${t('mk_sim_sent')}: ${c.counts.simulated_sent}`), h('span', null, `${t('mk_sim_failed')}: ${c.counts.simulated_failed}`), h('span', null, `${t('mk_skipped')}: ${c.counts.skipped}`), h('span', null, when(c.scheduled_at || c.created_at))))) : h('p', { class: 'hint' }, t('mk_no_campaigns')));
}

async function openCampaign(id, again) {
  let c = null;
  if (id) { try { c = await call(`/marketing/campaigns/${id}`); } catch (e) { toast(errorText(e), true); return; } }
  const editable = (!c || c.status === 'draft') && has('marketing.manage');     // a Manager can READ a draft (and any report) but not edit or confirm it
  if (!c && !editable) return;
  sheet(c ? c.name : t('mk_new_campaign'), (body) => {
    body.appendChild(banner());
    if (!editable) {
      const cancellable = ['scheduled', 'sending'].includes(c.status) && has('marketing.manage');
      body.appendChild(h('div', { class: 'box', id: 'mk-report' }, h('p', null, h('span', { class: `mk-badge st-${c.status}` }, t('mk_status')[c.status]), ' ', t('mk_segments')[c.segment]),
        h('p', { class: 'mk-body' }, c.body), h('div', { class: 'sum' }, h('div', null, `${t('mk_scheduled_for')}: ${when(c.scheduled_at)}`), h('div', null, `${t('mk_confirmed_recipients')}: ${c.confirmed_recipients == null ? '—' : c.confirmed_recipients}`),
          h('div', null, `${t('mk_sim_sent')}: ${c.counts.simulated_sent}`), h('div', null, `${t('mk_sim_failed')}: ${c.counts.simulated_failed}`), h('div', null, `${t('mk_skipped')}: ${c.counts.skipped}`), h('div', null, `${t('mk_queued')}: ${c.counts.queued}`)),
        h('p', { class: 'hint' }, t('mk_no_real_delivery'))));
      body.appendChild(h('div', { class: 'box' }, h('h4', null, t('mk_recipients')), c.messages.length ? c.messages.map((m) => h('div', { class: 'list-row' }, h('span', { dir: 'ltr' }, m.to), h('span', null, `${t('mk_msg_status')[m.status]}${m.reason ? ` · ${t('mk_reasons')[m.reason] || m.reason}` : ''}`))) : h('p', { class: 'hint' }, t('mk_none'))));
      const msg = h('div', { class: 'err', role: 'alert' });
      if (cancellable) body.appendChild(h('div', { class: 'box' }, msg, h('button', { class: 'btn small danger', type: 'button', dataset: { act: 'cancel' }, onClick: async () => { if (!confirmDialog(t('mk_confirm_cancel'))) return; try { await call(`/marketing/campaigns/${c.id}/cancel`, { method: 'POST' }); closeSheet(); toast(t('saved')); again(); } catch (e) { msg.textContent = errorText(e); } } }, t('mk_cancel'))));
      return;
    }
    const name = fields.text(t('mk_name'), c ? c.name : '', { max: 100 }); const seg = fields.select(t('mk_segment'), c ? c.segment : 'opted_in', segmentOptions());
    const text = fields.area(t('mk_body'), c ? c.body : '', { max: 1000, rows: 5, hint: t('mk_body_hint') });
    const msg = h('div', { class: 'err', role: 'alert' }); const out = h('div', { id: 'mk-preview' });
    let savedId = id; let preview = null;
    const payload = () => ({ name: name.get().trim(), segment: seg.get(), body: text.get().trim() });
    const save = async () => { const p = payload(); if (savedId) await call(`/marketing/campaigns/${savedId}`, { method: 'PUT', body: p }); else savedId = (await call('/marketing/campaigns', { method: 'POST', body: p })).id; };
    const guard = (fn) => async () => { msg.textContent = ''; try { await fn(); } catch (e) { msg.textContent = e.body && e.body.error === 'audience_changed' ? t('mk_audience_changed', { n: e.body.eligible_now }) : errorText(e); if (e.body && e.body.error === 'audience_changed') preview = null; } };
    const at = h('input', { class: 'input', type: 'datetime-local', id: 'mk-at' });
    const show = () => {
      const a = preview.audience;
      clear(out, h('div', { class: 'box' }, h('h4', null, t('mk_preview_title')), banner(),
        h('div', { class: 'sum' }, h('div', null, `${t('mk_in_segment')}: ${a.in_segment}`), h('div', null, `${t('mk_with_consent')}: ${a.consented}`), h('div', null, h('b', { id: 'mk-eligible' }, `${t('mk_eligible_now')}: ${a.eligible_now}`))),
        h('p', { class: 'hint' }, preview.window.enabled ? t('mk_window_note', { s: preview.window.start, e: preview.window.end, state: preview.window.open_now ? t('mk_window_open') : t('mk_window_closed') }) : t('mk_window_off')),
        h('h5', null, t('mk_examples')), preview.samples.length ? preview.samples.map((s) => h('div', { class: 'mk-sample' }, h('span', { dir: 'ltr', class: 'mk-phone' }, s.to), h('div', null, s.text))) : h('p', { class: 'hint' }, t('mk_no_recipients_now')),
        h('p', { class: 'hint' }, `${t('mk_generic_example')}: ${preview.generic}`)));
    };
    body.appendChild(h('div', { class: 'box' }, name.el, seg.el, text.el, msg,
      h('div', { class: 'chips' },
        h('button', { class: 'btn small ghost', type: 'button', dataset: { act: 'save' }, onClick: guard(async () => { await save(); toast(t('saved')); again(); }) }, t('save')),
        h('button', { class: 'btn small', type: 'button', dataset: { act: 'preview' }, onClick: guard(async () => { preview = await call('/marketing/preview', { method: 'POST', body: payload() }); show(); }) }, t('mk_preview')))));
    body.appendChild(out);
    body.appendChild(h('div', { class: 'box' }, h('h4', null, t('mk_schedule_title')), h('p', { class: 'hint' }, t('mk_schedule_hint')), h('label', { class: 'field' }, h('span', null, t('mk_send_at')), at),
      h('button', { class: 'btn', type: 'button', dataset: { act: 'confirm' }, onClick: guard(async () => {
        if (!preview) { msg.textContent = t('mk_preview_first'); return; }
        if (!confirmDialog(t('mk_confirm_schedule', { n: preview.audience.eligible_now }))) return;
        await save();
        await call(`/marketing/campaigns/${savedId}/confirm`, { method: 'POST', body: { expected_recipients: preview.audience.eligible_now, scheduled_at: at.value ? new Date(at.value).toISOString() : '' } });
        closeSheet(); toast(t('mk_scheduled_ok')); again();
      }) }, t('mk_confirm'))));
  });
}

// ---------------------------------------------------------------- consent
async function consentPane(pane) {
  const phone = fields.text(t('mk_phone'), '', { max: 30, dir: 'ltr' }); const evidence = fields.area(t('mk_evidence'), '', { max: 500, rows: 3, hint: t('mk_evidence_hint') });
  const msg = h('div', { class: 'err', role: 'alert' }); const info = h('div', { class: 'notice info', id: 'mk-consent-info', style: { display: 'none' } }); const chainOut = h('div', { id: 'mk-chain-result' });
  const say = (s) => { info.style.display = ''; info.textContent = s; };
  const post = (action) => async () => { msg.textContent = ''; try { const r = await call('/marketing/consents', { method: 'POST', body: { phone: phone.get().trim(), action, source: 'whatsapp_message', evidence: evidence.get().trim() } }); say(`${t('mk_consent')[action]}: ${r.phone_masked}`); phone.el.children[1].value = ''; } catch (e) { msg.textContent = errorText(e); } };
  clear(pane, h('div', { class: 'box' }, h('p', { class: 'hint' }, t('mk_consent_rules')), phone.el, evidence.el, msg, info,
    h('div', { class: 'chips' },
      has('marketing.manage') ? h('button', { class: 'btn small', type: 'button', dataset: { act: 'record-optin' }, onClick: post('opt_in') }, t('mk_optin_record')) : null,
      has('marketing.optout') ? h('button', { class: 'btn small danger', type: 'button', dataset: { act: 'record-optout' }, onClick: post('opt_out') }, t('mk_optout_now')) : null)),
  has('marketing.manage') ? h('div', { class: 'box' }, h('h4', null, t('mk_chain_title')), h('p', { class: 'hint' }, t('mk_chain_help')), chainOut,
    h('button', { class: 'btn small ghost', type: 'button', dataset: { act: 'verify-chain' }, onClick: async () => { const out = chainOut; try { const r = await call('/marketing/consents/verify'); clear(out, h('p', { class: r.ok ? 'hint' : 'err' }, r.ok ? t('mk_chain_ok', { n: r.count }) : t('mk_chain_broken', { id: r.broken_at }))); } catch (e) { clear(out, h('p', { class: 'err' }, errorText(e))); } } }, t('mk_chain_check'))) : null);
}

// ---------------------------------------------------------------- settings
async function settingsPane(pane) {
  const s = (await call('/marketing/settings')).settings;
  const en = fields.bool(t('mk_set_window'), s.send_window_enabled); const st = fields.text(t('mk_set_start'), s.send_window_start, { max: 5, dir: 'ltr' }); const ed = fields.text(t('mk_set_end'), s.send_window_end, { max: 5, dir: 'ltr' });
  const gap = fields.number(t('mk_set_gap'), s.min_hours_between, { min: 0, hint: t('mk_set_gap_hint') });
  const nums = [['new_days', 'mk_set_new_days'], ['returning_orders', 'mk_set_returning'], ['frequent_orders', 'mk_set_frequent_orders'], ['frequent_days', 'mk_set_frequent_days'], ['inactive_days', 'mk_set_inactive'], ['loyalty_min_points', 'mk_set_loyalty'], ['simulated_failure_percent', 'mk_set_fail']].map(([k, label]) => [k, fields.number(t(label), s[k], { min: 0 })]);
  const msg = h('div', { class: 'err', role: 'alert' });
  clear(pane, h('div', { class: 'box', id: 'mk-settings' }, en.el, h('div', { class: 'grid2' }, st.el, ed.el), gap.el, ...nums.map(([, f]) => f.el), h('p', { class: 'hint' }, t('mk_set_fail_hint')), msg,
    h('button', { class: 'btn', type: 'button', dataset: { act: 'save-settings' }, onClick: async () => { msg.textContent = ''; try { await call('/marketing/settings', { method: 'PUT', body: { send_window_enabled: en.get(), send_window_start: st.get().trim(), send_window_end: ed.get().trim(), min_hours_between: gap.get() || 0, ...Object.fromEntries(nums.map(([k, f]) => [k, f.get() == null ? 0 : f.get()])) } }); toast(t('saved')); } catch (e) { msg.textContent = errorText(e); } } }, t('save'))));
}

async function auditPane(pane) {
  const r = await call('/marketing/audit');
  clear(pane, r.audit.length ? r.audit.map((a) => h('div', { class: 'list-row' }, h('span', null, `${t('mk_audit_actions')[a.action] || a.action}${a.campaign_id ? ` #${a.campaign_id}` : ''}`), h('span', { class: 'hint' }, `${a.admin_name} · ${when(a.at)}${a.detail ? ` · ${a.detail}` : ''}`))) : h('p', { class: 'hint' }, t('mk_none')));
}
