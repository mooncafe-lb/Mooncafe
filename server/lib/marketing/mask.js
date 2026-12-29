'use strict';
// Phone numbers are masked everywhere except inside a customer's card in the directory: +96171123456 -> +961 71 ••• 456
function maskPhone(phone) {
  const s = String(phone || '');
  if (!/^\+\d{9,15}$/.test(s)) return '•••';
  const cc = s.startsWith('+961') ? '+961' : s.slice(0, 4);
  const rest = s.slice(cc.length);
  return rest.length <= 5 ? `${cc} •••` : `${cc} ${rest.slice(0, 2)} ••• ${rest.slice(-3)}`;
}
module.exports = { maskPhone };
