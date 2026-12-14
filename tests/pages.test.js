'use strict';

// The pages, read without a browser: each bundle still unpacks, its scripts
// still compile, the trap field is in both forms as R3.3 asks, the sentences
// of R1.5 and R1.6 are the true ones, every link resolves from the repository
// alone (R5.2), and what is not the site is kept out of what is served (R5.3).
//
// What only a browser can show (the page renders, the report opens, Tab never
// reaches the trap) is in tests/browser.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const h = require('./helpers');

const contact = h.load('contact.js');

const templates = {};
h.BUNDLE_PAGES.forEach(function (file) { templates[file] = null; });

function template(file) {
  if (templates[file] === null) templates[file] = h.unpack(file);
  return templates[file];
}

// ---- each page still unpacks ----

h.BUNDLE_PAGES.forEach(function (file) {
  test('pages: ' + file + ' still unpacks: the manifest and the template are valid JSON, the template is a document', function () {
    const html = fs.readFileSync(path.join(h.ROOT, file), 'utf8');
    const open = '<script type="__bundler/manifest">';
    const start = html.indexOf(open);
    assert.ok(start !== -1, 'no manifest');
    const manifest = JSON.parse(html.slice(start + open.length, html.indexOf('</script>', start)));
    assert.ok(manifest && typeof manifest === 'object');
    const t = template(file);
    assert.match(t, /^<!DOCTYPE html>/i);
    assert.match(t, /<\/html>\s*$/);
    // Every script the template loads from the bundle is in the manifest.
    const re = /<script src="([^"]*)">/g;
    let m;
    while ((m = re.exec(t)) !== null) assert.ok(manifest[m[1]], 'the template loads a script the manifest does not hold: ' + m[1]);
  });
});

// The two bundle pages this work edits: their scripts must still compile.
['contact.html', 'Containment_Line_dc.html'].forEach(function (file) {
  test('pages: ' + file + ' was edited inside its bundle: its inline scripts still compile', function () {
    const t = template(file);
    const plain = h.scriptsOf(t, '');
    assert.ok(plain.length > 0, 'no inline script found in ' + file);
    plain.forEach(function (code, i) {
      assert.doesNotThrow(function () { new vm.Script(code); }, 'inline script ' + i + ' of ' + file + ' does not compile');
    });
    h.scriptsOf(t, ' type="text/x-dc"[^>]*').forEach(function (code) {
      assert.doesNotThrow(function () { new vm.Script('class DCLogic {}\n' + code); }, 'the page script of ' + file + ' does not compile');
    });
  });
});

// ---- R3.3: the trap field ----

function inputTags(fragment) {
  return fragment.match(/<input\b[^>]*>/g) || [];
}

function attr(tag, name) {
  const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag);
  return m ? m[1] : null;
}

function formOf(t, openPattern) {
  const m = new RegExp('<form\\b' + openPattern + '[^>]*>[\\s\\S]*?</form>').exec(t);
  assert.ok(m, 'the form is not in the page');
  return m[0];
}

function checkTrap(form) {
  const traps = inputTags(form).filter(function (tag) { return attr(tag, 'name') === 'website'; });
  assert.strictEqual(traps.length, 1, 'expected one trap field named "website"');
  const trap = traps[0];
  assert.strictEqual(attr(trap, 'tabindex'), '-1', 'the trap is in the tab order');
  assert.strictEqual(attr(trap, 'aria-hidden'), 'true', 'the trap is not marked aria-hidden');
  assert.strictEqual(attr(trap, 'autocomplete'), 'off', 'the trap does not have autocomplete off');
  assert.strictEqual(attr(trap, 'value'), '', 'the trap does not start empty');
  assert.notStrictEqual(attr(trap, 'type'), 'hidden');
  assert.strictEqual(attr(trap, 'required'), null);
  assert.strictEqual(attr(trap, 'autofocus'), null);
  // It sits in a wrapper that is itself aria-hidden and out of sight, and no label leads to it.
  const at = form.indexOf(trap);
  const before = form.slice(0, at);
  const wrapper = before.slice(before.lastIndexOf('<div'));
  assert.match(wrapper, /^<div aria-hidden="true" style="[^"]*position:absolute[^"]*left:-10000px[^"]*overflow:hidden[^"]*">$/, 'the trap is not directly inside an aria-hidden wrapper out of sight');
  const id = attr(trap, 'id');
  assert.ok(form.indexOf('for="' + id + '"') === -1, 'a label leads to the trap');
  assert.strictEqual(attr(trap, 'placeholder'), null);
  assert.strictEqual(attr(trap, 'aria-label'), null);
  return trap;
}

