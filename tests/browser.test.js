'use strict';

// The pages in a headless browser, from a local static server (brief PF1,
// section 3, last item): after the edit each page still unpacks and renders,
// the form and the report are there, and the trap field is not reachable by
// Tab. The two forms are also sent once each, to the real functions with the
// mail service stubbed, so the page and the function are held to each other.
//
// No dependency. The browser is driven over its own debugging protocol with
// Node's own WebSocket, which Node has from version 22.
//
// The browser is a Chrome, Chromium or Edge already on the machine: the one
// named by CHROME_BIN, or the first found in the usual places. With none, or
// with a Node older than 22, these tests are SKIPPED and say so: a skip is
// not a pass, and the run's summary counts it.
//
// The local server is this test's reading of the host, not the host: it
// serves the repository's files, leaves out what .vercelignore names, and
// applies vercel.json's rewrites to a path as written or decoded.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const h = require('./helpers');

const TAB_PRESSES = 150;

function findBrowser() {
  if (process.env.CHROME_BIN) return fs.existsSync(process.env.CHROME_BIN) ? process.env.CHROME_BIN : null;
  const places = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const p of places) { if (fs.existsSync(p)) return p; }
  return null;
}

const BROWSER = findBrowser();
const SKIP = typeof WebSocket !== 'function'
  ? 'SKIPPED: this Node has no WebSocket of its own (needs Node 22 or later)'
  : (BROWSER === null ? 'SKIPPED: no headless browser found (name one with CHROME_BIN)' : false);

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// ---- the local server ----

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8'
};

function ignoreRules() {
  return fs.readFileSync(path.join(h.ROOT, '.vercelignore'), 'utf8')
    .split('\n').map(function (l) { return l.trim(); })
    .filter(function (l) { return l && l[0] !== '#'; })
    .map(function (l) { return l.replace(/^\//, '').replace(/\/$/, ''); });
}

function ignored(rel) {
  return ignoreRules().some(function (r) { return rel === r || rel.indexOf(r + '/') === 0; });
}

function fileFor(urlPath) {
  const rewrites = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'vercel.json'), 'utf8')).rewrites || [];
  const forms = [urlPath];
  try { forms.push(decodeURIComponent(urlPath)); } catch (e) { /* keep the raw form only */ }
  const tryFile = function (p) {
    const rel = path.normalize((p === '/' ? '/index.html' : p)).replace(/^[\\/]+/, '');
    if (rel.indexOf('..') !== -1 || rel.indexOf('api') === 0 || rel[0] === '.' || ignored(rel.split(path.sep).join('/'))) return null;
    const full = path.join(h.ROOT, rel);
    return fs.existsSync(full) && fs.statSync(full).isFile() ? full : null;
  };
  for (const f of forms) { const hit = tryFile(f); if (hit) return hit; }
  for (const rule of rewrites) {
    if (forms.indexOf(rule.source) !== -1) { const hit = tryFile(rule.destination); if (hit) return hit; }
  }
  return null;
}

// Serves the site and the two functions. Records every POST to a function.
function startServer() {
  const posts = [];
  const handlers = { '/api/contact': h.load('contact.js'), '/api/send-report': h.load('send-report.js') };
  const server = http.createServer(function (req, res) {
    const urlPath = req.url.split('?')[0];
    if (handlers[urlPath]) {
      // Keep a copy of what the page posted, then hand the request on unread.
      const chunks = [];
      req.on('data', function (c) { chunks.push(c); });
      const record = { path: urlPath, origin: req.headers.origin, contentType: req.headers['content-type'], text: null, status: null };
      posts.push(record);
      req.on('end', function () { record.text = Buffer.concat(chunks).toString('utf8'); });
      res.on('finish', function () { record.status = res.statusCode; });
      Promise.resolve(handlers[urlPath](req, res)).catch(function () {
        if (!res.headersSent) { res.statusCode = 500; res.end(); }
      });
      return;
    }
    const file = fileFor(urlPath);
    if (file === null) { res.statusCode = 404; res.end('not found'); return; }
    res.statusCode = 200;
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      const base = 'http://127.0.0.1:' + server.address().port;
      resolve({ base: base, posts: posts, close: function () { return new Promise(function (r) { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); } });
    });
  });
}

