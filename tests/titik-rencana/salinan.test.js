const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
test('logika di spacedkpoint sama persis dengan di dkpoint', () => {
  const a = fs.readFileSync(path.join(__dirname, '../../www/js/titik-rencana-logika.js'), 'utf8');
  const b = fs.readFileSync(path.join(__dirname, '../../space/js/titik-rencana-logika.js'), 'utf8');
  assert.strictEqual(b, a, 'salin ulang www/js/titik-rencana-logika.js ke space/js/');
});
