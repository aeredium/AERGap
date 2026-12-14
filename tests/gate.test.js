'use strict';

// R3: what both functions do with any request, before the form's own check.

const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');

const table = h.load('_lib/assessment-table.js');

const FORMS = [
  {
    name: 'contact',
    handler: h.load('contact.js'),
    valid: function () { return { name: 'Ada', email: h.VISITOR, company: 'Example Ltd', type: 'Press', message: 'Hello.', website: '' }; }
  },
  {
    name: 'send-report',
    handler: h.load('send-report.js'),
    valid: function () { return { email: h.VISITOR, consent: true, answers: h.answersAll(table, 0), website: '' }; }
  }
];

const MAIL_TEXT = 'MAILSERVICE-SAID-THIS-domain-is-not-verified';
const THROWN_TEXT = 'EXCEPTION-SAID-THIS-getaddrinfo-ENOTFOUND';
const PLAIN = 'The message could not be sent';

// Runs one request with the mail stubbed and the settings given.
async function run(form, req, options) {
  const o = options || {};
  const mail = h.stubMail(o.mail);
  let result;
  let log;
  try {
    log = await h.withLog(async function () {
      result = await h.withEnv(o.env || h.goodEnv(), function () { return h.call(form.handler, req); });
    });
  } finally {
    mail.restore();
  }
  return { status: result.status, headers: result.headers, json: result.json, text: result.text, sends: mail.sends, log: log };
}

function isOneSentence(s) {
  return typeof s === 'string' && s.length > 0 && s.length < 120 && !/[\r\n]/.test(s);
}