// ---- the browser ----

function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pf1-browser-'));
  const args = ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1280,900', 'about:blank'];
  if (typeof process.getuid === 'function' && process.getuid() === 0) args.unshift('--no-sandbox');
  const child = spawn(BROWSER, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const stop = function () {
    try { child.kill(); } catch (e) { /* already gone */ }
    return sleep(300).then(function () {
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* the system clears it */ }
    });
  };
  return new Promise(function (resolve, reject) {
    let err = '';
    const timer = setTimeout(function () { stop(); reject(new Error('the browser did not start: ' + err.slice(0, 400))); }, 20000);
    child.stderr.on('data', function (d) {
      err += d.toString('utf8');
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(timer); resolve({ ws: m[1], stop: stop }); }
    });
    child.on('error', function (e) { clearTimeout(timer); reject(e); });
    child.on('exit', function (code) { clearTimeout(timer); reject(new Error('the browser exited at once, code ' + code + ': ' + err.slice(0, 400))); });
  });
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let next = 1;
  const waiting = new Map();
  ws.addEventListener('message', function (ev) {
    const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
    const msg = JSON.parse(text);
    if (msg.id && waiting.has(msg.id)) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message)); else w.resolve(msg.result);
    }
  });
  const send = function (method, params, sessionId) {
    const id = next++;
    const frame = { id: id, method: method, params: params || {} };
    if (sessionId) frame.sessionId = sessionId;
    return new Promise(function (resolve, reject) {
      waiting.set(id, { resolve: resolve, reject: reject });
      ws.send(JSON.stringify(frame));
    });
  };
  return new Promise(function (resolve, reject) {
    ws.addEventListener('open', function () { resolve({ send: send, close: function () { ws.close(); } }); });
    ws.addEventListener('error', function () { reject(new Error('could not reach the browser at ' + wsUrl)); });
  });
}

// Opens a page and gives the means to ask it things.
async function openPage(cdp, url) {
  const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const attached = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const sid = attached.sessionId;
  await cdp.send('Page.enable', {}, sid);
  await cdp.send('Runtime.enable', {}, sid);
  try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sid); } catch (e) { /* older browsers */ }
  await cdp.send('Page.navigate', { url: url }, sid);

  const evaluate = async function (expression) {
    const r = await cdp.send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true }, sid);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('the page threw: ' + ((d.exception && d.exception.description) || d.text));
    }
    return r.result.value;
  };
  const until = async function (expression, what, ms) {
    const end = Date.now() + (ms || 20000);
    let last;
    while (Date.now() < end) {
      try { last = await evaluate(expression); } catch (e) { last = undefined; }
      if (last) return last;
      await sleep(100);
    }
    throw new Error('timed out waiting for: ' + what);
  };
  const pressTab = async function () {
    const key = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, key), sid);
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, key), sid);
  };
  const close = function () { return cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(function () {}); };
  return { evaluate: evaluate, until: until, pressTab: pressTab, close: close };
}

// What has the focus, in a few words.
const ACTIVE = '(function () { var a = document.activeElement; if (!a) return "none";'
  + ' return a.tagName.toLowerCase() + (a.id ? "#" + a.id : "") + (a.getAttribute("name") ? "[name=" + a.getAttribute("name") + "]" : ""); })()';

// The bundle has unpacked: the loader's own markers are gone and it reported no error.
const UNPACKED = '(function () { return !document.querySelector(\'script[type="__bundler/template"]\')'
  + ' && !document.getElementById("__bundler_loading") && !!document.body && document.body.children.length > 0; })()';
const NO_BUNDLE_ERROR = '!document.getElementById("__bundler_err")';

