'use strict';

// R1: the report is never mailed to the visitor, and the lead is built by the
// server from numbers.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');

const handler = h.load('send-report.js');
const table = h.load('_lib/assessment-table.js');

function valid(extra) {
  return Object.assign({ email: h.VISITOR, consent: true, answers: h.answersAll(table, 0), website: '' }, extra || {});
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

// Every address a recorded send would reach: to, cc and bcc, flattened.
function recipients(send) {
  let all = [];
  ['to', 'cc', 'bcc'].forEach(function (k) {
    const v = send.payload[k];
    if (v !== undefined && v !== null) all = all.concat(v);
  });
  return all.map(String);
}

function refused(name, body, sentencePattern) {
  test('send-report: refused with 400 and nothing sent: ' + name, async function () {
    const r = await run(body);
    assert.strictEqual(r.status, 400, 'status ' + r.status + ' ' + r.text);
    assert.strictEqual(r.json.success, false);
    assert.strictEqual(typeof r.json.error, 'string');
    assert.ok(r.json.error.length > 0 && r.json.error.length < 120 && !/[\r\n]/.test(r.json.error), 'the reason is not one plain sentence');
    if (sentencePattern) assert.match(r.json.error, sentencePattern);
    assert.strictEqual(r.sends.length, 0, 'something was sent');
  });
}

// ---- R1.1 ----

test("send-report: a valid request sends exactly one message, to TEAM_EMAIL, and the visitor's address is never a recipient", async function () {
  const r = await run(valid({ agentType: table.AGENT_TYPES[1] }));
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { success: true });
  assert.strictEqual(r.sends.length, 1, 'expected exactly one message, got ' + r.sends.length);
  r.sends.forEach(function (s) {
    assert.deepStrictEqual(recipients(s), [h.TEAM]);
    recipients(s).forEach(function (address) {
      assert.ok(address.toLowerCase().indexOf(h.VISITOR.toLowerCase()) === -1, "the visitor's address is a recipient");
    });
    assert.strictEqual(s.payload.from, h.SENDER);
  });
});

test("send-report: the visitor's address is in the lead notice as text and as its reply-to", async function () {
  const r = await run(valid());
  const s = r.sends[0];
  assert.strictEqual(s.payload.reply_to, h.VISITOR);
  assert.ok(s.payload.html.indexOf(h.VISITOR) !== -1, 'the address is not in the notice');
  assert.ok(s.payload.subject.indexOf(h.VISITOR) !== -1, 'the address is not in the subject');
});

test("send-report: whatever address is posted, every recorded send goes to TEAM_EMAIL alone", async function () {
  const addresses = ['victim@elsewhere.example', 'a.b+c@sub.domain.example', 'UPPER@EXAMPLE.COM', h.TEAM];
  for (const address of addresses) {
    const r = await run(valid({ email: address }));
    assert.strictEqual(r.status, 200, address);
    assert.strictEqual(r.sends.length, 1, address);
    r.sends.forEach(function (s) { assert.deepStrictEqual(recipients(s), [h.TEAM]); });
  }
});

