'use strict';

// R1.4: the server's copy of the assessment's table is held to the page's.
//
// The page's table is taken from the page as the page carries it: the bundle
// is unpacked as its own loader unpacks it, the page's script is found, and
// the pieces of it that are the table (the points, the dimensions with their
// questions and options, the rule for a layer's band, the score, the safety
// word, the agent types) are read from its text. Nothing here is a second
// hand-written copy: if the page's table changes and api/_lib/assessment-table.js
// does not, a test below fails.
//
// The page is read and never run (security reading, finding 5). The page is
// one line of several hundred kilobytes that nobody can compare by eye, and
// Node's own means of running text as script are not a sandbox, so text cut
// from the page must not be given to them on the machine that runs the gate.
// The data is read by readLiteral() below, which takes literals and refuses
// everything else; the rules are read by patterns that take numbers and words
// out of a form written here. A page whose table or rules take another form
// fails these tests until they are taught to read it, which is the safe way
// round. The last test of this file holds every file under tests/ to this.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');

const table = h.load('_lib/assessment-table.js');

const PAGE = 'Containment_Line_dc.html';
const template = h.unpack(PAGE);
const scripts = h.scriptsOf(template, ' type="text/x-dc"[^>]*');

function pageScript() {
  assert.strictEqual(scripts.length, 1, 'expected one page script in ' + PAGE + ', found ' + scripts.length);
  return scripts[0];
}

// ---- reading, not running ----

// Reads one JavaScript data literal from source text, starting at `at`: a
// string in single or double quotes, a number, true, false, null, a list, or
// an object whose keys are plain names or strings. Gives { value, end }, end
// being the place just after the literal.
//
// It is a reader, not an evaluator. A call, a name, an operator, a template
// string, a computed key, a spread, a method, a getter, a regular expression:
// each is refused with an error, and nothing from the source is ever run.
function readLiteral(src, at) {
  let i = at;

  function fail(what) {
    throw new Error('not a plain literal: ' + what + ' at character ' + i + ', near ' + JSON.stringify(src.slice(i, i + 40)));
  }

  // Past white space and comments.
  function skip() {
    for (;;) {
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src.startsWith('//', i)) {
        const lineEnd = src.indexOf('\n', i);
        i = lineEnd === -1 ? src.length : lineEnd;
        continue;
      }
      if (src.startsWith('/*', i)) {
        const commentEnd = src.indexOf('*/', i + 2);
        if (commentEnd === -1) fail('a comment with no end');
        i = commentEnd + 2;
        continue;
      }
      return;
    }
  }

  const SIMPLE_ESCAPES = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };

  function string() {
    const quote = src[i];
    i++;
    let out = '';
    for (;;) {
      if (i >= src.length) fail('a string with no end');
      const c = src[i];
      if (c === quote) { i++; return out; }
      if (c === '\n' || c === '\r') fail('a line break inside a string');
      if (c !== '\\') { out += c; i++; continue; }
      const e = src[i + 1];
      if (e === 'u') {
        const hex = src.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('an escape this reader does not take');
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      if (typeof e !== 'string' || !Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, e)) fail('an escape this reader does not take');
      out += SIMPLE_ESCAPES[e];
      i += 2;
    }
  }

  function list() {
    i++; // the opening bracket
    const out = [];
    for (;;) {
      skip();
      if (src[i] === ']') { i++; return out; }
      out.push(value());
      skip();
      if (src[i] === ',') { i++; continue; }
      if (src[i] === ']') { i++; return out; }
      fail('something other than a comma or the end of the list');
    }
  }

  function object() {
    i++; // the opening brace
    const out = {};
    for (;;) {
      skip();
      if (src[i] === '}') { i++; return out; }
      let key;
      if (src[i] === "'" || src[i] === '"') {
        key = string();
      } else {
        const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i, i + 100));
        if (!m) fail('a key that is not a plain name');
        key = m[0];
        i += key.length;
      }
      if (key === '__proto__') fail('a key named __proto__');
      if (Object.prototype.hasOwnProperty.call(out, key)) fail('the key "' + key + '" written twice');
      skip();
      if (src[i] !== ':') fail('a key with no colon after it');
      i++;
      out[key] = value();
      skip();
      if (src[i] === ',') { i++; continue; }
      if (src[i] === '}') { i++; return out; }
      fail('something other than a comma or the end of the object');
    }
  }

  function value() {
    skip();
    if (i >= src.length) fail('the end of the text where a value should be');
    const c = src[i];
    if (c === "'" || c === '"') return string();
    if (c === '[') return list();
    if (c === '{') return object();
    const rest = src.slice(i, i + 40);
    const number = /^-?\d+(?:\.\d+)?(?![A-Za-z0-9_$.])/.exec(rest);
    if (number) { i += number[0].length; return Number(number[0]); }
    const word = /^(?:true|false|null)(?![A-Za-z0-9_$])/.exec(rest);
    if (word) { i += word[0].length; return word[0] === 'null' ? null : word[0] === 'true'; }
    return fail('something that is not a literal');
  }

  const read = value();
  return { value: read, end: i };
}

