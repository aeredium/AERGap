'use strict';

// AERPOLICE - the door both forms' functions stand behind (brief PF1, R3).
//
// A request passes, in this order: the method, the origin, the content type,
// the size, the JSON, the trap field, the form's own check of its content,
// the host's settings, the mail service. The first that fails answers.
//
// No limit per sender is built here: the functions keep no state, so the limit is set at the host's firewall by the owner.
//
// The folder name begins with an underscore so the host does not turn this
// file into a function of its own.

// The site's own origins. More (preview addresses) come from ALLOWED_ORIGINS.
const SITE_ORIGINS = ['https://aerpolice.com', 'https://www.aerpolice.com'];

const MAX_BODY_BYTES = 16384;
const MAX_EMAIL_CHARS = 254;
const MAX_SUBJECT_CHARS = 150;
const MAIL_SERVICE_URL = 'https://api.resend.com/emails';

// The one sentence a caller is given when the fault is inside.
const INSIDE = 'The message could not be sent';

// One address: no space, no control character, none of the characters that
// separate or wrap addresses in a mail header, one @, a dot in the domain.
// The assessment page checks what the visitor types with this same pattern,
// written out in its own script; tests/pages.test.js holds the two to each other.
const ADDRESS = /^[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f-\u009f]+@[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f-\u009f]+\.[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f-\u009f]+$/;

// Carriage return, line feed, every other control character, and the two
// Unicode line separators.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

// The Unicode format characters (general category Cf): the bidirectional
// embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069), the
// zero-width characters and marks (U+200B to U+200F), the soft hyphen, the
// byte order mark, the tag characters. None of them shows, and some reorder
// or hide what does, so an address or a subject carrying them can read in a
// mail client as something it is not. They are taken out of both.
const FORMAT = /\p{Cf}/gu;

function header(req, name) {
  const v = req && req.headers ? req.headers[name] : undefined;
  return typeof v === 'string' ? v : '';
}