test('pages: R3.3 the assessment\'s form carries the trap field, out of sight, out of the tab order, aria-hidden, autocomplete off', function () {
  const form = formOf(template('Containment_Line_dc.html'), '[^>]*id="gateForm"');
  const trap = checkTrap(form);
  assert.strictEqual(attr(trap, 'id'), 'gateWebsite');
});

test('pages: R3.3 the contact form carries the trap field, out of sight, out of the tab order, aria-hidden, autocomplete off', function () {
  const form = formOf(template('contact.html'), '[^>]*onsubmit=');
  checkTrap(form);
});

test('pages: R3.3 both pages post the trap field under the key "website"', function () {
  assert.ok(template('Containment_Line_dc.html').indexOf("website: trap ? trap.value : ''") !== -1);
  assert.ok(template('contact.html').indexOf('website:f.website.value') !== -1);
});

// ---- the contact page and the function agree ----

test('pages: the contact page posts the keys the function takes, to the function', function () {
  const t = template('contact.html');
  const m = /var payload=\{([^}]*)\};/.exec(t);
  assert.ok(m, 'the page no longer builds its payload');
  const keys = m[1].split(',').map(function (part) { return part.split(':')[0].trim(); }).sort();
  assert.deepStrictEqual(keys, ['company', 'email', 'message', 'name', 'type', 'website']);
  assert.ok(t.indexOf("fetch('/api/contact'") !== -1);
  assert.ok(t.indexOf("headers:{'Content-Type':'application/json'}") !== -1);
});

test('pages: the five types the contact page offers are the five the function takes', function () {
  const form = formOf(template('contact.html'), '[^>]*onsubmit=');
  const select = /<select\b[^>]*name="type"[^>]*>([\s\S]*?)<\/select>/.exec(form);
  assert.ok(select, 'the page no longer offers a type');
  const offered = [];
  const re = /<option(?:\s+value="([^"]*)")?[^>]*>([^<]*)<\/option>/g;
  let m;
  while ((m = re.exec(select[1])) !== null) offered.push((m[1] !== undefined ? m[1] : m[2]).trim());
  assert.strictEqual(offered.length, 5);
  assert.deepStrictEqual(contact.TYPES, offered);
});

test('pages: name and email are required on the contact page, as in the function; the bounds are the function\'s', function () {
  const form = formOf(template('contact.html'), '[^>]*onsubmit=');
  const byName = {};
  inputTags(form).forEach(function (tag) { byName[attr(tag, 'name')] = tag; });
  assert.notStrictEqual(attr(byName.name, 'required'), null);
  assert.notStrictEqual(attr(byName.email, 'required'), null);
  assert.strictEqual(attr(byName.company, 'required'), null);
  assert.deepStrictEqual(contact.LIMITS, { name: 100, company: 150, message: 4000 });
});

test('pages: the assessment page posts to the function as JSON', function () {
  const t = template('Containment_Line_dc.html');
  assert.ok(t.indexOf("fetch('/api/send-report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reportData) })") !== -1);
});

// ---- R1.5 and R1.6: the sentences ----

const SITE_TEXT_FILES = h.BUNDLE_PAGES.concat(['privacy.html']);

function siteText(file) {
  return file === 'privacy.html' ? fs.readFileSync(path.join(h.ROOT, file), 'utf8') : template(file);
}

const UNTRUE = [
  'A copy is on its way',
  'Sending a copy',
  'email me my containment report',
  'send your report',
  'send you your containment report',
  'to receive your report and follow-ups',
  'report emails',
  'transmits the messages to you',
  'agreed to receive report'
];

SITE_TEXT_FILES.forEach(function (file) {
  test('pages: R1.6 ' + file + ' no longer says a report is emailed to the visitor', function () {
    const text = siteText(file);
    UNTRUE.forEach(function (phrase) {
      assert.ok(text.toLowerCase().indexOf(phrase.toLowerCase()) === -1, file + ' still says: ' + phrase);
    });
  });
});