// The trap as the browser sees it.
function trapState(selector) {
  return '(function () { var t = document.querySelector(' + JSON.stringify(selector) + '); if (!t) return null;'
    + ' var r = t.getBoundingClientRect(); var w = t.parentElement; var wr = w.getBoundingClientRect();'
    + ' return { tabindex: t.getAttribute("tabindex"), tabIndex: t.tabIndex, ariaHidden: t.getAttribute("aria-hidden"),'
    + ' autocomplete: t.getAttribute("autocomplete"), value: t.value, right: r.right, wrapperRight: wr.right,'
    + ' wrapperAriaHidden: w.getAttribute("aria-hidden"), wrapperWidth: wr.width, wrapperHeight: wr.height,'
    + ' labels: t.labels ? t.labels.length : 0, pageScrollWidth: document.documentElement.scrollWidth, pageClientWidth: document.documentElement.clientWidth }; })()';
}

function checkTrapState(s) {
  assert.ok(s, 'the trap field is not in the rendered page');
  assert.strictEqual(s.tabindex, '-1');
  assert.strictEqual(s.tabIndex, -1);
  assert.strictEqual(s.ariaHidden, 'true');
  assert.strictEqual(s.wrapperAriaHidden, 'true');
  assert.strictEqual(s.autocomplete, 'off');
  assert.strictEqual(s.value, '');
  assert.strictEqual(s.labels, 0, 'a label leads to the trap');
  assert.ok(s.wrapperRight < 0, 'the trap is not out of sight: its wrapper ends at x = ' + s.wrapperRight);
  assert.ok(s.wrapperWidth <= 1 && s.wrapperHeight <= 1, 'the trap\'s wrapper is larger than a point');
}

// Presses Tab many times from the top of the page; gives what had the focus after each.
async function tabWalk(page) {
  await page.evaluate('(function () { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); window.scrollTo(0, 0); return true; })()');
  const seen = [];
  for (let i = 0; i < TAB_PRESSES; i++) {
    await page.pressTab();
    seen.push(await page.evaluate(ACTIVE));
  }
  return seen;
}

// Runs fn with a server, a browser, the mail stubbed and the settings of a working host.
async function withSite(fn) {
  const site = await startServer();
  const mail = h.stubMail();
  let browser = null;
  let cdp = null;
  try {
    browser = await startBrowser();
    cdp = await connect(browser.ws);
    await h.withEnv(h.goodEnv({ ALLOWED_ORIGINS: site.base }), function () {
      return fn({ base: site.base, posts: site.posts, sends: mail.sends, cdp: cdp });
    });
  } finally {
    mail.restore();
    if (cdp) cdp.close();
    if (browser) await browser.stop();
    await site.close();
  }
}

// ---- the tests ----

test('browser: the local server serves the site as the tests read the host', { skip: SKIP }, async function () {
  await withSite(async function (s) {
    const get = function (p) {
      return new Promise(function (resolve, reject) {
        http.get(s.base + p, function (res) { res.resume(); res.on('end', function () { resolve(res.statusCode); }); }).on('error', reject);
      });
    };
    assert.strictEqual(await get('/'), 200);
    assert.strictEqual(await get('/Containment%20Line.dc.html'), 200);
    assert.strictEqual(await get('/Containment_Line_dc.html'), 200);
    assert.strictEqual(await get('/privacy.html'), 200);
    assert.strictEqual(await get('/index_orig.html'), 404);
    assert.strictEqual(await get('/SPEC.md'), 404);
    assert.strictEqual(await get('/tests/helpers.js'), 404);
  });
});

['index.html', 'about.html', 'platform.html'].forEach(function (file) {
  test('browser: ' + file + ' still unpacks and renders, and links the assessment under the linked name', { skip: SKIP, timeout: 120000 }, async function () {
    await withSite(async function (s) {
      const page = await openPage(s.cdp, s.base + '/' + file);
      await page.until(UNPACKED, file + ' to unpack');
      await sleep(500);
      assert.strictEqual(await page.evaluate(NO_BUNDLE_ERROR), true, 'the bundle reported an error');
      assert.ok(await page.evaluate('document.querySelectorAll(\'a[href="Containment%20Line.dc.html"]\').length') > 0);
      assert.ok(await page.evaluate('document.body.innerText.length') > 200, 'the page rendered almost no text');
      await page.close();
    });
  });
});

