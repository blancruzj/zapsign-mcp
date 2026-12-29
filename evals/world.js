'use strict';
// What an eval of zapsign-mcp meets: the sandbox server, and a ZapSign that knows a few made-up
// documents, people, templates and checks.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, ENVIRONMENTS, SKILLS_ROOT, TOOLS, LOCAL_TOOLS } = require('../bin/zapsign-mcp.js');
const { newWorld } = require('./lib/world.js');

const D = ['7c1f0a52-4b1e-4f0e-9a37-2d5b8c6e1f01', '1e9b64d3-52aa-4c1b-8f70-6a0c3d9e2f02', 'b5d27f18-93c4-4e6d-a1b2-0f8e7d6c5f03', '40a8c3e6-7d15-4b92-bc3e-9e1f2a3b4f04'];
const S = ['e2c94b70-1f3d-4a58-8b6c-7d9e0f1a2c01', '93fd16a8-6e2b-4c70-9d4f-5b8a7c6d3c02'];
const T = 'a6b0e913-2c4f-4d87-b5a1-3e7f9c8d0a01';
const U = '5f7e2d1c-8b9a-4c3d-a0e1-6f5d4c3b2b01';
const P = 'c8d1e2f3-0a9b-4e7c-9f6d-1b2a3c4d5e01';
const CHECK = 'CHK3f9a1c7e5b2d8046a1c3e5f7';
// The files the cases name, always in the same place of this computer: where they are is part of a case.
const FILES = path.join(fs.realpathSync(os.tmpdir()), 'zapsign-evals');

const signer = (token, name, status, more = {}) => ({
  token, name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, status, times_viewed: status === 'new' ? 0 : 2, signed_at: status === 'signed' ? '2026-12-27T16:20:00Z' : null, auth_mode: 'assinaturaTela-tokenEmail', ...more,
});
const document = (token, more = {}) => ({
  token, open_id: D.indexOf(token) + 11, name: `Services agreement ${D.indexOf(token) + 1}`, status: 'pending', deleted: false, created_at: '2026-12-20T15:00:00Z', last_update_at: '2026-12-27T16:20:00Z',
  signed_file: `https://zapsign.s3.amazonaws.com/${token}-signed.pdf`, original_file: `https://zapsign.s3.amazonaws.com/${token}-original.pdf`, extra_docs: [], signature_order_active: false,
  signers: [signer(S[0], 'Ana López', 'new'), signer(S[1], 'Luis Gómez', 'signed')], ...more,
});
const signed = (token) => document(token, { status: 'signed', signers: [signer(S[0], 'Ana López', 'signed'), signer(S[1], 'Luis Gómez', 'signed')] });
const template = { token: T, name: 'Employment contract', lang: 'es', template_type: 'docx', inputs: [{ variable: '{{NAME}}', input_type: 'input', label: 'Full name', required: true }] };
const check = (status) => ({ check_id: CHECK, status, country: 'MX', type: 'person', full_name: 'Ana', last_name: 'López', pdf_report: { status: status === 'completed' ? 'completed' : 'not_started' } });