// The literal a method of the page gives back. The method's body must be one
// `return <literal>;` and nothing more.
function returnedLiteral(script, head) {
  const at = script.indexOf(head);
  assert.ok(at !== -1, 'the page no longer carries: ' + head);
  assert.strictEqual(script.indexOf(head, at + 1), -1, 'the page carries twice: ' + head);
  const bodyStart = at + head.length;
  const lead = /^\s*return\s+/.exec(script.slice(bodyStart, bodyStart + 200));
  assert.ok(lead, head + ' no longer begins with a return');
  const read = readLiteral(script, bodyStart + lead[0].length);
  assert.match(script.slice(read.end, read.end + 200), /^\s*;?\s*\}/, head + ' holds more than the one literal it returns');
  return read.value;
}

// The one place the page carries a rule in the form this test reads. A rule
// that is gone, or written twice, or written another way fails here.
function once(pattern, what) {
  const script = pageScript();
  const all = script.match(new RegExp(pattern.source, 'g')) || [];
  assert.strictEqual(all.length, 1, 'expected the page to carry ' + what + ' once, in the form this test reads; found it ' + all.length + ' times');
  return pattern.exec(script);
}

// The page's dimensions: what its own makeDims() returns, read as a literal.
function pageDims() {
  return returnedLiteral(pageScript(), 'makeDims() {');
}

function dimsAsTable(dims) {
  return dims.map(function (d) {
    return {
      name: d.name,
      questions: d.qs.map(function (q) { return { text: q.t, options: q.o.slice() }; })
    };
  });
}

// The page keeps an answer as the points of the chosen option, under the key
// "d-q". Its rule for a layer is in bandFor(di) and rawFor(di): the raw mark
// is the sum of the layer's two answers, an answer not given counting 0; the
// band is one word at one mark, a second word at or below another mark, and a
// third word otherwise. The form is written here; the marks and the words are
// taken from the page.
const BAND_RULE = /bandFor\(di\) \{\s*const raw = \(this\.answers\[di \+ '-0'\] \|\| 0\) \+ \(this\.answers\[di \+ '-1'\] \|\| 0\);\s*if \(raw === (\d+)\) return '([a-z]+)';\s*if \(raw <= (\d+)\) return '([a-z]+)';\s*return '([a-z]+)';\s*\}/;
const RAW_RULE = /rawFor\(di\) \{\s*return \(this\.answers\[di \+ '-0'\] \|\| 0\) \+ \(this\.answers\[di \+ '-1'\] \|\| 0\);\s*\}/;

function pageLayerRule() {
  const band = once(BAND_RULE, 'the rule for a layer\'s band, bandFor(di)');
  once(RAW_RULE, 'the rule for a layer\'s raw mark, rawFor(di)');
  const fullAt = Number(band[1]);
  const lowAt = Number(band[3]);
  return {
    raw: function (points0, points1) { return (points0 || 0) + (points1 || 0); },
    band: function (raw) {
      if (raw === fullAt) return band[2];
      if (raw <= lowAt) return band[4];
      return band[5];
    }
  };
}

// The page's layer for two answers, by the page's rule as read.
function pageBand(points0, points1) {
  const rule = pageLayerRule();
  const raw = rule.raw(points0, points1);
  return { raw: raw, band: rule.band(raw) };
}

// The page's score: the total of the raw marks, divided and multiplied by the
// page's two numbers, rounded.
const TOTAL_RULE = /const total = this\.DIMS\.reduce\(\(s, _, di\) => s \+ this\.rawFor\(di\), 0\);/;
const SCORE_RULE = /const score = Math\.round\(total \/ (\d+) \* (\d+)\);/;

