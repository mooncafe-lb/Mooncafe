'use strict';
// Caching rules for the files in public/.
// Page code (html, js, css, json) must be re-checked with the server on every visit (the browser sends the ETag and gets a tiny
// "304 Not Modified" when nothing changed). Before this rule the browser kept app.js for a whole hour, so after a fix was deployed
// customers kept running the old, broken script. Pictures and icons can still be cached for an hour.
const CODE_FILES = /\.(html|js|mjs|css|json|webmanifest)$/i;

function staticOptions(isProd) {
  return {
    maxAge: isProd ? '1h' : 0,
    setHeaders(res, filePath) { if (CODE_FILES.test(filePath)) res.setHeader('Cache-Control', 'no-cache'); },
  };
}
module.exports = { staticOptions, CODE_FILES };