FORMS.forEach(function (form) {
  const F = form.name + ': ';

  // ---- the baseline every refusal below is measured against ----

  test(F + 'a valid request from the site is sent, and the answer says only that', async function () {
    const r = await run(form, h.post(form.valid()));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { success: true });
    assert.strictEqual(r.sends.length, 1);
    assert.strictEqual(r.sends[0].url, 'https://api.resend.com/emails');
    assert.deepStrictEqual(r.sends[0].payload.to, [h.TEAM]);
    assert.strictEqual(r.sends[0].payload.from, h.SENDER);
  });

  test(F + 'a valid request the host has already read (req.body) is sent just the same', async function () {
    const req = h.hostReq({ headers: { 'Origin': h.SITE, 'Content-Type': 'application/json' }, body: form.valid() });
    const r = await run(form, req);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { success: true });
    assert.strictEqual(r.sends.length, 1);
    assert.deepStrictEqual(r.sends[0].payload.to, [h.TEAM]);
  });

  // ---- R3.1 ----

  ['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD'].forEach(function (method) {
    test(F + 'R3.1 ' + method + ' is refused with 405 and nothing is sent', async function () {
      const req = h.streamReq({ method: method, headers: { 'Origin': h.SITE, 'Content-Type': 'application/json' }, body: form.valid() });
      const r = await run(form, req);
      assert.strictEqual(r.status, 405);
      assert.strictEqual(r.json.success, false);
      assert.ok(isOneSentence(r.json.error));
      assert.strictEqual(r.sends.length, 0);
    });
  });

  ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx', ''].forEach(function (type) {
    test(F + 'R3.1 Content-Type "' + type + '" is refused with 415 and nothing is sent', async function () {
      const headers = { 'Origin': h.SITE };
      if (type !== '') headers['Content-Type'] = type;
      const req = h.streamReq({ method: 'POST', headers: headers, body: form.valid() });
      const r = await run(form, req);
      assert.strictEqual(r.status, 415);
      assert.strictEqual(r.json.success, false);
      assert.ok(isOneSentence(r.json.error));
      assert.strictEqual(r.sends.length, 0);
    });
  });

  test(F + 'R3.1 Content-Type "application/json; charset=utf-8" is accepted', async function () {
    const r = await run(form, h.post(form.valid(), { headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.sends.length, 1);
  });

  test(F + 'R3.1 a body of 16,385 bytes is refused with 413 by its declared length, before it is read or parsed', async function () {
    // The body is not JSON at all: were it parsed, the answer would be 400.
    const req = h.hostReq({ headers: { 'Origin': h.SITE, 'Content-Type': 'application/json' }, body: 'x'.repeat(16385) });
    const r = await run(form, req);
    assert.strictEqual(r.status, 413);
    assert.strictEqual(req.bodyTouched, false, 'the body was touched before the size was judged');
    assert.ok(isOneSentence(r.json.error));
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'R3.1 a body of 16,385 bytes with no declared length is refused with 413 as it is read, before it is parsed', async function () {
    const r = await run(form, h.post('x'.repeat(16385), { noLength: true }));
    assert.strictEqual(r.status, 413);
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'R3.1 a body that declares a small length and is larger is refused with 413 as it is read', async function () {
    const r = await run(form, h.post('x'.repeat(16385), { headers: { 'Content-Length': '10' } }));
    assert.strictEqual(r.status, 413);
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'R3.1 a body of exactly 16,384 bytes passes the size check', async function () {
    // Valid JSON padded with spaces to the bound: it must get past 413 and be sent.
    const json = JSON.stringify(form.valid());
    const padded = json + ' '.repeat(16384 - Buffer.byteLength(json));
    assert.strictEqual(Buffer.byteLength(padded), 16384);
    const r = await run(form, h.post(padded));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.sends.length, 1);
  });

  test(F + 'R3.1 a body one byte over, valid JSON padded with a space, is refused with 413', async function () {
    const json = JSON.stringify(form.valid());
    const padded = json + ' '.repeat(16385 - Buffer.byteLength(json));
    const r = await run(form, h.post(padded));
    assert.strictEqual(r.status, 413);
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'a body that is not JSON is refused with 400 and nothing is sent', async function () {
    const r = await run(form, h.post('{"email": '));
    assert.strictEqual(r.status, 400);
    assert.ok(isOneSentence(r.json.error));
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'a body the host could not parse (req.body throws) is refused with 400', async function () {
    const req = h.hostReq({ headers: { 'Origin': h.SITE, 'Content-Type': 'application/json' }, body: '{"email": ' });
    const r = await run(form, req);
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.sends.length, 0);
  });

  ['[]', '"text"', '7', 'null', 'true'].forEach(function (body) {
    test(F + 'a JSON body that is not an object (' + body + ') is refused with 400', async function () {
      const r = await run(form, h.post(body));
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.sends.length, 0);
    });
  });

  // ---- R3.2 ----

  ['https://aerpolice.com', 'https://www.aerpolice.com'].forEach(function (origin) {
    test(F + 'R3.2 POST from ' + origin + ' is allowed and the answer names that origin, not a wildcard', async function () {
      const r = await run(form, h.post(form.valid(), { headers: { 'Origin': origin } }));
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.headers['access-control-allow-origin'], origin);
      assert.match(r.headers['vary'] || '', /Origin/);
      assert.strictEqual(r.sends.length, 1);
    });

    test(F + 'R3.2 OPTIONS from ' + origin + ' gets permission for that origin', async function () {
      const req = h.streamReq({ method: 'OPTIONS', headers: { 'Origin': origin, 'Access-Control-Request-Method': 'POST' } });
      const r = await run(form, req);
      assert.ok(r.status === 204 || r.status === 200, 'status ' + r.status);
      assert.strictEqual(r.headers['access-control-allow-origin'], origin);
      assert.match(r.headers['access-control-allow-methods'] || '', /POST/);
      assert.match(r.headers['access-control-allow-headers'] || '', /Content-Type/i);
      assert.strictEqual(r.sends.length, 0);
    });
  });

  ['https://evil.example', 'http://aerpolice.com', 'https://aerpolice.com.evil.example', 'https://sub.aerpolice.com', 'https://aerpolice.com:8443', 'null', '*'].forEach(function (origin) {
    test(F + 'R3.2 POST from another origin (' + origin + ') is refused with 403, with no permission header, and nothing is sent', async function () {
      const r = await run(form, h.post(form.valid(), { headers: { 'Origin': origin } }));
      assert.strictEqual(r.status, 403);
      assert.strictEqual(r.json.success, false);
      assert.ok(isOneSentence(r.json.error));
      assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
      assert.strictEqual(r.sends.length, 0);
    });

    test(F + 'R3.2 OPTIONS from another origin (' + origin + ') gets no permission', async function () {
      const req = h.streamReq({ method: 'OPTIONS', headers: { 'Origin': origin, 'Access-Control-Request-Method': 'POST' } });
      const r = await run(form, req);
      assert.strictEqual(r.status, 403);
      assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
      assert.strictEqual(r.headers['access-control-allow-methods'], undefined);
      assert.strictEqual(r.headers['access-control-allow-headers'], undefined);
      assert.strictEqual(r.sends.length, 0);
    });
  });

  test(F + 'R3.2 POST with no Origin is refused with 403 and nothing is sent', async function () {
    const req = h.streamReq({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: form.valid() });
    const r = await run(form, req);
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'R3.2 OPTIONS with no Origin gets no permission', async function () {
    const r = await run(form, h.streamReq({ method: 'OPTIONS', headers: {} }));
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'R3.2 no answer of any kind carries the wildcard', async function () {
    const requests = [
      h.post(form.valid()),
      h.post(form.valid(), { headers: { 'Origin': 'https://evil.example' } }),
      h.streamReq({ method: 'OPTIONS', headers: { 'Origin': h.SITE } }),
      h.streamReq({ method: 'OPTIONS', headers: { 'Origin': 'https://evil.example' } }),
      h.streamReq({ method: 'GET', headers: {} })
    ];
    for (const req of requests) {
      const r = await run(form, req);
      assert.notStrictEqual(r.headers['access-control-allow-origin'], '*');
    }
  });

  test(F + 'R3.2 an origin listed in ALLOWED_ORIGINS is allowed, and one not listed stays refused', async function () {
    const env = h.goodEnv({ ALLOWED_ORIGINS: 'https://preview-one.example , https://preview-two.example/' });
    const ok1 = await run(form, h.post(form.valid(), { headers: { 'Origin': 'https://preview-one.example' } }), { env: env });
    assert.strictEqual(ok1.status, 200);
    assert.strictEqual(ok1.headers['access-control-allow-origin'], 'https://preview-one.example');
    const ok2 = await run(form, h.post(form.valid(), { headers: { 'Origin': 'https://preview-two.example' } }), { env: env });
    assert.strictEqual(ok2.status, 200);
    const site = await run(form, h.post(form.valid()), { env: env });
    assert.strictEqual(site.status, 200, 'the site itself must stay allowed');
    const no = await run(form, h.post(form.valid(), { headers: { 'Origin': 'https://preview-three.example' } }), { env: env });
    assert.strictEqual(no.status, 403);
    assert.strictEqual(no.sends.length, 0);
  });

  test(F + 'R3.2 a wildcard or "null" written into ALLOWED_ORIGINS lets nobody in', async function () {
    const env = h.goodEnv({ ALLOWED_ORIGINS: '*, null, https://*.example' });
    for (const origin of ['*', 'null', 'https://evil.example', 'https://*.example']) {
      const r = await run(form, h.post(form.valid(), { headers: { 'Origin': origin } }), { env: env });
      assert.strictEqual(r.status, 403, 'origin ' + origin);
      assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
      assert.strictEqual(r.sends.length, 0);
    }
  });

  // ---- R3.3 ----

  test(F + 'R3.3 a filled trap field is answered exactly as a success and nothing is sent', async function () {
    const honest = await run(form, h.post(form.valid()));
    const body = form.valid();
    body.website = 'https://spam.example';
    const trapped = await run(form, h.post(body));
    assert.strictEqual(trapped.sends.length, 0, 'a trapped request was sent');
    assert.strictEqual(trapped.status, honest.status);
    assert.strictEqual(trapped.text, honest.text);
    assert.deepStrictEqual(trapped.headers, honest.headers);
    assert.strictEqual(honest.sends.length, 1);
  });

  test(F + 'R3.3 a filled trap is answered as a success even when the rest of the request would be refused', async function () {
    const r = await run(form, h.post({ website: 'x', email: 'not-an-address', surprise: 1 }));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { success: true });
    assert.strictEqual(r.sends.length, 0);
  });

  test(F + 'R3.3 a trap field filled with something that is not text is trapped too', async function () {
    for (const filled of [1, true, ['x'], { a: 1 }, ' ']) {
      const body = form.valid();
      body.website = filled;
      const r = await run(form, h.post(body));
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.sends.length, 0, 'sent with website = ' + JSON.stringify(filled));
    }
  });

  test(F + 'R3.3 a request without the trap field at all, as an older copy of the page posts, is still sent', async function () {
    const body = form.valid();
    delete body.website;
    const r = await run(form, h.post(body));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.sends.length, 1);
  });

  // ---- R3.4 ----

  test(F + "R3.4 when the mail service fails with a text, the text is not in the answer; it is in the log", async function () {
    const r = await run(form, h.post(form.valid()), { mail: { fail: { status: 403, body: { name: 'validation_error', message: MAIL_TEXT } } } });
    assert.strictEqual(r.status, 502);
    assert.deepStrictEqual(r.json, { success: false, error: PLAIN });
    assert.ok(r.text.indexOf(MAIL_TEXT) === -1, "the mail service's text is in the answer");
    assert.ok(r.text.indexOf('validation_error') === -1, "the mail service's error name is in the answer");
    assert.ok(r.log.join('\n').indexOf(MAIL_TEXT) !== -1, "the mail service's text is not in the log");
  });

  test(F + "R3.4 when the send throws, the exception's text is not in the answer; it is in the log", async function () {
    const r = await run(form, h.post(form.valid()), { mail: { throws: THROWN_TEXT } });
    assert.ok(r.status === 500 || r.status === 502, 'status ' + r.status);
    assert.deepStrictEqual(r.json, { success: false, error: PLAIN });
    assert.ok(r.text.indexOf(THROWN_TEXT) === -1, "the exception's text is in the answer");
    assert.ok(r.log.join('\n').indexOf(THROWN_TEXT) !== -1, "the exception's text is not in the log");
  });

  test(F + "R3.4 the log of a failure carries neither the visitor's message nor the key", async function () {
    const body = form.valid();
    const marker = 'VISITOR-WROTE-THIS';
    if (form.name === 'contact') body.message = marker;
    const r = await run(form, h.post(body), { mail: { fail: { status: 500, body: { message: MAIL_TEXT } } } });
    const log = r.log.join('\n');
    assert.ok(log.indexOf(marker) === -1, "the visitor's message is in the log");
    assert.ok(log.indexOf('stand-in-not-a-key') === -1, "the key's value is in the log");
    assert.ok(r.text.indexOf('stand-in-not-a-key') === -1, "the key's value is in the answer");
  });

  test(F + 'R3.4 a success tells the caller nothing but that it was sent', async function () {
    const r = await run(form, h.post(form.valid()));
    assert.deepStrictEqual(Object.keys(r.json), ['success']);
  });

  // ---- R3.5 ----

  ['REPORT_FROM', 'TEAM_EMAIL', 'RESEND_API_KEY'].forEach(function (setting) {
    test(F + 'R3.5 with ' + setting + ' missing nothing is sent and the answer is 500 with the plain sentence', async function () {
      const env = h.goodEnv();
      env[setting] = undefined;
      const r = await run(form, h.post(form.valid()), { env: env });
      assert.strictEqual(r.status, 500);
      assert.deepStrictEqual(r.json, { success: false, error: PLAIN });
      assert.strictEqual(r.sends.length, 0);
      assert.ok(r.log.join('\n').indexOf(setting) !== -1, 'the log does not name the missing setting');
    });

    test(F + 'R3.5 with ' + setting + ' empty or blank nothing is sent either', async function () {
      const env = h.goodEnv();
      env[setting] = '   ';
      const r = await run(form, h.post(form.valid()), { env: env });
      assert.strictEqual(r.status, 500);
      assert.strictEqual(r.sends.length, 0);
    });
  });

  test(F + 'R3.5 there is no fallback sender: every send is from REPORT_FROM', async function () {
    const r = await run(form, h.post(form.valid()));
    r.sends.forEach(function (s) {
      assert.strictEqual(s.payload.from, h.SENDER);
      assert.ok(String(s.payload.from).indexOf('resend.dev') === -1);
    });
  });
});

test('the source of the functions holds no fallback sender and no wildcard', function () {
  const fs = require('node:fs');
  const path = require('node:path');
  ['contact.js', 'send-report.js', path.join('_lib', 'gate.js')].forEach(function (file) {
    const src = fs.readFileSync(path.join(h.API_DIR, file), 'utf8');
    assert.ok(src.indexOf('resend.dev') === -1, file + ' names a fallback sender');
    assert.ok(!/Access-Control-Allow-Origin['"],\s*['"]\*/.test(src), file + ' sets the wildcard');
  });
});