test('browser: privacy.html renders and says nothing of a mailed report', { skip: SKIP, timeout: 120000 }, async function () {
  await withSite(async function (s) {
    const page = await openPage(s.cdp, s.base + '/privacy.html');
    const text = await page.until('document.readyState === "complete" && document.body.textContent', 'privacy.html to load');
    assert.ok(text.indexOf('To unlock your containment report on the page.') !== -1);
    assert.ok(text.indexOf('report emails') === -1);
    await page.close();
  });
});

test('browser: the assessment, under its linked name: it renders, Tab never reaches the trap, the form posts numbers, one message goes to the team, the report opens', { skip: SKIP, timeout: 180000 }, async function () {
  await withSite(async function (s) {
    const page = await openPage(s.cdp, s.base + '/Containment%20Line.dc.html');

    // It unpacks and renders: twelve questions of three options, the form, the place of the report.
    await page.until(UNPACKED, 'the assessment to unpack');
    await page.until('document.querySelectorAll(".opt").length === 36 && !!document.querySelector("#gateForm")', 'the assessment to render its questions and its form');
    assert.strictEqual(await page.evaluate(NO_BUNDLE_ERROR), true, 'the bundle reported an error');
    assert.strictEqual(await page.evaluate('!!document.querySelector("#gateEmail") && !!document.querySelector("#gateConsent") && !!document.querySelector("#report") && !!document.querySelector("#reportInner")'), true);
    assert.strictEqual(await page.evaluate('document.querySelectorAll(".chip").length'), 6);

    // The trap, as rendered.
    checkTrapState(await page.evaluate(trapState('#gateForm input[name="website"]')));

    // Answer every question with its first option and reveal the result, so the form is on show.
    await page.evaluate('(function () { document.querySelectorAll(\'.opt[data-o="0"]\').forEach(function (o) { o.click(); }); document.querySelector("#revealBtn").click(); return true; })()');
    await page.until('document.querySelector("#results").classList.contains("show")', 'the result to show');
    await sleep(800);

    // Tab through the page. The walk must reach the form's own fields, or it proves nothing.
    const seen = await tabWalk(page);
    assert.ok(seen.indexOf('input#gateEmail') !== -1, 'Tab never reached the email field, so the walk proves nothing. Seen: ' + Array.from(new Set(seen)).join(', '));
    assert.ok(seen.indexOf('input#gateConsent') !== -1, 'Tab never reached the consent box');
    seen.forEach(function (what) {
      assert.ok(what.indexOf('gateWebsite') === -1 && what.indexOf('[name=website]') === -1, 'Tab reached the trap field');
    });
    assert.strictEqual(await page.evaluate('document.querySelector("#gateWebsite").value'), '', 'the walk left something in the trap');

    // Fill the form as a person does and send it.
    await page.evaluate('(function () { document.querySelector("#gateEmail").value = ' + JSON.stringify(h.VISITOR) + '; document.querySelector("#gateConsent").checked = true; document.querySelector("#gateForm").requestSubmit(); return true; })()');
    await page.until('document.querySelector("#report").classList.contains("show") && document.querySelector("#reportInner").children.length > 0', 'the report to open on the page');

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !(s.posts.length === 1 && s.posts[0].status !== null)) await sleep(100);
    assert.strictEqual(s.posts.length, 1, 'expected one POST to the function');
    const post = s.posts[0];
    assert.strictEqual(post.path, '/api/send-report');
    assert.strictEqual(post.origin, s.base, 'the browser did not name the page\'s origin');
    assert.match(post.contentType || '', /^application\/json/);
    const body = JSON.parse(post.text);
    assert.deepStrictEqual(Object.keys(body).sort(), ['answers', 'consent', 'email', 'website']);
    assert.strictEqual(body.email, h.VISITOR);
    assert.strictEqual(body.consent, true);
    assert.strictEqual(body.website, '');
    assert.strictEqual(body.answers.length, 12);
    body.answers.forEach(function (a) {
      assert.ok(Array.isArray(a) && a.length === 3 && a.every(Number.isInteger), 'an answer is not three whole numbers');
      assert.strictEqual(a[2], 0);
    });
    assert.strictEqual(post.status, 200, 'the function refused what the page posted');

    // One message, to the team, with the server's own score.
    assert.strictEqual(s.sends.length, 1);
    assert.deepStrictEqual(s.sends[0].payload.to, [h.TEAM]);
    assert.strictEqual(s.sends[0].payload.reply_to, h.VISITOR);
    assert.match(s.sends[0].payload.subject, /100\/100 \(Safe\)/);

    // The page says the report is unlocked below, and nothing of a copy; the report is there.
    const note = await page.until('document.querySelector("#gateNote").textContent', 'the note');
    assert.strictEqual(note.trim(), 'Report unlocked below.');
    const report = await page.evaluate('document.querySelector("#reportInner").textContent');
    assert.ok(report.indexOf('Your containment line, layer by layer') !== -1, 'the report\'s title is not on the page');
    assert.ok(report.indexOf(h.VISITOR) !== -1, 'the report is not prepared for the visitor');
    assert.strictEqual(await page.evaluate('document.querySelectorAll("#reportInner .layer").length'), 6);
    await page.close();
  });
});