test('send-report: no code path in api/ takes a recipient from a request', function () {
  // The recipient is written in one place, the door, from the settings.
  const gate = fs.readFileSync(path.join(h.API_DIR, '_lib', 'gate.js'), 'utf8');
  const toLines = gate.split('\n').filter(function (l) { return /^\s*to:/.test(l); });
  assert.deepStrictEqual(toLines.map(function (l) { return l.trim(); }), ['to: [to],']);
  ['send-report.js', 'contact.js'].forEach(function (file) {
    const src = fs.readFileSync(path.join(h.API_DIR, file), 'utf8');
    assert.ok(!/\bfetch\s*\(/.test(src), file + ' calls the mail service itself');
    assert.ok(!/^\s*(to|cc|bcc):/m.test(src), file + ' names a recipient itself');
  });
  assert.strictEqual((gate.match(/\bfetch\s*\(/g) || []).length, 1, 'the door calls the mail service in more than one place');
  assert.ok(!/^\s*(cc|bcc):/m.test(gate), 'the door names a cc or bcc');
});

// ---- R1.3: the score, the safety word and the layers are the server's ----

test('send-report: all best options give 100/100, Safe, six layers contained at 4/4', async function () {
  const r = await run(valid({ answers: h.answersAll(table, 0) }));
  const s = r.sends[0];
  assert.match(s.payload.subject, /100\/100 \(Safe\)/);
  assert.ok(s.payload.html.indexOf('100/100') !== -1);
  assert.strictEqual((s.payload.html.match(/>Contained</g) || []).length, 6);
  assert.strictEqual((s.payload.html.match(/>4\/4</g) || []).length, 6);
});

test('send-report: all worst options give 0/100, Unsafe, six layers exposed at 0/4', async function () {
  const r = await run(valid({ answers: h.answersAll(table, 2) }));
  const s = r.sends[0];
  assert.match(s.payload.subject, /- 0\/100 \(Unsafe\)/);
  assert.strictEqual((s.payload.html.match(/>Exposed</g) || []).length, 6);
  assert.strictEqual((s.payload.html.match(/>0\/4</g) || []).length, 6);
});

test('send-report: all middle options give 50/100, Partially safe, six layers partial at 2/4', async function () {
  const r = await run(valid({ answers: h.answersAll(table, 1) }));
  const s = r.sends[0];
  assert.match(s.payload.subject, /- 50\/100 \(Partially safe\)/);
  assert.strictEqual((s.payload.html.match(/>Partial</g) || []).length, 6);
  assert.strictEqual((s.payload.html.match(/>2\/4</g) || []).length, 6);
});

test('send-report: a mixed set is scored layer by layer from the numbers', async function () {
  // Layer 0: options 0,0 -> 4 contained. Layer 1: 0,1 -> 3 partial. Layer 2: 1,2 -> 1 exposed.
  // Layer 3: 2,2 -> 0 exposed. Layer 4: 0,2 -> 2 partial. Layer 5: 0,0 -> 4 contained.
  // Total 14 of 24 -> round(58.33) = 58 -> Partially safe.
  const chosen = [[0, 0], [0, 1], [1, 2], [2, 2], [0, 2], [0, 0]];
  const answers = h.answersAll(table, function (d, q) { return chosen[d][q]; });
  const r = await run(valid({ answers: answers }));
  const s = r.sends[0];
  assert.match(s.payload.subject, /- 58\/100 \(Partially safe\)/);
  const html = s.payload.html;
  assert.strictEqual((html.match(/>Contained</g) || []).length, 2);
  assert.strictEqual((html.match(/>Partial</g) || []).length, 2);
  assert.strictEqual((html.match(/>Exposed</g) || []).length, 2);
  ['>4/4<', '>3/4<', '>1/4<', '>0/4<', '>2/4<'].forEach(function (mark) {
    assert.ok(html.indexOf(mark) !== -1, mark + ' is not in the notice');
  });
});

test('send-report: the order the answers arrive in does not change the result', async function () {
  const chosen = [[0, 0], [0, 1], [1, 2], [2, 2], [0, 2], [0, 0]];
  const answers = h.answersAll(table, function (d, q) { return chosen[d][q]; });
  const a = await run(valid({ answers: answers }));
  const b = await run(valid({ answers: answers.slice().reverse() }));
  assert.strictEqual(b.status, 200);
  assert.strictEqual(a.sends[0].payload.subject, b.sends[0].payload.subject);
});

test("send-report: the lead notice is written from the server's table: layer names, questions and chosen options", async function () {
  const chosen = [[0, 1], [2, 0], [1, 1], [0, 2], [2, 2], [1, 0]];
  const answers = h.answersAll(table, function (d, q) { return chosen[d][q]; });
  const r = await run(valid({ answers: answers, agentType: table.AGENT_TYPES[3] }));
  const html = r.sends[0].payload.html;
  const esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  };
  table.DIMENSIONS.forEach(function (dim, d) {
    assert.ok(html.indexOf(esc(dim.name)) !== -1, 'layer ' + dim.name);
    dim.questions.forEach(function (question, q) {
      assert.ok(html.indexOf(esc(question.text)) !== -1, 'question ' + question.text);
      question.options.forEach(function (option, o) {
        const present = html.indexOf('<b>' + esc(option) + '</b>') !== -1;
        assert.strictEqual(present, o === chosen[d][q], 'option "' + option + '" of layer ' + d + ' question ' + q);
      });
    });
  });
  assert.ok(html.indexOf(esc(table.AGENT_TYPES[3])) !== -1, 'the agent type is not in the notice');
});

test('send-report: the scoring functions agree with the thresholds written in the table', function () {
  assert.strictEqual(table.maxTotal(), 24);
  assert.strictEqual(table.scoreFor(0), 0);
  assert.strictEqual(table.scoreFor(24), 100);
  assert.strictEqual(table.scoreFor(14), 58);
  assert.strictEqual(table.safetyFor(65), 'Safe');
  assert.strictEqual(table.safetyFor(64), 'Partially safe');
  assert.strictEqual(table.safetyFor(35), 'Partially safe');
  assert.strictEqual(table.safetyFor(34), 'Unsafe');
  assert.strictEqual(table.safetyFor(0), 'Unsafe');
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(table.bandFor), ['exposed', 'exposed', 'partial', 'partial', 'contained']);
});

