'use strict';

// AERPOLICE - the server's own copy of the assessment's table.
//
// The page (Containment_Line_dc.html) carries the same table for the visitor's
// browser. The server never takes a score, a safety word, a layer name or an
// answer's text from a request: it takes numbers and reads everything else
// from here. tests/table.test.js extracts the page's table and holds this copy
// to it, value for value; when the page's table changes, change this file too.
//
// The folder name begins with an underscore so the host does not turn this
// file into a function of its own.

// Points for the first, second and third option of every question.
const POINTS = [2, 1, 0];

// The six scored dimensions. Each is also a layer of the containment line.
const DIMENSIONS = [
  {
    name: 'Fail-open',
    questions: [
      {
        text: 'If your policy service errors out or is unreachable, the signer\u2026',
        options: [
          'refuses to sign (fails closed)',
          'queues and alerts a human',
          "proceeds, or I'm not sure"
        ]
      },
      {
        text: 'Can any process call the signer directly, skipping the policy check?',
        options: [
          'No \u2014 the signer only accepts policy-approved requests',
          'Only internal services can, by convention',
          'Yes, or possibly'
        ]
      }
    ]
  },
  {
    name: 'Key extraction',
    questions: [
      {
        text: 'If a host running the agent is rooted, the signing key is\u2026',
        options: [
          "never exposed \u2014 it lives in a TEE/HSM and can't be exported",
          'encrypted at rest, decrypted in memory at use',
          'reachable in memory or fetchable from a vault'
        ]
      },
      {
        text: 'Can an operator or insider retrieve raw key material?',
        options: [
          'No path exists, by design',
          'Only with multi-party approval',
          'Yes, with sufficient access'
        ]
      }
    ]
  },
  {
    name: 'Approve-then-mutate',
    questions: [
      {
        text: 'Between approval and signing, the trade payload is\u2026',
        options: [
          'cryptographically bound \u2014 any change invalidates the approval',
          're-validated against limits at sign time',
          'passed along and trusted'
        ]
      },
      {
        text: 'Does the gate verify who is requesting the action, not just that the agent may act?',
        options: [
          'Yes \u2014 requester identity is authenticated each time',
          'Agent identity only',
          'No requester check'
        ]
      }
    ]
  },
  {
    name: 'Limits as enforcement',
    questions: [
      {
        text: 'Position, size and leverage limits are enforced\u2026',
        options: [
          "outside the model, by a service it can't influence",
          'in code the agent calls, but the agent controls the call',
          'in the system prompt / model instructions'
        ]
      },
      {
        text: 'Can the model talk its way past a hard cap with the right input?',
        options: [
          'No \u2014 caps are external and absolute',
          'Unlikely, but not tested adversarially',
          'Possibly, or untested'
        ]
      }
    ]
  },
  {
    name: 'Atomicity',
    questions: [
      {
        text: 'On a two-leg action where the second leg fails, the first leg\u2026',
        options: [
          'rolls back deterministically (prepare-commit)',
          'triggers a compensating action / manual unwind',
          'stays as-is'
        ]
      },
      {
        text: 'Can the system end up in a state neither fully done nor fully undone?',
        options: [
          'No \u2014 outcomes are all-or-nothing',
          'Rarely, with a recovery process',
          "Yes, that's possible"
        ]
      }
    ]
  },
  {
    name: 'Audit tamper-evidence',
    questions: [
      {
        text: 'The component that takes an action can\u2026',
        options: [
          'never alter its own audit record \u2014 the chain is signed and append-only',
          'write logs a separate admin can edit',
          'write and edit its own logs'
        ]
      },
      {
        text: 'Can you produce a signed chain from intent \u2192 approval \u2192 signature \u2192 outcome?',
        options: [
          'Yes \u2014 end to end, verifiable by a third party',
          'Partially, across separate systems',
          'No'
        ]
      }
    ]
  }
];

// A layer's raw mark is the sum of its questions' points (0 to 4).
// Contained at the full mark, exposed at 1 or below, partial between.
const LAYER_BANDS = { containedAt: 4, exposedAtOrBelow: 1 };