test('pages: R1.5 after the form is sent the assessment page says the report is unlocked below, and nothing of a copy', function () {
  const t = template('Containment_Line_dc.html');
  const script = h.scriptsOf(t, ' type="text/x-dc"[^>]*')[0];
  const gate = script.slice(script.indexOf('initGate() {'), script.indexOf('buildReport(R) {'));
  assert.ok(gate.length > 0);
  const said = gate.match(/note\.innerHTML = [^;]*;/g) || [];
  const afterSend = said.filter(function (s) { return s.indexOf('class="ok"') !== -1; });
  assert.ok(afterSend.length >= 3, 'expected the note to be set before the send, on success and on failure');
  afterSend.forEach(function (s) {
    assert.ok(s.indexOf('<span class="ok">Report unlocked below.</span>') !== -1, s);
    assert.ok(!/copy|on its way|sending|\bemail\b/i.test(s), 'the note still speaks of a copy or of mail: ' + s);
  });
  assert.ok(gate.indexOf("(d && d.success) ? ('<span class=\"ok\">Report unlocked below.</span>') :") !== -1);
});

test('pages: R1.6 the sentences as they now read', function () {
  const t = template('Containment_Line_dc.html');
  assert.ok(t.indexOf('I agree that AERPOLICE may email me occasional follow-ups related to my containment report at this address. I can unsubscribe at any time.') !== -1);
  assert.ok(t.indexOf('Please tick the box so we can unlock your report and follow up.') !== -1);
  const privacy = siteText('privacy.html');
  assert.ok(privacy.indexOf('<li><b>Your email address</b>, which you enter to unlock your report and receive follow-ups.</li>') !== -1);
  assert.ok(privacy.indexOf('<li>To unlock your containment report on the page.</li>') !== -1);
  assert.ok(privacy.indexOf('<p>Form submissions are delivered through <b>Resend</b>, an email service that transmits the messages to our inbox. Your data is handled according to their processing terms.') !== -1);
});

test('pages: the report on the page is unchanged: the page still builds it from its own content', function () {
  const t = template('Containment_Line_dc.html');
  assert.ok(t.indexOf('<section id="report">') !== -1);
  assert.ok(t.indexOf('<div id="reportInner"></div>') !== -1);
  const script = h.scriptsOf(t, ' type="text/x-dc"[^>]*')[0];
  assert.ok(script.indexOf('this.buildReport(this.result);') !== -1);
  assert.ok(script.indexOf("this.$('#reportInner').innerHTML = '<div class=\"rpt-sec\"><span>Full report \u2014 six layers, written up</span><i></i></div>' + cover + howto + layers + closing;") !== -1);
});

// ---- security reading, finding 2: the visitor's address on the assessment page ----
//
// The page's old check let through an address that is markup, and the report
// then joined it into its markup as it was typed. Two things hold it now: the
// page checks the address with the server's own pattern, and the report
// escapes it where it is written. Each is tested alone, because either would
// be missed if only the other were looked at.

const gate = h.load('_lib/gate.js');

const MARKUP_ADDRESSES = [
  '<img/src=x/onerror=alert(1)>@a.b',
  '<svg/onload=alert(1)>@a.b',
  '"><script>alert(1)</script>@a.b',
  'a@b.c<img/src=x/onerror=alert(1)>'
];

function assessmentScript() {
  const scripts = h.scriptsOf(template('Containment_Line_dc.html'), ' type="text/x-dc"[^>]*');
  assert.strictEqual(scripts.length, 1, 'expected one page script in the assessment');
  return scripts[0];
}

// The pattern the page checks an address with, as text. It is read from the
// page's script and never run as script.
function pageAddressPattern() {
  const lines = assessmentScript().split('\n').filter(function (l) { return l.indexOf('const valid = ') !== -1; });
  assert.strictEqual(lines.length, 1, 'expected one check of the address in the page script, found ' + lines.length);
  const line = lines[0].trim();
  const head = 'const valid = (e) => /';
  const tail = '/.test(e);';
  assert.ok(line.indexOf(head) === 0 && line.slice(-tail.length) === tail, 'the page no longer checks the address with one pattern: ' + line);
  return line.slice(head.length, line.length - tail.length);
}

test('pages: finding 2 the assessment page checks the address with the server\'s own pattern', function () {
  assert.strictEqual(pageAddressPattern(), gate.ADDRESS.source);
});

