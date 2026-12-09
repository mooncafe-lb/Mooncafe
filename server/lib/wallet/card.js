'use strict';
// What the Moon Cafe card looks like. The card never contains a phone number: the customer's FIRST name (optional), a member number,
// the points, the next reward, a random QR and a link back to "My points".
const loc = (en, ar) => ({ defaultValue: { language: 'en-US', value: en }, translatedValues: [{ language: 'ar', value: ar }] });
const firstName = (name) => String(name || '').trim().split(/\s+/)[0].slice(0, 30);
const memberCode = (accountId) => `MC-${String(accountId).padStart(6, '0')}`;

// "Next reward" line from the programme's active rewards
function nextReward(rewards, balance) {
  const active = (rewards || []).filter((r) => r.active).sort((a, b) => a.points_cost - b.points_cost);
  if (!active.length) return { en: 'Collect points with every order', ar: 'اجمع النقاط مع كل طلب' };
  const affordable = active.filter((r) => r.points_cost <= balance);
  const target = active.find((r) => r.points_cost > balance);
  if (affordable.length) {
    const best = affordable[affordable.length - 1];
    return { en: `Ready to redeem: ${best.name_en}`, ar: `جاهزة للاستبدال: ${best.name_ar}` };
  }
  const left = target.points_cost - balance;
  return { en: `${left} more points for: ${target.name_en}`, ar: `باقي ${left} نقطة لتحصل على: ${target.name_ar}` };
}

function buildClass({ wallet, creds, base, logoUrl }) {
  return {
    id: creds.classId,
    issuerName: 'Moon Cafe',
    localizedIssuerName: loc('Moon Cafe', 'مون كافيه'),
    programName: wallet.program_name_en,
    localizedProgramName: loc(wallet.program_name_en, wallet.program_name_ar),
    programLogo: { sourceUri: { uri: logoUrl }, contentDescription: loc('Moon Cafe logo', 'شعار مون كافيه') },
    hexBackgroundColor: wallet.background_color,
    reviewStatus: 'UNDER_REVIEW',
    countryCode: 'LB',
    homepageUri: { uri: `${base}/loyalty`, description: 'Moon Cafe' },
    accountIdLabel: 'Member no.', localizedAccountIdLabel: loc('Member no.', 'رقم العضوية'),
    accountNameLabel: 'Name', localizedAccountNameLabel: loc('Name', 'الاسم'),
    multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
    // Nearby Passes: Google decides how close and when to remind; the customer can turn it off on the card
    merchantLocations: wallet.nearby_enabled ? [{ latitude: wallet.latitude, longitude: wallet.longitude }] : [],
  };
}

// the parts that change when the balance or the rewards change
function dynamicFields({ account, wallet, rewards }) {
  const next = nextReward(rewards, account.points_balance);
  const fields = {
    loyaltyPoints: { label: 'Points', localizedLabel: loc('Points', 'النقاط'), balance: { int: account.points_balance } },
    textModulesData: [{ id: 'next_reward', header: 'Next reward', localizedHeader: loc('Next reward', 'المكافأة القادمة'), body: next.en, localizedBody: loc(next.en, next.ar) }],
  };
  const name = wallet.show_name ? firstName(account.name) : '';
  if (name) fields.accountName = name;
  return fields;
}

function buildObject({ account, pass, wallet, rewards, creds, base, walletKey }) {
  return {
    id: `${creds.issuerId}.${pass.object_suffix}`,
    classId: creds.classId,
    state: 'ACTIVE',
    accountId: pass.member_code,
    barcode: { type: 'QR_CODE', value: pass.barcode_value, alternateText: pass.member_code },
    linksModuleData: { uris: [{ id: 'my_points', uri: `${base}/loyalty#w=${walletKey}`, description: 'My points', localizedDescription: loc('My points', 'نقاطي') }] },
    ...dynamicFields({ account, wallet, rewards }),
  };
}

module.exports = { buildClass, buildObject, dynamicFields, nextReward, firstName, memberCode, loc };
