'use strict';

// R2: the contact form's content is held to its form.

const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');

const handler = h.load('contact.js');

function valid(extra) {
  return Object.assign({ name: 'Ada Lovelace', email: h.VISITOR, company: 'Example Ltd', type: 'Design partner', message: 'We run agents.', website: '' }, extra || {});
}

async function run(body, options) {
  const o = options || {};
  const mail = h.stubMail(o.mail);
  let result;
  try {
    await h.withLog(async function () {
      result = await h.withEnv(o.env || h.goodEnv(), function () { return h.call(handler, h.post(body)); });
    });
  } finally {
    mail.restore();
  }
  return { status: result.status, json: result.json, text: result.text, sends: mail.sends };
}

function recipients(send) {
  let all = [];
  ['to', 'cc', 'bcc'].forEach(function (k) {
    const v = send.payload[k];
    if (v !== undefined && v !== null) all = all.concat(v);
  });
  return all.map(String);
}

function accepted(name, body) {
  test('contact: accepted and sent: ' + name, async function () {
    const r = await run(body);
    assert.strictEqual(r.status, 200, 'status ' + r.status + ' ' + r.text);
    assert.strictEqual(r.sends.length, 1);
    assert.deepStrictEqual(recipients(r.sends[0]), [h.TEAM]);
  });
}

function refused(name, body, sentencePattern) {
  test('contact: refused with 400 and nothing sent: ' + name, async function () {
    const r = await run(body);
    assert.strictEqual(r.status, 400, 'status ' + r.status + ' ' + r.text);
    assert.strictEqual(r.json.success, false);
    assert.ok(typeof r.json.error === 'string' && r.json.error.length > 0 && r.json.error.length < 120 && !/[\r\n]/.test(r.json.error), 'the reason is not one plain sentence');
    if (sentencePattern) assert.match(r.json.error, sentencePattern);
    assert.strictEqual(r.sends.length, 0, 'something was sent');
  });
}

function without(key) {
  const b = valid();
  delete b[key];
  return b;
}

// ---- a valid request ----

test("contact: a valid request sends one message to TEAM_EMAIL, with the visitor's address as reply-to and never a recipient", async function () {
  const r = await run(valid());
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { success: true });
  assert.strictEqual(r.sends.length, 1);
  r.sends.forEach(function (s) {
    assert.deepStrictEqual(recipients(s), [h.TEAM]);
    assert.strictEqual(s.payload.reply_to, h.VISITOR);
    assert.strictEqual(s.payload.from, h.SENDER);
  });
  const html = r.sends[0].payload.html;
  ['Ada Lovelace', h.VISITOR, 'Example Ltd', 'Design partner', 'We run agents.'].forEach(function (piece) {
    assert.ok(html.indexOf(piece) !== -1, piece + ' is not in the message');
  });
  assert.strictEqual(r.sends[0].payload.subject, 'New AERPOLICE contact: Example Ltd');
});

test('contact: what the visitor wrote is escaped in the message', async function () {
  const r = await run(valid({ name: '<img src=x onerror=1>', message: '<script>alert(1)</script> & "quotes"' }));
  const html = r.sends[0].payload.html;
  assert.ok(html.indexOf('<img src=x') === -1);
  assert.ok(html.indexOf('<script>alert') === -1);
  assert.ok(html.indexOf('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;') !== -1);
});

test('contact: the existing optional setting CONTACT_TO, when set on the host, names the recipient; no request can', async function () {
  const env = h.goodEnv({ CONTACT_TO: 'contact-desk@aeredium.io' });
  const r = await run(valid(), { env: env });
  assert.strictEqual(r.sends.length, 1);
  assert.deepStrictEqual(recipients(r.sends[0]), ['contact-desk@aeredium.io']);
});

// ---- R2: each bound, at the bound and one over ----

accepted('R2 a name of exactly 100 characters', valid({ name: 'n'.repeat(100) }));
refused('R2 a name of 101 characters', valid({ name: 'n'.repeat(101) }), /name/);
accepted('R2 a company of exactly 150 characters', valid({ company: 'c'.repeat(150) }));
refused('R2 a company of 151 characters', valid({ company: 'c'.repeat(151) }), /company/);
accepted('R2 a message of exactly 4,000 characters', valid({ message: 'm'.repeat(4000) }));
refused('R2 a message of 4,001 characters', valid({ message: 'm'.repeat(4001) }), /message/);
accepted('R2 an email of exactly 254 characters', valid({ email: 'a'.repeat(254 - '@example.com'.length) + '@example.com' }));
refused('R2 an email of 255 characters', valid({ email: 'a'.repeat(255 - '@example.com'.length) + '@example.com' }), /email/);

// ---- R2: name and email are required, the rest is not ----

refused('R2 no name', without('name'), /name/);
refused('R2 an empty name', valid({ name: '' }), /name/);
refused('R2 a name of spaces only', valid({ name: '   ' }), /name/);
refused('R2 a name that is not text', valid({ name: { first: 'Ada' } }), /name/);
refused('R2 no email', without('email'), /email/);
refused('R2 an empty email', valid({ email: '' }), /email/);
refused('R2 an email that is not an address', valid({ email: 'not-an-address' }), /email/);
refused('R2 an email that is two addresses', valid({ email: 'a@b.example,c@d.example' }), /email/);
refused('R2 an email holding a line feed', valid({ email: 'a@b.example\nBcc: c@d.example' }), /email/);
refused('R2 an email that is a list', valid({ email: ['a@b.example'] }), /email/);
accepted('R2 no company', without('company'));
accepted('R2 an empty company, as the page posts when the field is left empty', valid({ company: '' }));
accepted('R2 no message', without('message'));
accepted('R2 an empty message', valid({ message: '' }));
refused('R2 a company that is not text', valid({ company: 7 }), /company/);
refused('R2 a message that is not text', valid({ message: ['a'] }), /message/);

