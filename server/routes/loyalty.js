'use strict';
const path = require('path');
const express = require('express');

// The "My points" page. It holds no data: the page asks the API, using the secret key of the customer's own order.
const router = express.Router();
const file = path.join(__dirname, '..', '..', 'public', 'loyalty.html');
router.get('/', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
  res.sendFile(file);
});
module.exports = { path: '/loyalty', router };