test('browser: the assessment with an agent type chosen posts it under agentType, and the function takes it', { skip: SKIP, timeout: 180000 }, async function () {
  await withSite(async function (s) {
    const page = await openPage(s.cdp, s.base + '/Containment_Line_dc.html');
    await page.until('document.querySelectorAll(".opt").length === 36 && !!document.querySelector("#gateForm")', 'the assessment to render');
    await page.evaluate('(function () { document.querySelectorAll(".chip")[3].click(); document.querySelectorAll(\'.opt[data-o="2"]\').forEach(function (o) { o.click(); }); document.querySelector("#revealBtn").click(); return true; })()');
    await page.until('document.querySelector("#results").classList.contains("show")', 'the result to show');
    await page.evaluate('(function () { document.querySelector("#gateEmail").value = ' + JSON.stringify(h.VISITOR) + '; document.querySelector("#gateConsent").checked = true; document.querySelector("#gateForm").requestSubmit(); return true; })()');
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !(s.posts.length === 1 && s.posts[0].status !== null)) await sleep(100);
    assert.strictEqual(s.posts.length, 1);
    const body = JSON.parse(s.posts[0].text);
    assert.strictEqual(body.agentType, 'RAG-heavy / news-driven');
    assert.strictEqual(s.posts[0].status, 200);
    assert.strictEqual(s.sends.length, 1);
    assert.match(s.sends[0].payload.subject, /- 0\/100 \(Unsafe\)/);
    assert.ok(s.sends[0].payload.html.indexOf('RAG-heavy / news-driven') !== -1);
    await page.close();
  });
});

