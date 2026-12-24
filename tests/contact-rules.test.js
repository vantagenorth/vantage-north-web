// Run: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkName, checkEmail, checkPhone, COUNTRIES } = require('../contact-rules');
const { domainAcceptsEmail } = require('../api/_lib/email-domain');

test('a full name needs at least two words', () => {
  for (const n of ['Sam Lee', '  Sam   Lee ', 'Mary Ann Smith', 'J. Smith', "Aoife O'Neill", 'محمد علي', '李 明']) assert.equal(checkName(n).ok, true, n);
  for (const n of ['', '   ', 'Sam', 'Sam ', 'Sam 1', 'Sam -']) assert.equal(checkName(n).ok, false, n);
  assert.equal(checkName('  Sam   Lee ').value, 'Sam Lee');
});

test('real email addresses pass', () => {
  for (const e of ['john.smith@gmail.com', 'info@agency.ae', 'jo+x@company.co.uk', 'JOHN@Outlook.com', 'hello@me.com', 'test@agency.ae', 'x@y.properties']) {
    assert.equal(checkEmail(e).ok, true, e);
  }
});

test('incomplete, mistyped and dummy email addresses fail', () => {
  for (const e of ['', 'john', 'john@', 'john@gmail', 'john@gmail.', 'john@@gmail.com', 'jo hn@gmail.com', 'a..b@x.com', 'x@1.2.3.4',
    'john@gmail.con', 'johnny@gmial.com', 'test@gmail.com', 'aaa@yahoo.com', 'x@example.com', 'x@a.mailinator.com', 'joe@gmail.com']) {
    assert.equal(checkEmail(e).ok, false, e);
  }
  assert.equal(checkEmail('johnny@gmial.con').suggestion, 'johnny@gmail.com');
});

test('every way of typing a UAE number is saved the same', () => {
  for (const p of ['585565311', '0585565311', '+971 58 556 5311', '00971585565311', '971585565311', '+971 (0)58 556 5311', '٠٥٨٥٥٦٥٣١١']) {
    assert.equal(checkPhone(p, 'AE').value, '+971 58 556 5311', p);
  }
  assert.equal(checkPhone('0585565311').value, '+971 58 556 5311');
  assert.equal(checkPhone('0555555555', 'AE').ok, true);   // VIP numbers are real
});

test('overseas numbers use their own code', () => {
  assert.equal(checkPhone('+44 7911 123456', 'AE').iso, 'GB');
  assert.equal(checkPhone('07911123456', 'GB').value, '+44 7911123456');
  assert.equal(checkPhone('+1 416 555 0199', 'CA').iso, 'CA');
  assert.equal(checkPhone('9198765012', 'IN').value, '+91 9198765012');
  assert.equal(checkPhone('+390612345678', 'AE').value, '+39 0612345678');
});

test('wrong and dummy phone numbers fail', () => {
  for (const p of ['', '123', 'abc', '50123456', '5012345678', '0500000000', '0501234567', '+999 123456']) {
    assert.equal(checkPhone(p, 'AE').ok, false, p);
  }
});

test('the UAE is the default country and none is listed twice', () => {
  assert.equal(COUNTRIES[0].iso, 'AE');
  assert.equal(new Set(COUNTRIES.map((c) => c.iso)).size, COUNTRIES.length);
});

test('only a domain that certainly cannot receive email is refused', async () => {
  const fails = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  const ask = (resolver) => domainAcceptsEmail('a@b.ae', resolver);
  assert.equal(await ask({ resolveMx: async () => [{ exchange: 'mx.b.ae' }] }), true);
  assert.equal(await ask({ resolveMx: async () => [{ exchange: '' }] }), false);
  assert.equal(await ask({ resolveMx: fails('ENOTFOUND') }), false);
  assert.equal(await ask({ resolveMx: fails('ESERVFAIL') }), true);
  assert.equal(await ask({ resolveMx: fails('ENODATA'), resolve4: async () => ['1.1.1.1'], resolve6: fails('ENODATA') }), true);
  assert.equal(await ask({ resolveMx: fails('ENODATA'), resolve4: fails('ENODATA'), resolve6: fails('ENODATA') }), false);
});