test('pages: finding 2 an address that is markup does not pass the check the page carries', function () {
  const pattern = new RegExp(pageAddressPattern());
  MARKUP_ADDRESSES.forEach(function (address) {
    assert.strictEqual(pattern.test(address), false, 'the page lets through: ' + address);
    assert.strictEqual(gate.cleanEmail(address), null, 'the server lets through: ' + address);
  });
  [h.VISITOR, 'a.b+c@sub.domain.example', "o'brien@example.ie", 'UPPER@EXAMPLE.COM'].forEach(function (address) {
    assert.strictEqual(pattern.test(address), true, 'the page refuses a plain address: ' + address);
  });
});

test('pages: finding 2 the report writes the visitor\'s address as text: it is escaped where it is joined into the markup', function () {
  const script = assessmentScript();
  const start = script.indexOf('buildReport(R) {');
  const end = script.indexOf('makeDims() {');
  assert.ok(start !== -1 && end > start, 'buildReport is not where this test looks for it');
  const body = script.slice(start, end);

  // The address reaches the report under one name, and that name is joined in one place.
  assert.ok(body.indexOf('const who = (this.lead && this.lead.email) ? this.lead.email : ') !== -1, 'the report no longer takes the address as "who"');
  assert.strictEqual((body.match(/lead\.email/g) || []).length, 2, 'the report reads the address in a place this test does not know');
  const uses = body.match(/\bwho\b/g) || [];
  assert.strictEqual(uses.length, 2, 'expected "who" to be named once and joined once, found ' + uses.length);
  assert.ok(body.indexOf("<b>' + esc(who) + '</b>") !== -1, 'the address is joined into the report unescaped');
  assert.ok(!/\+\s*who\s*\+/.test(body), 'the address is joined into the report unescaped');

  // And the escape turns each of the five characters of markup into text, the ampersand first.
  const defs = body.split('\n').filter(function (l) { return l.indexOf('const esc = ') !== -1; });
  assert.strictEqual(defs.length, 1, 'expected one escape in buildReport');
  const def = defs[0];
  const steps = [
    ".replace(/&/g, '&amp;')",
    ".replace(/</g, '&lt;')",
    ".replace(/>/g, '&gt;')",
    ".replace(/\"/g, '&quot;')",
    ".replace(/'/g, '&#39;')"
  ];
  let last = -1;
  steps.forEach(function (step) {
    const at = def.indexOf(step);
    assert.ok(at !== -1, 'the escape does not hold: ' + step);
    assert.ok(at > last, 'the escape\'s steps are out of order at: ' + step);
    last = at;
  });
  assert.ok(def.trim().indexOf('const esc = (s) => String(s)') === 0, 'the escape is not the plain chain this test reads');
});

