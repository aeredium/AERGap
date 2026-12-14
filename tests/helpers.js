'use strict';

// What the tests share. No dependency: Node's own modules only.
//
// The mail service is never reached. stubMail() puts a recorder in the place
// of the global fetch the functions call, and gives back every message that
// would have been sent.

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const ROOT = path.join(__dirname, '..');

// tests/mutate.js points the tests at a copy of api/ with a fault put back.
const API_DIR = process.env.PF1_API_DIR ? path.resolve(process.env.PF1_API_DIR) : path.join(ROOT, 'api');

const TEAM = 'aerpolicereport@aeredium.io';
const SENDER = 'AERPOLICE <report@aerpolice.com>';
const SITE = 'https://aerpolice.com';
const VISITOR = 'visitor@example.com';

function load(name) {
  return require(path.join(API_DIR, name));
}

// The settings a working host has. The key's value here is a stand-in, not a key.
function goodEnv(extra) {
  return Object.assign({
    RESEND_API_KEY: 'stand-in-not-a-key',
    REPORT_FROM: SENDER,
    TEAM_EMAIL: TEAM,
    CONTACT_TO: undefined,
    ALLOWED_ORIGINS: undefined
  }, extra || {});
}

// Sets the named settings (undefined removes one), runs fn, puts them back.
async function withEnv(vars, fn) {
  const before = {};
  Object.keys(vars).forEach(function (k) {
    before[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k];
  });
  try {
    return await fn();
  } finally {
    Object.keys(before).forEach(function (k) {
      if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
    });
  }
}

// Puts a recorder in the place of fetch. options.fail = { status, body } makes
// the mail service answer with a failure; options.throws makes the call throw.
function stubMail(options) {
  const opts = options || {};
  const real = globalThis.fetch;
  const sends = [];
  globalThis.fetch = async function (url, init) {
    sends.push({ url: String(url), payload: JSON.parse(init.body) });
    if (opts.throws) throw new Error(opts.throws);
    if (opts.fail) {
      return { ok: false, status: opts.fail.status, json: async function () { return opts.fail.body; } };
    }
    return { ok: true, status: 200, json: async function () { return { id: 'stub-message-id' }; } };
  };
  return {
    sends: sends,
    restore: function () { globalThis.fetch = real; }
  };
}

// Silences and records console.error for the length of fn.
async function withLog(fn) {
  const real = console.error;
  const lines = [];
  console.error = function () { lines.push(Array.prototype.slice.call(arguments).join(' ')); };
  try {
    await fn(lines);
  } finally {
    console.error = real;
  }
  return lines;
}

function lowerKeys(headers) {
  const out = {};
  Object.keys(headers || {}).forEach(function (k) {
    if (headers[k] !== undefined) out[k.toLowerCase()] = String(headers[k]);
  });
  return out;
}

function bodyBuffer(body) {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  return Buffer.from(JSON.stringify(body), 'utf8');
}

// A request as Node gives it: a stream nobody has read yet.
// body: an object (sent as JSON), a string or a Buffer (sent as they are).
// The Content-Length is set from the body unless headers name one, and
// options.noLength leaves it out.
function streamReq(options) {
  const o = options || {};
  const buf = bodyBuffer(o.body);
  const req = Readable.from(buf.length ? [buf] : [], { objectMode: false });
  req.method = o.method || 'POST';
  req.headers = lowerKeys(o.headers);
  if (!o.noLength && req.headers['content-length'] === undefined) {
    req.headers['content-length'] = String(buf.length);
  }
  return req;
}

// A request as the host's helpers give it: the stream already read to its
// end, the body handed over as req.body and parsed on first touch (throwing
// when it is not JSON).
function hostReq(options) {
  const o = options || {};
  const buf = bodyBuffer(o.body);
  const headers = lowerKeys(o.headers);
  if (!o.noLength && headers['content-length'] === undefined) {
    headers['content-length'] = String(buf.length);
  }
  const req = {
    method: o.method || 'POST',
    headers: headers,
    readableEnded: true,
    on: function () { return req; },
    bodyTouched: false
  };
  Object.defineProperty(req, 'body', {
    enumerable: true,
    get: function () {
      req.bodyTouched = true;
      const textBody = buf.toString('utf8');
      return textBody ? JSON.parse(textBody) : {};
    }
  });
  return req;
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    text: '',
    ended: false,
    setHeader: function (k, v) { res.headers[String(k).toLowerCase()] = String(v); },
    getHeader: function (k) { return res.headers[String(k).toLowerCase()]; },
    end: function (chunk) { if (chunk !== undefined) res.text += String(chunk); res.ended = true; }
  };
  return res;
}

// Runs a handler on a request. Gives the status, the headers, the body's text
// and the body parsed as JSON (null when there is none).
async function call(handler, req) {
  const res = makeRes();
  await handler(req, res);
  let json = null;
  if (res.text) {
    try { json = JSON.parse(res.text); } catch (e) { json = null; }
  }
  return { status: res.statusCode, headers: res.headers, text: res.text, json: json, ended: res.ended };
}

// A POST as the site's own page makes it.
function post(body, extra) {
  const o = extra || {};
  return streamReq({
    method: 'POST',
    headers: Object.assign({ 'Origin': SITE, 'Content-Type': 'application/json' }, o.headers || {}),
    body: body,
    noLength: o.noLength
  });
}

// ---- the pages ----

const BUNDLE_PAGES = ['index.html', 'about.html', 'platform.html', 'contact.html', 'Containment_Line_dc.html'];

// Unpacks a bundle page as its own loader does: the template is a JSON string
// inside <script type="__bundler/template">.
function unpack(file) {
  const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const open = '<script type="__bundler/template">';
  const start = html.indexOf(open);
  if (start === -1) throw new Error(file + ': no template in the bundle');
  const end = html.indexOf('</script>', start);
  const template = JSON.parse(html.slice(start + open.length, end));
  if (typeof template !== 'string') throw new Error(file + ': the template is not a string');
  return template;
}

// The text of the inline scripts of a template whose opening tag matches.
function scriptsOf(template, openTagPattern) {
  const out = [];
  const re = new RegExp('<script' + openTagPattern + '>([\\s\\S]*?)</script>', 'g');
  let m;
  while ((m = re.exec(template)) !== null) out.push(m[1]);
  return out;
}

// A complete answer set choosing option o for every question, or by a
// function (d, q) => o.
function answersAll(table, choose) {
  const answers = [];
  table.DIMENSIONS.forEach(function (dim, d) {
    dim.questions.forEach(function (question, q) {
      answers.push([d, q, typeof choose === 'function' ? choose(d, q) : choose]);
    });
  });
  return answers;
}

module.exports = {
  ROOT: ROOT,
  API_DIR: API_DIR,
  TEAM: TEAM,
  SENDER: SENDER,
  SITE: SITE,
  VISITOR: VISITOR,
  BUNDLE_PAGES: BUNDLE_PAGES,
  load: load,
  goodEnv: goodEnv,
  withEnv: withEnv,
  stubMail: stubMail,
  withLog: withLog,
  streamReq: streamReq,
  hostReq: hostReq,
  makeRes: makeRes,
  call: call,
  post: post,
  unpack: unpack,
  scriptsOf: scriptsOf,
  answersAll: answersAll
};