function pageScoreRule() {
  once(TOTAL_RULE, 'the total of the raw marks');
  const m = once(SCORE_RULE, 'the score, const score = Math.round(total / n * m)');
  const over = Number(m[1]);
  const times = Number(m[2]);
  return function (total) { return Math.round(total / over * times); };
}

// The page words the score in two places, the gauge and the report's summary:
// the first word from one score up, the second from another, the third below.
const GAUGE_RULE = /const band = score >= (\d+) \? \{ c: '[^']*', l: '([^']*)' \} : score >= (\d+) \? \{ c: '[^']*', l: '([^']*)' \} : \{ c: '[^']*', l: '([^']*)' \};/;
const SUMMARY_RULE = /const sBand = R\.score >= (\d+) \? \{ c: '[^']*', l: '([^']*)' \} : R\.score >= (\d+) \? \{ c: '[^']*', l: '([^']*)' \} : \{ c: '[^']*', l: '([^']*)' \};/;

function pageSafetyRule(pattern, what) {
  const m = once(pattern, what);
  const first = Number(m[1]);
  const second = Number(m[3]);
  return function (score) {
    if (score >= first) return m[2];
    if (score >= second) return m[4];
    return m[5];
  };
}

// ---- the table ----

test('R1.4 the points are the page\'s', function () {
  const m = /this\.POINTS\s*=\s*(\[[^\]]*\]);/.exec(pageScript());
  assert.ok(m, 'the page no longer carries this.POINTS = [...]');
  const pagePoints = JSON.parse(m[1]);
  assert.deepStrictEqual(table.POINTS, pagePoints);
});

test('R1.4 the dimensions, their questions and their options are the page\'s, value for value', function () {
  const dims = pageDims();
  assert.ok(Array.isArray(dims) && dims.length > 0, 'the page gave no dimensions');
  assert.deepStrictEqual(table.DIMENSIONS, dimsAsTable(dims));
});

test('R1.4 every question has as many options as there are points', function () {
  table.DIMENSIONS.forEach(function (dim) {
    dim.questions.forEach(function (question) {
      assert.strictEqual(question.options.length, table.POINTS.length, dim.name + ': ' + question.text);
    });
  });
});

test('R1.4 the layers are the page\'s: the report names them as the dimensions do', function () {
  // The page's report content carries the layer names a second time; they must agree.
  const rc = returnedLiteral(pageScript(), 'makeReportContent() {');
  assert.ok(Array.isArray(rc.LAYERS) && rc.LAYERS.length > 0, 'the page\'s report content gave no layers');
  const reportNames = rc.LAYERS.map(function (L) { return L.name; });
  assert.deepStrictEqual(table.DIMENSIONS.map(function (d) { return d.name; }), reportNames);
});

test('R1.4 a layer is two questions, on the page and in the table: the page\'s rule reads two answers', function () {
  pageLayerRule();
  pageDims().forEach(function (d) {
    assert.strictEqual(d.qs.length, 2, 'the page\'s layer ' + d.name + ' does not have two questions');
  });
  table.DIMENSIONS.forEach(function (d) {
    assert.strictEqual(d.questions.length, 2, 'the table\'s layer ' + d.name + ' does not have two questions');
  });
});

test('R1.4 a layer\'s raw mark and band are the page\'s, for every pair of points', function () {
  table.POINTS.forEach(function (p0) {
    table.POINTS.forEach(function (p1) {
      const page = pageBand(p0, p1);
      assert.strictEqual(p0 + p1, page.raw, 'raw for ' + p0 + '+' + p1);
      assert.strictEqual(table.bandFor(p0 + p1), page.band, 'band for ' + p0 + '+' + p1);
    });
  });
});

test('R1.4 the marks and the words of a layer\'s band are the page\'s', function () {
  const band = once(BAND_RULE, 'the rule for a layer\'s band, bandFor(di)');
  assert.strictEqual(table.LAYER_BANDS.containedAt, Number(band[1]));
  assert.strictEqual(table.LAYER_BANDS.exposedAtOrBelow, Number(band[3]));
  assert.deepStrictEqual([band[2], band[4], band[5]], ['contained', 'exposed', 'partial']);
});

test('R1.4 the server computes a layer exactly as the page does, for every pair of options', function () {
  // Through the whole server path: option numbers in, layer out.
  const first = table.DIMENSIONS[0];
  first.questions[0].options.forEach(function (_, o0) {
    first.questions[1].options.forEach(function (_, o1) {
      const picks = table.DIMENSIONS.map(function (d) { return d.questions.map(function () { return 0; }); });
      picks[0][0] = o0;
      picks[0][1] = o1;
      const page = pageBand(table.POINTS[o0], table.POINTS[o1]);
      const layer = table.assess(picks).layers[0];
      assert.strictEqual(layer.raw, page.raw);
      assert.strictEqual(layer.band, page.band);
    });
  });
});

test('R1.4 the score is the page\'s, for every total the table allows', function () {
  const pageScore = pageScoreRule();
  for (let total = 0; total <= table.maxTotal(); total++) {
    assert.strictEqual(table.scoreFor(total), pageScore(total), 'score for a total of ' + total);
  }
  // And the page's formula tops out where the table's does.
  assert.strictEqual(pageScore(table.maxTotal()), 100);
});

test('R1.4 the thresholds of the safety word are the page\'s, for every score from 0 to 100', function () {
  // Both of the page's wordings must agree with the server.
  const gauge = pageSafetyRule(GAUGE_RULE, 'the gauge\'s band rule');
  const summary = pageSafetyRule(SUMMARY_RULE, 'the summary\'s band rule');
  for (let score = 0; score <= 100; score++) {
    assert.strictEqual(table.safetyFor(score), gauge(score), 'gauge, score ' + score);
    assert.strictEqual(table.safetyFor(score), summary(score), 'summary, score ' + score);
  }
});

test('R1.4 the agent types are the page\'s', function () {
  const chips = [];
  const re = /<div class="chip" data-a="([^"]*)">([^<]*)<\/div>/g;
  let m;
  while ((m = re.exec(template)) !== null) {
    assert.strictEqual(m[1], m[2], 'a chip whose value and label differ');
    chips.push(m[1]);
  }
  assert.ok(chips.length > 0, 'the page no longer carries the chips');
  assert.deepStrictEqual(table.AGENT_TYPES, chips);
});

test('R1.4 the test notices a change: a table that differs in one option does not compare equal', function () {
  const changed = dimsAsTable(pageDims());
  changed[2].questions[1].options[2] = changed[2].questions[1].options[2] + ' ';
  assert.notDeepStrictEqual(table.DIMENSIONS, changed);
});

test('R1.4 the page posts what the server reads: the keys of the request, and the answers as numbers', function () {
  const script = pageScript();
  const m = /var reportData = \{([^}]*)\};/.exec(script);
  assert.ok(m, 'the page no longer builds reportData');
  const keys = m[1].split(',').map(function (part) { return part.split(':')[0].trim(); }).sort();
  assert.deepStrictEqual(keys, ['answers', 'consent', 'email', 'website']);
  assert.ok(/consent: true\b/.test(m[1]), 'the consent is not posted as true');
  assert.ok(script.indexOf('if (archetype) reportData.agentType = archetype;') !== -1, 'the agent type is not posted only when chosen');
  assert.ok(script.indexOf("picks.push([di, qi, this.POINTS.indexOf(this.answers[di + '-' + qi])]);") !== -1, 'the answers are not posted as [dimension, question, option]');
  ['score', 'safety', 'layers', 'layersData', 'consentTxt'].forEach(function (gone) {
    assert.ok(m[1].indexOf(gone) === -1, 'the request still carries ' + gone);
  });
});

// ---- security reading, finding 5: the page is read, never run ----

test('finding 5 the reader gives the values of a literal: strings with their escapes, numbers, lists, objects', function () {
  const src = 'x = [ { name: \'It\\\'s\', "q s": ["a \\u2014 b", "say \\"no\\"", \'back\\\\slash\'], n: [2, 1, 0, -3, 1.5], // a comment\n'
    + '  /* another */ flags: [true, false, null], empty: [], none: {}, last: \'z\', } ];';
  const read = readLiteral(src, src.indexOf('['));
  assert.deepStrictEqual(read.value, [{
    name: 'It\'s',
    'q s': ['a \u2014 b', 'say "no"', 'back\\slash'],
    n: [2, 1, 0, -3, 1.5],
    flags: [true, false, null],
    empty: [],
    none: {},
    last: 'z'
  }]);
  assert.strictEqual(src.slice(read.end), ';');
});

test('finding 5 the reader refuses everything that is not a literal, and runs none of it', function () {
  // Were any of these run, the mark would be set.
  globalThis.__findingFiveRan = undefined;
  const refusedForms = [
    '[globalThis.__findingFiveRan = 1]',
    '[(function () { globalThis.__findingFiveRan = 1; })()]',
    '[process.exit(1)]',
    '[this.constructor.constructor("return process")()]',
    '[someName]',
    '[1 + 2]',
    '[\'a\' + \'b\']',
    '[`template`]',
    '[(1)]',
    '[/pattern/]',
    '[new Date()]',
    '[function () {}]',
    '[() => 1]',
    '[nullish]',
    '[...rest]',
    '{ [computed]: 1 }',
    '{ ...spread }',
    '{ method() { return 1; } }',
    '{ get a() { return 1; } }',
    '{ a: 1, a: 2 }',
    '{ __proto__: [] }',
    '{ "__proto__": [] }',
    '[\'no end]',
    '[\'an \\x41 escape\']',
    '[1, 2',
    ''
  ];
  refusedForms.forEach(function (form) {
    assert.throws(function () { readLiteral(form, 0); }, /not a plain literal/, 'the reader took: ' + form);
  });
  assert.strictEqual(globalThis.__findingFiveRan, undefined, 'the reader ran what it read');
  delete globalThis.__findingFiveRan;
});

test('finding 5 a page method that does more than return one literal is refused', function () {
  assert.deepStrictEqual(returnedLiteral('class A { makeDims() {\n    return [1, 2];\n  }\n}', 'makeDims() {'), [1, 2]);
  assert.throws(function () {
    returnedLiteral('class A { makeDims() {\n    sideEffect();\n    return [1, 2];\n  }\n}', 'makeDims() {');
  }, /no longer begins with a return/);
  assert.throws(function () {
    returnedLiteral('class A { makeDims() {\n    return [1, 2].concat(more());\n  }\n}', 'makeDims() {');
  }, /holds more than the one literal/);
  assert.throws(function () {
    returnedLiteral('class A { makeDims() {\n    return [1, more()];\n  }\n}', 'makeDims() {');
  }, /not a plain literal/);
});

test('finding 5 no file under tests/ runs text as script in this process', function () {
  // The words are put together here from pieces, so that this file does not
  // hold them itself. Compiling without running (new vm.Script, as
  // tests/pages.test.js does to see that a page's scripts still parse) is not
  // among them; running what was compiled is.
  const ways = [
    { what: 'a run-in-context call of Node\'s vm module', pattern: new RegExp('\\b' + 'run' + 'In' + '(?:New|This)?' + 'Context' + '\\b') },
    { what: 'a function compiled from text by Node\'s vm module', pattern: new RegExp('\\b' + 'compile' + 'Function' + '\\b') },
    { what: 'a module made from text by Node\'s vm module', pattern: new RegExp('\\b' + 'Source' + 'Text' + 'Module' + '\\b') },
    { what: 'the global function that runs text', pattern: new RegExp('\\b' + 'ev' + 'al' + '\\s*\\(') },
    { what: 'the constructor that makes a function from text', pattern: new RegExp('\\b' + 'Func' + 'tion' + '\\s*\\(') },
    { what: 'the constructor that makes a function from text', pattern: new RegExp('\\b' + 'new' + '\\s+' + 'Func' + 'tion' + '\\b') }
  ];
  const dir = __dirname;
  const files = fs.readdirSync(dir).filter(function (name) { return /\.js$/.test(name); });
  assert.ok(files.indexOf('table.test.js') !== -1 && files.indexOf('pages.test.js') !== -1, 'the test files are not where this test looks for them');
  files.forEach(function (name) {
    const src = fs.readFileSync(path.join(dir, name), 'utf8');
    ways.forEach(function (way) {
      const hit = way.pattern.exec(src);
      assert.ok(hit === null, 'tests/' + name + ' holds ' + way.what + ': ' + (hit ? hit[0] : ''));
    });
    // Of Node's vm module, only the compile-only constructor is used anywhere.
    (src.match(/\bvm\.[A-Za-z]+/g) || []).forEach(function (use) {
      assert.strictEqual(use, 'vm.Script', 'tests/' + name + ' uses ' + use);
    });
    if (/require\('node:vm'\)/.test(src)) {
      assert.strictEqual(name, 'pages.test.js', 'tests/' + name + ' requires Node\'s vm module');
    }
  });
});