// ---- R2: the type is one of the five the page offers ----

['Design partner', 'Distribution partner', 'Investor', 'Press', 'Other'].forEach(function (type) {
  accepted('R2 the type "' + type + '"', valid({ type: type }));
});
refused('R2 a type the page does not offer', valid({ type: 'Customer' }), /type/);
refused('R2 a type that differs by case', valid({ type: 'press' }), /type/);
refused('R2 a type that is not text', valid({ type: 2 }), /type/);
accepted('R2 no type', without('type'));

test('contact: R2 the list of types is the five, in the order the page offers them', function () {
  assert.deepStrictEqual(handler.TYPES, ['Design partner', 'Distribution partner', 'Investor', 'Press', 'Other']);
});

// ---- R2: any other key ----

refused('R2 a key the form does not take', valid({ phone: '555' }), /field/);
refused('R2 a recipient key', valid({ to: 'victim@elsewhere.example' }), /field/);
refused('R2 a subject key', valid({ subject: 'wording' }), /field/);
refused('R2 the page\'s own field name "msg" in the place of "message"', valid({ msg: 'x' }), /field/);

// ---- R2: the subject line ----

const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

test('contact: R2 a subject built from a company holding a line feed carries none', async function () {
  const r = await run(valid({ company: 'Example Ltd\nBcc: victim@elsewhere.example' }));
  assert.strictEqual(r.status, 200);
  const subject = r.sends[0].payload.subject;
  assert.ok(subject.indexOf('\n') === -1, 'the subject carries a line feed');
  assert.ok(!CONTROLS.test(subject), 'the subject carries a control character');
  assert.strictEqual(subject, 'New AERPOLICE contact: Example LtdBcc: victim@elsewhere.example');
});

test('contact: R2 carriage returns and every other control character are removed from the subject', async function () {
  const company = 'Ex\r\nam\tple\u0000 \u001b[31mLtd\u007f\u0085\u2028\u2029';
  const r = await run(valid({ company: company }));
  assert.strictEqual(r.status, 200);
  const subject = r.sends[0].payload.subject;
  assert.ok(!CONTROLS.test(subject), 'the subject carries a control character: ' + JSON.stringify(subject));
  assert.strictEqual(subject, 'New AERPOLICE contact: Example [31mLtd');
});

test('contact: R2 with no company the subject is built from the name, and loses its control characters too', async function () {
  const r = await run(valid({ company: '', name: 'Ada\r\nLovelace' }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.sends[0].payload.subject, 'New AERPOLICE contact: AdaLovelace');
});

test('contact: R2 the subject is cut to 150 characters', async function () {
  const r = await run(valid({ company: 'c'.repeat(150) }));
  assert.strictEqual(r.status, 200);
  const subject = r.sends[0].payload.subject;
  assert.strictEqual(Array.from(subject).length, 150);
  assert.ok(subject.indexOf('New AERPOLICE contact: ccc') === 0);
});

// ---- security reading, finding 3: Unicode format characters ----
//
// The bidirectional overrides and isolates and the zero-width characters do
// not show, and can make a subject or an address read in a mail client as
// something it is not. The subject line and the address lose them.

const FORMAT_CHARACTER = /\p{Cf}/u;

test('contact: finding 3 a subject built from a company carrying format characters carries none', async function () {
  const r = await run(valid({ company: 'Exam\u202eple\u200b \u2066Ltd\u2069\u200f' }));
  assert.strictEqual(r.status, 200, r.text);
  const subject = r.sends[0].payload.subject;
  assert.ok(!FORMAT_CHARACTER.test(subject), 'the subject carries a format character: ' + JSON.stringify(subject));
  assert.strictEqual(subject, 'New AERPOLICE contact: Example Ltd');
});

test('contact: finding 3 with no company the subject is built from the name, and loses its format characters too', async function () {
  const r = await run(valid({ company: '', name: 'Ada\u202d Love\u200dlace\u202c' }));
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.sends[0].payload.subject, 'New AERPOLICE contact: Ada Lovelace');
});

test('contact: finding 3 each format character the reading names is taken out of the subject', async function () {
  const named = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];
  for (const code of named) {
    const r = await run(valid({ company: 'Exam' + String.fromCharCode(code) + 'ple Ltd' }));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.sends[0].payload.subject, 'New AERPOLICE contact: Example Ltd', 'U+' + code.toString(16).toUpperCase() + ' is still in the subject');
  }
});

test('contact: finding 3 an address carrying format characters is the reply-to, and is in the message, without them', async function () {
  const r = await run(valid({ email: 'vis\u202eitor\u200b@exa\u2066mple\u2069.com' }));
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.sends.length, 1);
  assert.strictEqual(r.sends[0].payload.reply_to, h.VISITOR);
  assert.ok(r.sends[0].payload.html.indexOf(h.VISITOR) !== -1, 'the address is not in the message as it reads');
  assert.ok(!FORMAT_CHARACTER.test(r.sends[0].payload.html), 'the message carries a format character');
  assert.deepStrictEqual(recipients(r.sends[0]), [h.TEAM]);
});

refused('finding 3 an email that is format characters and nothing else', valid({ email: '\u200b\u202e' }), /email/);

test('contact: R2 the bounds count characters, not bytes: 100 characters outside the basic plane are a valid name', async function () {
  const r = await run(valid({ name: '\ud83d\ude00'.repeat(100) }));
  assert.strictEqual(r.status, 200);
  const over = await run(valid({ name: '\ud83d\ude00'.repeat(101) }));
  assert.strictEqual(over.status, 400);
});