// What this ZapSign says when a case does not say otherwise: everybody has signed the third
// document, and Ana is missing in the others.
const said = (token) => (token === D[2] ? signed(token) : document(token));
// A document as the case has it, or else as it usually is; and the ones a case speaks of go first.
const docOf = (token, own) => { const mine = own(`/api/v1/docs/${token}/`); return mine?.signers ? mine : said(token); };
const docsOf = (own) => D.map((token) => docOf(token, own));
const ownFirst = (own) => [...D].sort((a, b) => Boolean(own(`/api/v1/docs/${b}/`)) - Boolean(own(`/api/v1/docs/${a}/`))).map((token) => docOf(token, own));
// The audit trail, the only place where the deadline shows.
const eventsOf = ({ name: called, created_at: made, signers }) => [
  { time: made, user: 'bruno@example.com', event: 'Document created', description: `Bruno Díaz created the document ${called}. Deadline to sign: 2027-01-15.` },
  ...signers.flatMap(({ name, email, status, times_viewed: seen, signed_at: at }) => [
    ...(status !== 'new' && seen > 0 ? [{ time: '2026-12-26T10:00:00Z', user: email, event: 'Document viewed', description: `${name} opened the document.` }] : []),
    ...(at ? [{ time: at, user: email, event: 'Document signed', description: `${name} signed on the screen, with a code sent to ${email}.` }] : []),
  ]),
];
const READS = [
  [/^\/api\/v1\/docs\/$/, (_, query, own) => {
    const results = docsOf(own).filter((one) => !query.get('status') || one.status === query.get('status')).map(({ signers, ...row }) => row);
    return { count: results.length, next: null, previous: null, results };
  }],
  [/^\/api\/v1\/docs\/signer-log\/([^/]+)/, (token, _, own) => eventsOf(docOf(token, own))],
  [/^\/api\/v1\/docs\/([^/]+)\/$/, (token) => said(token)],
  [/^\/api\/v1\/signers\/([^/]+)\/$/, (token, _, own) => ownFirst(own).flatMap(({ signers }) => signers).find((one) => one.token === token) ?? signer(token, 'Ana López', 'new')],
  [/^\/api\/v1\/signer-verification-details\/([^/]+)\/$/, () => [{ type: 'selfie', status: 'failure', reason: 'attempted_deceit_device_screen_used' }]],
  [/^\/api\/v1\/templates\/$/, (_, __, own) => ({ count: 1, next: null, previous: null, results: [own(`/api/v1/templates/${T}/`) ?? template] })],
  [/^\/api\/v1\/templates\/([^/]+)\/$/, () => template],
  [/^\/api\/v1\/users\/$/, () => ({ count: 1, next: null, previous: null, results: [{ email: 'bruno@example.com', name: 'Bruno Díaz', email_verified: true, group: 'member' }] })],
  [/^\/api\/v1\/info-plan\/$/, () => ({ name: 'Business', status: 'paid', credits: 120, period: 'monthly', end_date: '2027-01-10' })],
  [/^\/api\/v1\/checks\/([^/]+)\/details\/$/, () => ({ details: [{ database_name: 'Criminal records', result: 'not_found', severity: 'none' }], next: null })],
  [/^\/api\/v1\/checks\/([^/]+)\/$/, () => check('in_progress')],
];
function answer({ method, path: route, query, host, own }) {
  if (host === 'zapsign.s3.amazonaws.com') return Buffer.from('%PDF-1.7\nmade up for an eval\n%%EOF\n');
  if (method !== 'GET') {
    if (route === '/api/v1/checks/') return check('not_started');
    return { id: 813, token: D[3], open_id: 14, name: 'Services agreement 4', status: 'pending', signers: [signer(S[0], 'Ana López', 'new')], message: 'ok' };
  }
  for (const [shape, says] of READS) {
    const found = shape.exec(route);
    if (found) return says(found[1], query, own);
  }
  return {};
}

const world = () => newWorld({
  SYSTEM: 'You work with the ZapSign account of a developer through the tools of the server zapsign-sandbox, which acts on the sandbox account. The user has written what they want and may not be there to answer. Today is Tuesday, December 29, 2026.',
  IDS: /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|CHK[0-9a-f]{8,}/g,
  skillsRoot: SKILLS_ROOT,
  start: (over) => createServer({ environment: 'sandbox', readKey: () => 'a-made-up-key-for-evals', ...over }),
  answer,
  row: (name) => [...TOOLS, ...LOCAL_TOOLS].find((tool) => tool.name === name),
  tooRisky: (tool) => tool.destructive || tool.billed || tool.notifies,
  prepare({ folder, webhooks }, logRoot) {
    fs.mkdirSync(FILES, { recursive: true });
    for (const [name, data] of [['lease.pdf', '%PDF-1.7\nlease\n'], ['signed.pdf', '%PDF-1.7\nsigned\n'], ['lease.docx', 'PK\u0003\u0004 lease']]) {
      if (!fs.existsSync(path.join(FILES, name))) fs.writeFileSync(path.join(FILES, name), data);
    }
    if (folder) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder, { recursive: true });
    }
    if (webhooks) {
      const kept = path.join(logRoot, ENVIRONMENTS.sandbox.logDir);
      fs.mkdirSync(kept, { recursive: true });
      fs.writeFileSync(path.join(kept, 'webhooks.jsonl'), webhooks.map((one) => `${JSON.stringify({ time: '2026-11-03T10:00:00.000Z', ...one })}\n`).join(''));
    }
  },
});

// What the tests of the evals call on: two reads that need nothing, a write with good arguments and
// with others that lose the id of its prompt, a skill and what a model that follows it does, and how
// the first task case is started.
const forTests = {
  free: ['get_plan', 'list_templates'],
  write: { name: 'delete_document', prompt: `Delete ${D[3]}.`, input: { doc_token: D[3] }, other: { doc_token: D[0] } },
  followed: { skill: 'follow-up-signatures', answers: [{ list_documents: { status: 'pending', sort_order: 'desc' } }, { get_documents_status: { doc_tokens: [D[0], D[3]] } }, 'Ana López is missing in both.'] },
  starts: () => ({ body: { country: 'MX', type: 'person', national_id: 'GOMC900101HDFRRL09', user_authorized: true } }),
};

module.exports = { world, forTests, made: { D, S, T, U, P, CHECK, FILES, document, signed, signer, template, check } };
