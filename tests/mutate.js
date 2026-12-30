'use strict';

// The mutations of brief PF1, section 3: for each of F1, F2's origin check and
// F3, put the fault back, show the test that goes red, take it out again.
//
//   node tests/mutate.js > work/mutation-output.txt 2>&1
//
// The repository's api/ is never touched. Each fault is put back into a copy
// of api/ in the system's temporary folder; the function tests are run against
// that copy (tests/helpers.js reads PF1_API_DIR); the copy is then deleted,
// which is the fault taken out again. A first run against an unchanged copy
// must be green, or the red runs would prove nothing.
//
// Exit code 0: the unchanged copy is green and every fault turned the tests
// named for it red. Anything else: 1.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const API = path.join(ROOT, 'api');
const TESTS = ['gate.test.js', 'send-report.test.js', 'contact.test.js'].map(function (f) {
  return path.join(__dirname, f);
});

const GATE = path.join('_lib', 'gate.js');

const MUTATIONS = [
  {
    fault: 'F1',
    says: 'the message is mailed to the address in the request',
    file: GATE,
    find: 'to: [to],',
    put: 'to: [order.replyTo],',
    red: [
      "send-report: a valid request sends exactly one message, to TEAM_EMAIL, and the visitor's address is never a recipient",
      "contact: a valid request sends one message to TEAM_EMAIL, with the visitor's address as reply-to and never a recipient"
    ]
  },
  {
    fault: "F2's origin check",
    says: 'nothing is checked about where a request comes from',
    file: GATE,
    find: "const allowed = origin !== '' && allowedOrigins().indexOf(origin) !== -1;",
    put: 'const allowed = true;',
    red: [
      'send-report: R3.2 POST from another origin (https://evil.example) is refused with 403, with no permission header, and nothing is sent',
      'send-report: R3.2 POST with no Origin is refused with 403 and nothing is sent',
      'send-report: R3.2 OPTIONS from another origin (https://evil.example) gets no permission',
      'contact: R3.2 POST from another origin (https://evil.example) is refused with 403, with no permission header, and nothing is sent',
      'contact: R3.2 POST with no Origin is refused with 403 and nothing is sent',
      'contact: R3.2 OPTIONS from another origin (https://evil.example) gets no permission'
    ]
  },
  {
    fault: "F3, the mail service's text",
    says: "the mail service's own error text is returned to the caller",
    file: GATE,
    find: 'return refuse(res, 502, INSIDE);',
    put: "return refuse(res, 502, (result.out && result.out.message) ? result.out.message : 'Resend send failed');",
    red: [
      'send-report: R3.4 when the mail service fails with a text, the text is not in the answer; it is in the log',
      'contact: R3.4 when the mail service fails with a text, the text is not in the answer; it is in the log'
    ]
  },
  {
    fault: "F3, the exception's text",
    says: 'the text of an exception is returned to the caller',
    file: GATE,
    find: 'if (res.headersSent) return res.end();\n      return refuse(res, 500, INSIDE);',
    put: 'return refuse(res, 502, String(e));',
    red: [
      "send-report: R3.4 when the send throws, the exception's text is not in the answer; it is in the log",
      "contact: R3.4 when the send throws, the exception's text is not in the answer; it is in the log"
    ]
  }
];

function copyApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf1-mutation-'));
  const copy = path.join(dir, 'api');
  fs.cpSync(API, copy, { recursive: true });
  return { dir: dir, api: copy };
}

function runTests(apiDir) {
  const env = Object.assign({}, process.env, { PF1_API_DIR: apiDir });
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap'].concat(TESTS), {
    env: env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const failed = [];
  const passed = [];
  out.split('\n').forEach(function (line) {
    let m = /^\s*not ok \d+ - (.*)$/.exec(line);
    if (m) { failed.push(m[1].trim()); return; }
    m = /^\s*ok \d+ - (.*)$/.exec(line);
    if (m) passed.push(m[1].trim());
  });
  return { status: r.status, out: out, failed: failed, passed: passed, error: r.error };
}

function isFileName(name) {
  return /\.test\.js$/.test(name);
}

function main() {
  let good = true;

  console.log('Mutations of brief PF1, section 3. Node ' + process.version + '.');
  console.log('');

  // ---- the unchanged copy must be green ----
  const clean = copyApi();
  const base = runTests(clean.api);
  fs.rmSync(clean.dir, { recursive: true, force: true });
  if (base.error || base.status !== 0 || base.failed.length > 0 || base.passed.length === 0) {
    console.log('NOT GREEN WITHOUT A FAULT. The mutations below would prove nothing; stopping.');
    console.log('exit status ' + base.status + (base.error ? ', error ' + base.error.message : ''));
    console.log(base.out);
    process.exit(1);
  }
  console.log('Without a fault: green. ' + base.passed.filter(function (n) { return !isFileName(n); }).length + ' tests passed, none failed.');
  console.log('');

  // ---- each fault, put back and taken out ----
  MUTATIONS.forEach(function (mutation) {
    console.log('== ' + mutation.fault + ': ' + mutation.says + ' ==');
    const work = copyApi();
    const file = path.join(work.api, mutation.file);
    const src = fs.readFileSync(file, 'utf8');
    const count = src.split(mutation.find).length - 1;
    if (count !== 1) {
      console.log('COULD NOT PUT THE FAULT BACK: the line to change occurs ' + count + ' times in api/' + mutation.file + ', expected once.');
      console.log('  ' + JSON.stringify(mutation.find));
      fs.rmSync(work.dir, { recursive: true, force: true });
      good = false;
      console.log('');
      return;
    }
    fs.writeFileSync(file, src.replace(mutation.find, function () { return mutation.put; }));
    console.log('put back, in a copy of api/' + mutation.file + ':');
    console.log('  - ' + JSON.stringify(mutation.find));
    console.log('  + ' + JSON.stringify(mutation.put));

    const run = runTests(work.api);
    const red = run.failed.filter(function (n) { return !isFileName(n); });
    console.log('tests run against the copy: exit status ' + run.status + ', ' + red.length + ' red:');
    red.forEach(function (n) { console.log('  not ok - ' + n); });

    const missing = mutation.red.filter(function (n) { return red.indexOf(n) === -1; });
    if (run.status === 0 || red.length === 0) {
      console.log('THE FAULT WAS NOT CAUGHT: no test went red.');
      good = false;
    } else if (missing.length > 0) {
      console.log('THE FAULT WAS NOT CAUGHT BY THE TESTS NAMED FOR IT. Still green:');
      missing.forEach(function (n) { console.log('  ' + n); });
      good = false;
    } else {
      console.log('caught: every test named for this fault went red.');
    }

    fs.rmSync(work.dir, { recursive: true, force: true });
    console.log('taken out again: the copy is deleted; the repository\'s api/ was never changed.');
    console.log('');
  });

  // ---- and the repository's own api/ is still green ----
  const after = runTests(API);
  if (after.status !== 0 || after.failed.length > 0) {
    console.log('AFTER THE MUTATIONS THE REPOSITORY\'S OWN api/ IS NOT GREEN.');
    console.log(after.out);
    good = false;
  } else {
    console.log('After the mutations, the repository\'s own api/: green.');
  }

  console.log('');
  console.log(good ? 'RESULT: every fault put back was caught, and taken out again.' : 'RESULT: FAILED, see above.');
  process.exit(good ? 0 : 1);
}

main();