// Security reading, finding 2. The address is typed as a visitor could type it:
// markup with no space in it, which the page's old check let through and the
// report then wrote into the page, where it ran.
test('browser: finding 2 an address that is markup is refused by the assessment page: nothing of it runs, the report stays shut, nothing is posted', { skip: SKIP, timeout: 180000 }, async function () {
  await withSite(async function (s) {
    const page = await openPage(s.cdp, s.base + '/Containment_Line_dc.html');
    await page.until('document.querySelectorAll(".opt").length === 36 && !!document.querySelector("#gateForm")', 'the assessment to render');
    // Everything else a person does is done, so only the address stands between the form and the report.
    await page.evaluate('(function () { document.querySelectorAll(\'.opt[data-o="0"]\').forEach(function (o) { o.click(); }); document.querySelector("#revealBtn").click(); return true; })()');
    await page.until('document.querySelector("#results").classList.contains("show")', 'the result to show');
    const address = '<img/src=x/onerror=window.__findingTwoRan=1>@a.b';
    await page.evaluate('(function () { document.querySelector("#gateEmail").value = ' + JSON.stringify(address) + '; document.querySelector("#gateConsent").checked = true; document.querySelector("#gateForm").requestSubmit(); return true; })()');
    assert.strictEqual(await page.evaluate('document.querySelector("#gateEmail").value'), address, 'the browser did not keep the address as typed, so the test proves nothing');
    // Time for an image that should not be there to fail to load and run its handler.
    await sleep(1500);
    assert.strictEqual((await page.evaluate('document.querySelector("#gateNote").textContent')).trim(), 'Enter a valid work email to generate the report.');
    assert.strictEqual(await page.evaluate('typeof window.__findingTwoRan'), 'undefined', 'markup typed as an address ran in the page');
    assert.strictEqual(await page.evaluate('document.querySelectorAll("#reportInner img").length'), 0, 'markup typed as an address is in the report');
    assert.strictEqual(await page.evaluate('document.querySelector("#report").classList.contains("show")'), false, 'the report opened for an address that is not one');
    assert.strictEqual(s.posts.length, 0, 'the page posted an address that is not one');
    assert.strictEqual(s.sends.length, 0);
    await page.close();
  });
});

test('browser: the contact page: it renders, Tab never reaches the trap, the form posts, one message goes to the team', { skip: SKIP, timeout: 180000 }, async function () {
  await withSite(async function (s) {
    const page = await openPage(s.cdp, s.base + '/contact.html');
    await page.until(UNPACKED, 'the contact page to unpack');
    await page.until('!!document.querySelector("form #name") && typeof handleSubmit === "function"', 'the contact form to render');
    assert.strictEqual(await page.evaluate(NO_BUNDLE_ERROR), true, 'the bundle reported an error');
    await sleep(800);

    checkTrapState(await page.evaluate(trapState('form input[name="website"]')));

    const seen = await tabWalk(page);
    ['input#name[name=name]', 'input#email[name=email]', 'input#company[name=company]', 'select#type[name=type]', 'textarea#msg[name=msg]'].forEach(function (field) {
      assert.ok(seen.indexOf(field) !== -1, 'Tab never reached ' + field + ', so the walk proves nothing. Seen: ' + Array.from(new Set(seen)).join(', '));
    });
    seen.forEach(function (what) {
      assert.ok(what.indexOf('[name=website]') === -1, 'Tab reached the trap field');
    });

    await page.evaluate('(function () { var f = document.querySelector("form"); f.querySelector("#name").value = "Ada Lovelace"; f.querySelector("#email").value = ' + JSON.stringify(h.VISITOR) + '; f.querySelector("#company").value = "Example Ltd"; f.querySelector("#msg").value = "We run agents."; f.requestSubmit(); return true; })()');
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !(s.posts.length === 1 && s.posts[0].status !== null)) await sleep(100);
    assert.strictEqual(s.posts.length, 1, 'expected one POST to the function');
    assert.strictEqual(s.posts[0].path, '/api/contact');
    const body = JSON.parse(s.posts[0].text);
    assert.deepStrictEqual(Object.keys(body).sort(), ['company', 'email', 'message', 'name', 'type', 'website']);
    assert.strictEqual(body.website, '');
    assert.strictEqual(body.type, 'Design partner');
    assert.strictEqual(s.posts[0].status, 200, 'the function refused what the page posted');
    assert.strictEqual(s.sends.length, 1);
    assert.deepStrictEqual(s.sends[0].payload.to, [h.TEAM]);
    assert.strictEqual(s.sends[0].payload.reply_to, h.VISITOR);
    await page.until('document.querySelector(".note").textContent === "Thanks. We will be in touch."', 'the page to say it was sent');
    await page.close();
  });
});