// ---- R1.2: what the request may not carry ----

refused('R1.2 a score', valid({ score: 100 }), /field/);
refused('R1.2 a safety word', valid({ safety: 'Safe' }), /field/);
refused('R1.2 layer names', valid({ layers: [{ name: 'Fail-open', band: 'contained', raw: 4 }] }), /field/);
refused('R1.2 the old agent-type key with free text', valid({ archetype: 'anything at all' }), /field/);
refused('R1.2 an html body', valid({ html: '<b>wording of the program\'s choosing</b>' }), /field/);
refused('R1.2 a subject', valid({ subject: 'wording' }), /field/);
refused('R1.2 a recipient key', valid({ to: 'victim@elsewhere.example' }), /field/);
refused('R1.2 a key named __proto__', JSON.parse('{"email":"' + h.VISITOR + '","consent":true,"answers":' + JSON.stringify(h.answersAll(table, 0)) + ',"__proto__":{"x":1}}'), /field/);

test('send-report: R1.2 answer text in the place of numbers is refused and nothing is sent', async function () {
  const old = ['1. [Fail-open] If your policy service errors out\n   -> wording of the program\'s choosing'];
  const r = await run(valid({ answers: old }));
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.sends.length, 0);
});

test('send-report: R1.2 the request the old page posted is refused and nothing is sent', async function () {
  const r = await run({
    email: 'victim@elsewhere.example', score: 12, safety: 'wording', archetype: 'wording',
    layers: [{ name: 'wording', band: 'exposed', raw: 0 }], answers: ['wording'], consent: 'Yes - agreed'
  });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.sends.length, 0);
});

// ---- R1.3: each refusal by name ----

function answersWith(change) {
  const answers = h.answersAll(table, 0);
  change(answers);
  return answers;
}

refused('R1.3 a dimension outside the table (6)', valid({ answers: answersWith(function (a) { a[0] = [6, 0, 0]; }) }), /outside/);
refused('R1.3 a dimension outside the table (-1)', valid({ answers: answersWith(function (a) { a[0] = [-1, 0, 0]; }) }), /outside/);
refused('R1.3 a question outside the table (2)', valid({ answers: answersWith(function (a) { a[0] = [0, 2, 0]; }) }), /outside/);
refused('R1.3 a question outside the table (-1)', valid({ answers: answersWith(function (a) { a[0] = [0, -1, 0]; }) }), /outside/);
refused('R1.3 an option outside the table (3)', valid({ answers: answersWith(function (a) { a[0] = [0, 0, 3]; }) }), /outside/);
refused('R1.3 an option outside the table (-1)', valid({ answers: answersWith(function (a) { a[0] = [0, 0, -1]; }) }), /outside/);
refused('R1.3 a number that is not whole (0.5)', valid({ answers: answersWith(function (a) { a[0] = [0, 0, 0.5]; }) }), /whole numbers/);
refused('R1.3 a number written as text ("0")', valid({ answers: answersWith(function (a) { a[0] = ['0', '0', '0']; }) }), /whole numbers/);
refused('R1.3 an answer of two numbers', valid({ answers: answersWith(function (a) { a[0] = [0, 0]; }) }), /whole numbers/);
refused('R1.3 an answer of four numbers', valid({ answers: answersWith(function (a) { a[0] = [0, 0, 0, 0]; }) }), /whole numbers/);
refused('R1.3 an answer that is an object', valid({ answers: answersWith(function (a) { a[0] = { d: 0, q: 0, o: 0 }; }) }), /whole numbers/);
refused('R1.3 an answer given twice, the same option', valid({ answers: answersWith(function (a) { a.push([0, 0, 0]); }) }), /twice/);
refused('R1.3 an answer given twice, different options', valid({ answers: answersWith(function (a) { a.push([3, 1, 2]); }) }), /twice/);
refused('R1.3 an answer given twice in the place of another', valid({ answers: answersWith(function (a) { a[1] = [0, 0, 1]; }) }), /twice/);
refused('R1.3 a question left unanswered', valid({ answers: answersWith(function (a) { a.pop(); }) }), /Every question/);
refused('R1.3 no answers at all', valid({ answers: [] }), /Every question/);
refused('R1.3 answers that are not a list', valid({ answers: { 0: [0, 0, 0] } }), /list/);
refused('R1.3 answers missing', (function () { const b = valid(); delete b.answers; return b; })(), /list/);

