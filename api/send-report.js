'use strict';

// AERPOLICE - Vercel serverless function
// Tells the team that a visitor unlocked the Agent Containment Index report.
// One message, to the team. The visitor reads the report on the page; no copy
// is mailed to the visitor, and no address from a request is ever a recipient.
//
// The request carries numbers only: the email, the consent as true, the agent
// type if one was chosen, the answers as [dimension, question, option], and
// the trap field. The score, the safety word, the layers and every word of
// the lead notice are the server's own, from api/_lib/assessment-table.js.
//
// The door every request passes (method, origin, content type, size, trap,
// what a caller is told) is api/_lib/gate.js.
// No limit per sender is built here: the functions keep no state, so the limit is set at the host's firewall by the owner.
//
// SETUP (Vercel project -> Settings -> Environment Variables):
//   RESEND_API_KEY  = the mail service's key (required)
//   REPORT_FROM     = "AERPOLICE <report@aerpolice.com>"  (a verified sender; required, there is no fallback)
//   TEAM_EMAIL      = aerpolicereport@aeredium.io   (where lead notices go; required)
//   ALLOWED_ORIGINS = optional: more origins allowed to post, comma separated (preview addresses)

const gate = require('./_lib/gate');
const table = require('./_lib/assessment-table');

const esc = gate.esc;

// Every key a request may carry. Any other is refused.
const KEYS = ['email', 'consent', 'agentType', 'answers', 'website'];

const BAND_LABELS = { contained: 'Contained', partial: 'Partial', exposed: 'Exposed' };
const BAND_COLORS = { contained: '#1d9e8f', partial: '#b8860b', exposed: '#c0392b' };

function layerTable(layers) {
  return '<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eee;border-radius:8px;border-collapse:separate;">'
    + layers.map(function (L) {
      return '<tr>'
        + '<td style="padding:10px 12px;border-bottom:1px solid #eee;font-size:14px;color:#111;">' + esc(L.name) + '</td>'
        + '<td style="padding:10px 12px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap;">'
        + '<span style="display:inline-block;padding:3px 10px;border-radius:999px;background:' + BAND_COLORS[L.band] + ';color:#fff;font-size:12px;font-weight:600;">' + esc(BAND_LABELS[L.band]) + '</span>'
        + '<span style="color:#999;font-size:12px;margin-left:8px;">' + esc(L.raw) + '/4</span>'
        + '</td></tr>';
    }).join('')
    + '</table>';
}

function answerList(lines) {
  return '<ol style="margin:0;padding-left:22px;">'
    + lines.map(function (a) {
      return '<li style="margin:0 0 8px;color:#333;font-size:13px;line-height:1.5;">'
        + '[' + esc(a.layer) + '] ' + esc(a.question) + '<br><b>' + esc(a.answer) + '</b></li>';
    }).join('')
    + '</ol>';
}

function shell(inner) {
  return '<!DOCTYPE html><html><body style="margin:0;background:#f4f6f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">'
    + '<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f7;padding:24px 0;"><tr><td align="center">'
    + '<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e6e9ea;">'
    + '<tr><td style="background:#08090a;padding:22px 28px;">'
    + '<span style="color:#fff;font-weight:700;font-size:18px;letter-spacing:.5px;">AERPOLICE</span>'
    + '<span style="color:#7a8a8f;font-size:12px;">&nbsp; an AEREDIUM Trust Layer product</span>'
    + '</td></tr>'
    + '<tr><td style="padding:28px;">' + inner + '</td></tr>'
    + '<tr><td style="background:#fafbfb;padding:16px 28px;border-top:1px solid #eee;color:#9aa1a3;font-size:11px;line-height:1.5;">'
    + 'AERPOLICE, an AEREDIUM Trust Layer product. aerpolice.com'
    + '</td></tr>'
    + '</table></td></tr></table></body></html>';
}

// The lead notice. The only text in it that came from the request is the
// visitor's address; everything else is the table's.
function leadHtml(email, agentType, result, receivedAt) {
  const inner = '<p style="margin:0 0 6px;color:#999;font-size:11px;letter-spacing:1px;text-transform:uppercase;">New ACI lead</p>'
    + '<p style="margin:0 0 4px;font-size:18px;color:#08090a;"><b>' + esc(email) + '</b></p>'
    + '<p style="margin:0 0 16px;font-size:14px;color:#555;">Score <b style="color:#08090a;">' + esc(result.score) + '/100</b> &middot; ' + esc(result.safety)
    + ' &middot; ' + esc(agentType === null ? 'agent type not specified' : agentType) + '</p>'
    + '<p style="margin:0 0 16px;font-size:12px;color:#1d9e8f;">Consent: the box was ticked. Received ' + esc(receivedAt) + '</p>'
    + '<h2 style="margin:18px 0 8px;font-size:15px;color:#08090a;">Containment line</h2>'
    + layerTable(result.layers)
    + '<h2 style="margin:24px 0 8px;font-size:15px;color:#08090a;">Answers</h2>'
    + answerList(result.lines);
  return shell(inner);
}

function build(data) {
  if (gate.unknownKey(data, KEYS) !== null) {
    return { refusal: 'The request carries a field this form does not take.' };
  }
  const email = gate.cleanEmail(data.email);
  if (email === null) {
    return { refusal: 'The email must be one address of at most 254 characters.' };
  }
  if (data.consent !== true) {
    return { refusal: 'The consent must be given.' };
  }
  let agentType = null;
  if (data.agentType !== undefined) {
    if (typeof data.agentType !== 'string' || table.AGENT_TYPES.indexOf(data.agentType) === -1) {
      return { refusal: 'The agent type must be one of those the assessment offers.' };
    }
    agentType = data.agentType;
  }
  const read = table.readAnswers(data.answers);
  if (read.refusal) return { refusal: read.refusal };

  const result = table.assess(read.picks);
  return {
    replyTo: email,
    subject: gate.subjectLine('New ACI lead: ' + email + ' - ' + result.score + '/100 (' + result.safety + ')'),
    html: leadHtml(email, agentType, result, new Date().toISOString())
  };
}

module.exports = gate.door({ name: 'send-report', build: build });
