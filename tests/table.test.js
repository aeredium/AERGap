'use strict';

// R1.4: the server's copy of the assessment's table is held to the page's.
//
// The page's table is taken from the page as the page carries it: the bundle
// is unpacked as its own loader unpacks it, the page's script is found, and
// the pieces of it that are the table (the points, the dimensions with their
// questions and options, the rule for a layer's band, the score, the safety
// word, the agent types) are evaluated or read. Nothing here is a second
// hand-written copy: if the page's table changes and api/_lib/assessment-table.js
// does not, a test below fails.

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const h = require('./helpers');

const table = h.load('_lib/assessment-table.js');

const PAGE = 'Containment_Line_dc.html';
const template = h.unpack(PAGE);
const scripts = h.scriptsOf(template, ' type="text/x-dc"[^>]*');

function pageScript() {
  assert.strictEqual(scripts.length, 1, 'expected one page script in ' + PAGE + ', found ' + scripts.length);
  return scripts[0];
}

// The text between the brace that follows `head` and its matching brace,
// reading past strings so a brace inside a string is not counted.
function bodyAfter(source, head) {
  const at = source.indexOf(head);
  assert.ok(at !== -1, 'the page no longer carries: ' + head);
  const start = source.indexOf('{', at + head.length - 1);
  let depth = 0;
  let quote = null;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  throw new Error('no end found for: ' + head);
}

function evaluate(code, context) {
  return vm.runInNewContext(code, context || {}, { timeout: 2000 });
}

// The page's dimensions, by running the page's own makeDims().
function pageDims() {
  const body = bodyAfter(pageScript(), 'makeDims() {');
  return evaluate('(function () {' + body + '})()');
}

// The page's own bandFor and rawFor, bound to a set of answers. The page keeps
// an answer as the points of the chosen option, under the key "d-q".
function pageBand(points0, points1) {
  const script = pageScript();
  const bandBody = bodyAfter(script, 'bandFor(di) {');
  const rawBody = bodyAfter(script, 'rawFor(di) {');
  const code = '(function () { var page = { answers: answers,'
    + ' bandFor: function (di) {' + bandBody + '},'
    + ' rawFor: function (di) {' + rawBody + '} };'
    + ' return { band: page.bandFor(0), raw: page.rawFor(0) }; })()';
  return evaluate(code, { answers: { '0-0': points0, '0-1': points1 } });
}

test('R1.4 the points are the page\'s', function () {
  const m = /this\.POINTS\s*=\s*(\[[^\]]*\]);/.exec(pageScript());
  assert.ok(m, 'the page no longer carries this.POINTS = [...]');
  const pagePoints = JSON.parse(m[1]);
  assert.deepStrictEqual(table.POINTS, pagePoints);
});

test('R1.4 the dimensions, their questions and their options are the page\'s, value for value', function () {
  const dims = pageDims();
  assert.ok(Array.isArray(dims) && dims.length > 0, 'the page gave no dimensions');
  const fromPage = dims.map(function (d) {
    return {
      name: d.name,
      questions: d.qs.map(function (q) { return { text: q.t, options: Array.from(q.o) }; })
    };
  });
  // Through JSON so that arrays made in another context compare as plain values.
  assert.deepStrictEqual(JSON.parse(JSON.stringify(table.DIMENSIONS)), JSON.parse(JSON.stringify(fromPage)));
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
  const body = bodyAfter(pageScript(), 'makeReportContent() {');
  const rc = evaluate('(function () {' + body + '})()');
  const reportNames = Array.from(rc.LAYERS).map(function (L) { return L.name; });
  assert.deepStrictEqual(table.DIMENSIONS.map(function (d) { return d.name; }), reportNames);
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
  const m = /const score = (Math\.round\([^;]*\));/.exec(pageScript());
  assert.ok(m, 'the page no longer carries const score = Math.round(...)');
  for (let total = 0; total <= table.maxTotal(); total++) {
    const pageScore = evaluate(m[1], { total: total, Math: Math });
    assert.strictEqual(table.scoreFor(total), pageScore, 'score for a total of ' + total);
  }
  // And the page's formula tops out where the table's does.
  assert.strictEqual(evaluate(m[1], { total: table.maxTotal(), Math: Math }), 100);
});

test('R1.4 the thresholds of the safety word are the page\'s, for every score from 0 to 100', function () {
  // The page words the score in two places, the gauge and the report's summary. Both must agree with the server.
  const script = pageScript();
  const gauge = /const band = (score >= [^;]*);/.exec(script);
  const summary = /const sBand = (R\.score >= [^;]*);/.exec(script);
  assert.ok(gauge, 'the page no longer carries the gauge\'s band rule');
  assert.ok(summary, 'the page no longer carries the summary\'s band rule');
  for (let score = 0; score <= 100; score++) {
    const g = evaluate('(' + gauge[1] + ')', { score: score });
    const s = evaluate('(' + summary[1] + ')', { R: { score: score } });
    assert.strictEqual(table.safetyFor(score), g.l, 'gauge, score ' + score);
    assert.strictEqual(table.safetyFor(score), s.l, 'summary, score ' + score);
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
  const dims = pageDims();
  const fromPage = dims.map(function (d) {
    return { name: d.name, questions: d.qs.map(function (q) { return { text: q.t, options: Array.from(q.o) }; }) };
  });
  const changed = JSON.parse(JSON.stringify(fromPage));
  changed[2].questions[1].options[2] = changed[2].questions[1].options[2] + ' ';
  assert.notDeepStrictEqual(JSON.parse(JSON.stringify(table.DIMENSIONS)), changed);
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