test('pages: finding 2 nowhere else does the assessment page write the typed address into markup', function () {
  const script = assessmentScript();
  const gateBody = script.slice(script.indexOf('initGate() {'), script.indexOf('buildReport(R) {'));
  assert.ok(gateBody.length > 0);
  (gateBody.match(/innerHTML = [^;]*;/g) || []).forEach(function (s) {
    // With the fixed sentences taken out, what is left of the statement names no address.
    assert.ok(!/\bemail\b/.test(s.replace(/'[^']*'/g, "''")), 'the form\'s note is written from the address: ' + s);
  });
  // The lead is kept under one name; outside buildReport nothing reads its address back.
  const outside = script.slice(0, script.indexOf('buildReport(R) {')) + script.slice(script.indexOf('makeDims() {'));
  assert.ok(outside.indexOf('lead.email') === -1, 'the address is read back outside buildReport');
});

// ---- security reading, finding 6: what the pages say of what leaves the browser ----
//
// The assessment page said, twice, that nothing leaves the browser, and the
// home page that nothing is sent, while the form posts the address, the
// answers and the agent type. They now say what is true: the answers stay in
// the browser until the visitor submits the form.

const UNTRUE_OF_THE_BROWSER = ['Nothing leaves your browser', 'Nothing is sent'];

SITE_TEXT_FILES.forEach(function (file) {
  test('pages: finding 6 ' + file + ' no longer says that nothing leaves the browser', function () {
    const text = siteText(file).toLowerCase();
    UNTRUE_OF_THE_BROWSER.forEach(function (phrase) {
      assert.ok(text.indexOf(phrase.toLowerCase()) === -1, file + ' still says: ' + phrase);
    });
  });
});

test('pages: finding 6 the sentences as they now read: the answers stay in the browser until the form is submitted', function () {
  const assessment = template('Containment_Line_dc.html');
  assert.ok(assessment.indexOf('<p class="lead reveal">Twelve questions, two per layer. Your answers stay in your browser until you submit the form to unlock your report \u2014 every answer is scored locally to draw your containment line.</p>') !== -1, 'the assessment\'s lead');
  assert.ok(assessment.indexOf('<span class="priv">Your answers stay in your browser until you submit the form.</span> Answers are scored locally') !== -1, 'the assessment\'s footer');
  assert.ok(template('index.html').indexOf('Find your Agent Containment Index in twelve questions, scored in your browser. Your answers stay there until you submit the form to unlock your report.</p>') !== -1, 'the home page');
});

test('pages: finding 6 the new sentence is true of the assessment page: it posts in one place, when the form is submitted', function () {
  const t = template('Containment_Line_dc.html');
  const inline = h.scriptsOf(t, '[^>]*').join('\n');
  assert.strictEqual((inline.match(/\bfetch\s*\(/g) || []).length, 1, 'the page\'s own scripts send in more than one place');
  ['XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource'].forEach(function (way) {
    assert.ok(inline.indexOf(way) === -1, 'the page\'s own scripts hold another way to send: ' + way);
  });
  const script = assessmentScript();
  const gateBody = script.slice(script.indexOf('initGate() {'), script.indexOf('buildReport(R) {'));
  const listener = gateBody.indexOf("form.addEventListener('submit', (ev) => {");
  const send = gateBody.indexOf("fetch('/api/send-report'");
  assert.ok(listener !== -1, 'the form\'s submit handler is not where this test looks for it');
  assert.ok(send > listener, 'the page posts outside the form\'s submit handler');
  // What it posts when the form is submitted is what the sentence is about.
  assert.ok(gateBody.indexOf("var reportData = { email: email, consent: true, answers: picks, website: trap ? trap.value : '' };") !== -1);
});

// ---- R5.2: every link resolves from the repository alone ----

function ignoreRules() {
  return fs.readFileSync(path.join(h.ROOT, '.vercelignore'), 'utf8')
    .split('\n').map(function (l) { return l.trim(); })
    .filter(function (l) { return l && l[0] !== '#'; });
}

// True when a path from the root ("tests/x.js") is kept out by .vercelignore.
// Reads only the form this repository's file uses: "/name" from the root.
function ignored(rel) {
  return ignoreRules().some(function (rule) {
    const r = rule.replace(/^\//, '').replace(/\/$/, '');
    return rel === r || rel.indexOf(r + '/') === 0;
  });
}

function rewrites() {
  const cfg = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'vercel.json'), 'utf8'));
  return cfg.rewrites || [];
}

// Where a request path lands, as this test understands the host: a file that
// exists is served; otherwise a rewrite whose source is the path, as written
// or decoded, gives the destination. Gives the file's path from the root, or null.
function resolve(urlPath) {
  const clean = urlPath.split('#')[0].split('?')[0];
  const candidates = [clean];
  try { candidates.push(decodeURIComponent(clean)); } catch (e) { /* keep the raw form only */ }
  for (const c of candidates) {
    const rel = (c === '/' ? '/index.html' : c).replace(/^\//, '');
    if (rel && !ignored(rel) && fs.existsSync(path.join(h.ROOT, rel)) && fs.statSync(path.join(h.ROOT, rel)).isFile()) return rel;
  }
  for (const rule of rewrites()) {
    if (candidates.indexOf(rule.source) !== -1) {
      const rel = rule.destination.replace(/^\//, '');
      if (!ignored(rel) && fs.existsSync(path.join(h.ROOT, rel))) return rel;
    }
  }
  return null;
}

function localLinks(text) {
  const out = [];
  const re = /\s(?:href|src)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const v = m[1];
    if (v === '' || v[0] === '#') continue;
    if (/^(https?:|mailto:|tel:|data:|blob:|javascript:|\/\/)/i.test(v)) continue;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) continue; // an asset of the bundle
    if (v.indexOf("'") !== -1 || v.indexOf('+') !== -1 || v.indexOf('#') === 0) continue; // built in script, not a link
    out.push(v);
  }
  return out;
}

