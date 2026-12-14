'use strict';

// AERPOLICE - Vercel serverless function
// Mails the team a contact-form submission. One message, to the team. The
// visitor's address is the message's reply-to and never a recipient.
//
// What the form may carry is held to its form here: name (required, at most
// 100 characters), email (required, one address of at most 254), company (at
// most 150), type (one of the five the page offers), message (at most 4,000),
// and the trap field. Any other key is refused.
//
// The door every request passes (method, origin, content type, size, trap,
// what a caller is told) is api/_lib/gate.js.
// No limit per sender is built here: the functions keep no state, so the limit is set at the host's firewall by the owner.
//
// SETUP (Vercel project -> Settings -> Environment Variables):
//   RESEND_API_KEY  = the mail service's key (required)
//   REPORT_FROM     = "AERPOLICE <report@aerpolice.com>"  (a verified sender; required, there is no fallback)
//   TEAM_EMAIL      = aerpolicereport@aeredium.io   (where contact submissions go; required)
//   CONTACT_TO      = optional override for where contact submissions go (defaults to TEAM_EMAIL)
//   ALLOWED_ORIGINS = optional: more origins allowed to post, comma separated (preview addresses)

const gate = require('./_lib/gate');

const esc = gate.esc;

// Every key a request may carry. Any other is refused.
const KEYS = ['name', 'email', 'company', 'type', 'message', 'website'];

// The five the page offers ("I am reaching out as a"). tests/pages.test.js
// holds this list to the page's.
const TYPES = ['Design partner', 'Distribution partner', 'Investor', 'Press', 'Other'];

const LIMITS = { name: 100, company: 150, message: 4000 };

// A text field: absent counts as empty. Gives the trimmed text, or null when
// it is not text or is longer than max characters.
function text(v, max) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return Array.from(t).length > max ? null : t;
}

function row(label, val) {
  if (!val) return '';
  return '<tr><td style="padding:8px 0;color:#888;font-size:13px;width:90px;vertical-align:top;">' + esc(label) + '</td>'
    + '<td style="padding:8px 0;color:#111;font-size:14px;">' + esc(val) + '</td></tr>';
}

function html(d) {
  return '<!DOCTYPE html><html><body style="margin:0;background:#f4f6f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">'
    + '<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f7;padding:24px 0;"><tr><td align="center">'
    + '<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e6e9ea;">'
    + '<tr><td style="background:#08090a;padding:20px 28px;color:#fff;font-weight:700;font-size:16px;">AERPOLICE &middot; new contact</td></tr>'
    + '<tr><td style="padding:24px 28px;"><table width="100%" cellpadding="0" cellspacing="0">'
    + row('Name', d.name) + row('Email', d.email) + row('Company', d.company) + row('Type', d.type)
    + '</table>'
    + (d.message ? '<p style="margin:18px 0 0;color:#333;font-size:14px;line-height:1.6;white-space:pre-wrap;">' + esc(d.message) + '</p>' : '')
    + '</td></tr></table></td></tr></table></body></html>';
}

function build(data) {
  if (gate.unknownKey(data, KEYS) !== null) {
    return { refusal: 'The request carries a field this form does not take.' };
  }
  const name = text(data.name, LIMITS.name);
  if (name === null || name === '') {
    return { refusal: 'The name is required and must be at most 100 characters.' };
  }
  const email = gate.cleanEmail(data.email);
  if (email === null) {
    return { refusal: 'The email is required and must be one address of at most 254 characters.' };
  }
  const company = text(data.company, LIMITS.company);
  if (company === null) {
    return { refusal: 'The company must be at most 150 characters.' };
  }
  const message = text(data.message, LIMITS.message);
  if (message === null) {
    return { refusal: 'The message must be at most 4,000 characters.' };
  }
  let type = '';
  if (data.type !== undefined && data.type !== null && data.type !== '') {
    if (typeof data.type !== 'string' || TYPES.indexOf(data.type) === -1) {
      return { refusal: 'The type must be one of the five the form offers.' };
    }
    type = data.type;
  }

  return {
    replyTo: email,
    // Whatever reaches the subject line loses every control character and
    // every Unicode format character there, and the line is cut to 150
    // characters.
    subject: gate.subjectLine('New AERPOLICE contact: ' + (company || name)),
    html: html({ name: name, email: email, company: company, type: type, message: message })
  };
}

module.exports = gate.door({ name: 'contact', toSetting: 'CONTACT_TO', build: build });
module.exports.TYPES = TYPES;
module.exports.LIMITS = LIMITS;