refused('R1.3 a type that is not one of the table\'s', valid({ agentType: 'Wording of the program\'s choosing' }), /agent type/);
refused('R1.3 a type that differs from the table\'s by case', valid({ agentType: table.AGENT_TYPES[0].toUpperCase() }), /agent type/);
refused('R1.3 a type that is not text', valid({ agentType: 3 }), /agent type/);
refused('R1.3 a type that is empty text', valid({ agentType: '' }), /agent type/);

table.AGENT_TYPES.forEach(function (type) {
  test('send-report: R1.3 the table\'s type "' + type + '" is accepted', async function () {
    const r = await run(valid({ agentType: type }));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.sends.length, 1);
  });
});

test('send-report: R1.3 no type at all is accepted, and the notice says none was specified', async function () {
  const r = await run(valid());
  assert.strictEqual(r.status, 200);
  assert.ok(r.sends[0].payload.html.indexOf('not specified') !== -1);
});

refused('R1.3 an email that is not an address (no @)', valid({ email: 'not-an-address' }), /email/);
refused('R1.3 an email that is not an address (no dot in the domain)', valid({ email: 'a@b' }), /email/);
refused('R1.3 an email that is two addresses', valid({ email: 'a@b.example,c@d.example' }), /email/);
refused('R1.3 an email with a second address after a space', valid({ email: 'a@b.example c@d.example' }), /email/);
refused('R1.3 an email wrapped in a display name', valid({ email: 'Team <a@b.example>' }), /email/);
refused('R1.3 an email holding a line feed', valid({ email: 'a@b.example\nBcc: c@d.example' }), /email/);
refused('R1.3 an email holding a carriage return', valid({ email: 'a\r@b.example' }), /email/);
refused('R1.3 an email holding a null character', valid({ email: 'a\u0000@b.example' }), /email/);
refused('R1.3 an email that is a list', valid({ email: ['a@b.example', 'c@d.example'] }), /email/);
refused('R1.3 an email that is empty', valid({ email: '' }), /email/);
refused('R1.3 an email missing', (function () { const b = valid(); delete b.email; return b; })(), /email/);
refused('R1.3 an email of 255 characters', valid({ email: 'a'.repeat(255 - '@example.com'.length) + '@example.com' }), /254/);