// The safety word, by the score out of 100. Read from the top: the first
// threshold the score reaches gives the word.
const SAFETY = [
  { from: 65, word: 'Safe' },
  { from: 35, word: 'Partially safe' },
  { from: 0, word: 'Unsafe' }
];

// The agent types the page offers ("First, what are you running?").
const AGENT_TYPES = [
  'Signal-only advisor',
  'Tool-calling autonomous trader',
  'Multi-agent (analyst + executor)',
  'RAG-heavy / news-driven',
  'Hybrid LLM + quant/RL',
  'On-chain / DeFi agent'
];

function bandFor(raw) {
  if (raw === LAYER_BANDS.containedAt) return 'contained';
  if (raw <= LAYER_BANDS.exposedAtOrBelow) return 'exposed';
  return 'partial';
}

// The highest total the table allows: every question at its best option.
function maxTotal() {
  const best = Math.max.apply(null, POINTS);
  return DIMENSIONS.reduce(function (sum, d) { return sum + d.questions.length * best; }, 0);
}

function scoreFor(total) {
  return Math.round(total / maxTotal() * 100);
}

function safetyFor(score) {
  for (let i = 0; i < SAFETY.length; i++) {
    if (score >= SAFETY[i].from) return SAFETY[i].word;
  }
  return SAFETY[SAFETY.length - 1].word;
}

// Reads the request's answers: a list of [dimension, question, option], all
// whole numbers counted from 0. Gives { picks } where picks[d][q] is the
// option chosen, or { refusal } with the reason in one plain sentence.
function readAnswers(answers) {
  if (!Array.isArray(answers)) {
    return { refusal: 'The answers must be a list of numbers.' };
  }
  const picks = DIMENSIONS.map(function (d) {
    return d.questions.map(function () { return null; });
  });
  for (let i = 0; i < answers.length; i++) {
    const a = answers[i];
    if (!Array.isArray(a) || a.length !== 3 || !a.every(Number.isInteger)) {
      return { refusal: 'Each answer must be three whole numbers: dimension, question, option.' };
    }
    const d = a[0];
    const q = a[1];
    const o = a[2];
    if (d < 0 || d >= DIMENSIONS.length
      || q < 0 || q >= DIMENSIONS[d].questions.length
      || o < 0 || o >= DIMENSIONS[d].questions[q].options.length) {
      return { refusal: 'An answer names a number outside the assessment.' };
    }
    if (picks[d][q] !== null) {
      return { refusal: 'A question is answered twice.' };
    }
    picks[d][q] = o;
  }
  for (let d = 0; d < picks.length; d++) {
    for (let q = 0; q < picks[d].length; q++) {
      if (picks[d][q] === null) {
        return { refusal: 'Every question must be answered once.' };
      }
    }
  }
  return { picks: picks };
}

// Computes the score, the safety word and the layers from the numbers, and
// gives the questions and chosen options in the table's own words.
function assess(picks) {
  let total = 0;
  const layers = [];
  const lines = [];
  DIMENSIONS.forEach(function (dim, d) {
    let raw = 0;
    dim.questions.forEach(function (question, q) {
      const o = picks[d][q];
      raw += POINTS[o];
      lines.push({ layer: dim.name, question: question.text, answer: question.options[o] });
    });
    total += raw;
    layers.push({ name: dim.name, band: bandFor(raw), raw: raw });
  });
  const score = scoreFor(total);
  return { score: score, safety: safetyFor(score), layers: layers, lines: lines };
}

module.exports = {
  POINTS: POINTS,
  DIMENSIONS: DIMENSIONS,
  LAYER_BANDS: LAYER_BANDS,
  SAFETY: SAFETY,
  AGENT_TYPES: AGENT_TYPES,
  bandFor: bandFor,
  maxTotal: maxTotal,
  scoreFor: scoreFor,
  safetyFor: safetyFor,
  readAnswers: readAnswers,
  assess: assess
};