// The site's origins plus those of ALLOWED_ORIGINS (comma separated). An entry
// counts only if it is a plain origin, scheme and host and no more: "*" and
// "null" can never be let in by a slip in the setting.
function allowedOrigins() {
  const extra = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(function (s) { return s.trim().replace(/\/$/, ''); })
    .filter(function (s) { return /^https?:\/\/[^\s\/*]+$/.test(s); });
  return SITE_ORIGINS.concat(extra);
}

function isJsonType(contentType) {
  return contentType.split(';')[0].trim().toLowerCase() === 'application/json';
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function refuse(res, status, sentence) {
  reply(res, status, { success: false, error: sentence });
}

function sent(res) {
  reply(res, 200, { success: true });
}

// What may be written to the log about a fault: its text, on one line, cut
// short. Never the visitor's message, never a setting's value.
function logLine(text) {
  return String(text == null ? '' : text).replace(CONTROL, ' ').slice(0, 500);
}

// Reads the body as text from the request's stream, and stops counting it in
// at the first byte over the limit.
function readStream(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', function (chunk) {
      if (done) return; // over the limit already: let the rest drain unkept
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buf.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        chunks.length = 0;
        resolve({ tooLarge: true });
        return;
      }
      chunks.push(buf);
    });
    req.on('end', function () {
      if (done) return;
      done = true;
      resolve({ text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', function (e) {
      if (done) return;
      done = true;
      reject(e);
    });
    req.on('close', function () {
      if (done) return;
      done = true;
      reject(new Error('the request closed before its body ended'));
    });
  });
}

function parse(text) {
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { invalid: true };
  }
}

// Gives { value }, { tooLarge: true } or { invalid: true }.
//
// The size is judged before anything is parsed: first by the length the
// request declares, then by counting the bytes as they are read. Where the
// host has already read the stream before calling the function (the host's
// request helpers do, and hand the body over as req.body, parsed on first
// touch), the declared length is the measure; if such a request declares no
// length, what the host hands over is measured instead.
async function readBody(req) {
  const declared = header(req, 'content-length');
  if (declared !== '' && !(/^\d+$/.test(declared) && Number(declared) <= MAX_BODY_BYTES)) {
    return { tooLarge: true };
  }

  const streamOpen = typeof req.on === 'function'
    && req.readableEnded === false
    && req.destroyed !== true;
  if (streamOpen) {
    const read = await readStream(req);
    if (read.tooLarge) return read;
    return parse(read.text);
  }

  let held;
  try {
    held = req.body;
  } catch (e) {
    return { invalid: true }; // the host could not parse it as JSON
  }
  if (Buffer.isBuffer(held)) held = held.toString('utf8');
  if (typeof held === 'string') {
    if (Buffer.byteLength(held, 'utf8') > MAX_BODY_BYTES) return { tooLarge: true };
    return parse(held);
  }
  if (held === undefined || held === null) return { invalid: true };
  if (declared === '' && Buffer.byteLength(JSON.stringify(held), 'utf8') > MAX_BODY_BYTES) {
    return { tooLarge: true };
  }
  return { value: held };
}

// The first key of the request that the form does not take, or null.
function unknownKey(data, allowed) {
  const keys = Object.keys(data);
  for (let i = 0; i < keys.length; i++) {
    if (allowed.indexOf(keys[i]) === -1) return keys[i];
  }
  return null;
}

// The address, without format characters and trimmed, or null when what is
// left is not one address of at most 254 characters. A format character is
// taken out rather than refused: none is part of an address a mail system
// delivers to, and one pasted unseen with an address should not lose the
// visitor's request.
function cleanEmail(v) {
  if (typeof v !== 'string') return null;
  const email = v.replace(FORMAT, '').trim();
  if (email.length === 0 || email.length > MAX_EMAIL_CHARS) return null;
  return ADDRESS.test(email) ? email : null;
}

// A subject line: no control character, no format character, at most 150
// characters.
function subjectLine(text) {
  const clean = String(text == null ? '' : text).replace(CONTROL, '').replace(FORMAT, '');
  return Array.from(clean).slice(0, MAX_SUBJECT_CHARS).join('');
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function trapFilled(data) {
  const v = data.website;
  return !(v === undefined || v === null || v === '');
}

async function sendMail(key, payload) {
  const r = await fetch(MAIL_SERVICE_URL, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  let out = {};
  try { out = await r.json(); } catch (e) { out = {}; }
  return { ok: r.ok, status: r.status, out: isObject(out) ? out : {} };
}

// Makes a function's handler.
//
//   form.name       the function's name, for the log
//   form.build      given the request's JSON object, gives { refusal } with one
//                   plain sentence, or { subject, html, replyTo }
//   form.toSetting  optional: the name of a setting that, when set, names the
//                   recipient instead of TEAM_EMAIL
//
// The recipient is always an address from the host's settings. Nothing that
// came from a request is ever a recipient.
function door(form) {
  return async function handler(req, res) {
    try {
      const origin = header(req, 'origin');
      const allowed = origin !== '' && allowedOrigins().indexOf(origin) !== -1;

      // The answer names the caller's origin only when it is an allowed one.
      res.setHeader('Vary', 'Origin');
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      }

      if (req.method === 'OPTIONS') {
        if (!allowed) return refuse(res, 403, 'This origin may not use this form.');
        res.statusCode = 204;
        return res.end();
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, OPTIONS');
        return refuse(res, 405, 'Only POST is accepted.');
      }
      if (!allowed) return refuse(res, 403, 'This origin may not use this form.');
      if (!isJsonType(header(req, 'content-type'))) {
        return refuse(res, 415, 'The Content-Type must be application/json.');
      }

      const body = await readBody(req);
      if (body.tooLarge) return refuse(res, 413, 'The request must be at most 16,384 bytes.');
      if (body.invalid || !isObject(body.value)) {
        return refuse(res, 400, 'The request must be a JSON object.');
      }
      const data = body.value;

      // The trap. Both forms carry a field named "website" that no person sees
      // or reaches; a program that fills every field fills it. Such a request
      // is answered exactly as a success and nothing is sent. This is the one
      // place where the answer does not say what happened: told it was
      // refused, the program would learn to leave the field empty.
      if (trapFilled(data)) return sent(res);

      const order = form.build(data);
      if (order.refusal) return refuse(res, 400, order.refusal);

      // REPORT_FROM and TEAM_EMAIL are required, and the mail service's key.
      // With any missing nothing is sent. There is no fallback sender.
      const key = String(process.env.RESEND_API_KEY || '').trim();
      const from = String(process.env.REPORT_FROM || '').trim();
      const team = String(process.env.TEAM_EMAIL || '').trim();
      const missing = [];
      if (!key) missing.push('RESEND_API_KEY');
      if (!from) missing.push('REPORT_FROM');
      if (!team) missing.push('TEAM_EMAIL');
      if (missing.length) {
        console.error(form.name + ': nothing sent, setting not set: ' + missing.join(', '));
        return refuse(res, 500, INSIDE);
      }
      const override = form.toSetting ? String(process.env[form.toSetting] || '').trim() : '';
      const to = override || team;

      const result = await sendMail(key, {
        from: from,
        to: [to],
        reply_to: order.replyTo,
        subject: order.subject,
        html: order.html
      });
      if (!result.ok) {
        // The mail service's own text goes to the log, never to the caller.
        console.error(form.name + ': the mail service refused, status ' + result.status + ': '
          + logLine(result.out.name) + ' ' + logLine(result.out.message));
        return refuse(res, 502, INSIDE);
      }
      return sent(res);
    } catch (e) {
      // The exception's text goes to the log, never to the caller.
      console.error(form.name + ': fault inside: ' + logLine(e && e.message ? e.message : e));
      if (res.headersSent) return res.end();
      return refuse(res, 500, INSIDE);
    }
  };
}

module.exports = {
  SITE_ORIGINS: SITE_ORIGINS,
  MAX_BODY_BYTES: MAX_BODY_BYTES,
  MAX_EMAIL_CHARS: MAX_EMAIL_CHARS,
  MAX_SUBJECT_CHARS: MAX_SUBJECT_CHARS,
  INSIDE: INSIDE,
  ADDRESS: ADDRESS,
  door: door,
  unknownKey: unknownKey,
  cleanEmail: cleanEmail,
  subjectLine: subjectLine,
  esc: esc
};