test('send-report: R1.3 an email of exactly 254 characters is accepted', async function () {
  const email = 'a'.repeat(254 - '@example.com'.length) + '@example.com';
  assert.strictEqual(email.length, 254);
  const r = await run(valid({ email: email }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.sends.length, 1);
  assert.deepStrictEqual(recipients(r.sends[0]), [h.TEAM]);
});

// ---- security reading, finding 3: Unicode format characters in the address ----
//
// The bidirectional overrides and isolates and the zero-width characters do
// not show, and can make an address read in a mail client as another. The
// address loses them before it is checked, so none reaches the reply-to, the
// subject or the notice.

const FORMAT_CHARACTER = /\p{Cf}/u;

// The ones the reading names: U+200B to U+200F, U+202A to U+202E, U+2066 to U+2069.
const NAMED_FORMAT_CHARACTERS = [
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2066, 0x2067, 0x2068, 0x2069
];

test('send-report: finding 3 an address carrying format characters reaches the reply-to, the subject and the notice without them', async function () {
  const typed = 'vis\u202eitor\u200b@exa\u2066mple\u2069.c\u200fom\u202c';
  const r = await run(valid({ email: typed }));
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.sends.length, 1);
  const payload = r.sends[0].payload;
  assert.strictEqual(payload.reply_to, h.VISITOR);
  assert.ok(payload.subject.indexOf(h.VISITOR) !== -1, 'the address is not in the subject as it reads: ' + JSON.stringify(payload.subject));
  assert.ok(payload.html.indexOf(h.VISITOR) !== -1, 'the address is not in the notice as it reads');
  assert.ok(!FORMAT_CHARACTER.test(payload.subject), 'the subject carries a format character: ' + JSON.stringify(payload.subject));
  assert.ok(!FORMAT_CHARACTER.test(payload.html), 'the notice carries a format character');
  assert.deepStrictEqual(recipients(r.sends[0]), [h.TEAM]);
});

test('send-report: finding 3 each format character the reading names is taken out of the address, wherever it stands', async function () {
  for (const code of NAMED_FORMAT_CHARACTERS) {
    const c = String.fromCharCode(code);
    const name = 'U+' + code.toString(16).toUpperCase();
    for (const typed of [c + h.VISITOR, 'vis' + c + 'itor@example.com', 'visitor@exam' + c + 'ple.com', h.VISITOR + c]) {
      const r = await run(valid({ email: typed }));
      assert.strictEqual(r.status, 200, name + ': ' + r.text);
      assert.strictEqual(r.sends.length, 1, name);
      assert.strictEqual(r.sends[0].payload.reply_to, h.VISITOR, name + ' is still in the reply-to');
      assert.ok(!FORMAT_CHARACTER.test(r.sends[0].payload.subject), name + ' is still in the subject');
    }
  }
});

test('send-report: finding 3 a soft hyphen, a byte order mark and a tag character are taken out of the address too', async function () {
  const typed = 'vis\u00aditor@\ufeffexample.com' + String.fromCodePoint(0xe0041);
  const r = await run(valid({ email: typed }));
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.sends[0].payload.reply_to, h.VISITOR);
});

refused('finding 3 an email that is format characters and nothing else', valid({ email: '\u200b\u202e\u2066' }), /email/);
refused('finding 3 an email that is not an address once its format characters are gone', valid({ email: 'a\u202e@\u200bb' }), /email/);
refused('finding 3 an email whose format characters hid a second address', valid({ email: 'a@b.example\u200b,\u202ec@d.example' }), /email/);

test('send-report: finding 3 the bound of 254 characters is counted on the address as it is sent', async function () {
  const plain = 'a'.repeat(254 - '@example.com'.length) + '@example.com';
  const ok = await run(valid({ email: '\u200b' + plain + '\u202e' }));
  assert.strictEqual(ok.status, 200, ok.text);
  assert.strictEqual(ok.sends[0].payload.reply_to, plain);
  const over = await run(valid({ email: 'a\u200b' + plain }));
  assert.strictEqual(over.status, 400);
  assert.strictEqual(over.sends.length, 0);
});

refused('R1.3 a missing consent', (function () { const b = valid(); delete b.consent; return b; })(), /consent/);
refused('R1.3 a consent of false', valid({ consent: false }), /consent/);
refused('R1.3 a consent written as text ("true")', valid({ consent: 'true' }), /consent/);
refused('R1.3 a consent written as the old page wrote it', valid({ consent: 'Yes - agreed to receive report and follow-up' }), /consent/);
refused('R1.3 a consent of 1', valid({ consent: 1 }), /consent/);

// ---- the subject line ----

test('send-report: the subject carries no control character and is at most 150 characters', async function () {
  const email = 'a'.repeat(254 - '@example.com'.length) + '@example.com';
  const r = await run(valid({ email: email }));
  const subject = r.sends[0].payload.subject;
  assert.ok(Array.from(subject).length <= 150, 'the subject is ' + subject.length + ' characters');
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(subject));
});