SITE_TEXT_FILES.forEach(function (file) {
  test('pages: R5.2 every link ' + file + ' carries resolves from the repository alone', function () {
    const links = localLinks(siteText(file));
    assert.ok(links.length > 0, 'no links found in ' + file);
    links.forEach(function (link) {
      const target = resolve('/' + link.replace(/^\.?\//, ''));
      assert.ok(target !== null, file + ' links to "' + link + '", which nothing in the repository answers');
    });
  });
});

test('pages: R5.2 the linked name of the assessment lands on the file, written with %20 or with a space', function () {
  assert.strictEqual(resolve('/Containment%20Line.dc.html'), 'Containment_Line_dc.html');
  assert.strictEqual(resolve('/Containment Line.dc.html'), 'Containment_Line_dc.html');
  assert.strictEqual(resolve('/Containment_Line_dc.html'), 'Containment_Line_dc.html');
});

test('pages: R5.2 the pages still link the assessment under the linked name, and sitemap.xml still names it', function () {
  ['index.html', 'about.html', 'platform.html', 'contact.html'].forEach(function (file) {
    assert.ok(template(file).indexOf('href="Containment%20Line.dc.html"') !== -1, file);
  });
  const sitemap = fs.readFileSync(path.join(h.ROOT, 'sitemap.xml'), 'utf8');
  assert.ok(sitemap.indexOf('<loc>https://aerpolice.com/Containment%20Line.dc.html</loc>') !== -1);
});

test('pages: R5.2 every address sitemap.xml names resolves from the repository alone', function () {
  const sitemap = fs.readFileSync(path.join(h.ROOT, 'sitemap.xml'), 'utf8');
  const locs = [];
  const re = /<loc>https:\/\/aerpolice\.com([^<]*)<\/loc>/g;
  let m;
  while ((m = re.exec(sitemap)) !== null) locs.push(m[1]);
  assert.ok(locs.length >= 6);
  locs.forEach(function (loc) {
    assert.ok(resolve(loc) !== null, 'sitemap.xml names ' + loc + ', which nothing in the repository answers');
  });
});

// ---- R5.3: what is not the site is not served ----

test('pages: R5.3 the tests, the brief, index_orig.html and the working folder are kept out by .vercelignore', function () {
  ['tests/helpers.js', 'tests/gate.test.js', 'SPEC.md', 'index_orig.html', 'work/anything.txt'].forEach(function (rel) {
    assert.ok(ignored(rel), rel + ' is not kept out');
  });
});

test('pages: R5.3 .vercelignore keeps out nothing the site needs', function () {
  SITE_TEXT_FILES.concat(['api/contact.js', 'api/send-report.js', 'api/_lib/gate.js', 'api/_lib/assessment-table.js',
    'vercel.json', 'sitemap.xml', 'robots.txt', 'og-image.png']).forEach(function (rel) {
    assert.ok(!ignored(rel), rel + ' is kept out and the site needs it');
    assert.ok(fs.existsSync(path.join(h.ROOT, rel)), rel + ' is not in the repository');
  });
});

test('pages: R5.3 no page links to anything that is kept out', function () {
  SITE_TEXT_FILES.forEach(function (file) {
    localLinks(siteText(file)).forEach(function (link) {
      const rel = decodeURIComponent(link.split('#')[0].split('?')[0]).replace(/^\.?\//, '');
      assert.ok(!ignored(rel), file + ' links to ' + link + ', which is kept out');
    });
  });
});

// ---- R4 ----

test('pages: R4 the repository holds no package file and no dependency folder', function () {
  ['package.json', 'package-lock.json', 'node_modules', 'yarn.lock', 'pnpm-lock.yaml'].forEach(function (name) {
    assert.ok(!fs.existsSync(path.join(h.ROOT, name)), name + ' is in the repository');
  });
});

test('pages: R4 the functions and the tests require nothing but Node\'s own modules and each other', function () {
  const files = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else if (/\.js$/.test(e.name)) files.push(p);
    });
  })(path.join(h.ROOT, 'api'));
  fs.readdirSync(path.join(h.ROOT, 'tests')).forEach(function (name) {
    if (/\.js$/.test(name)) files.push(path.join(h.ROOT, 'tests', name));
  });
  files.forEach(function (file) {
    const src = fs.readFileSync(file, 'utf8');
    const re = /\brequire\(\s*'([^']+)'\s*\)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      assert.ok(/^node:/.test(m[1]) || /^\.\.?\//.test(m[1]), path.relative(h.ROOT, file) + ' requires ' + m[1]);
    }
  });
});
