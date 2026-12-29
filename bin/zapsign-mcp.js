#!/usr/bin/env node
'use strict';
// zapsign-mcp sandbox|prod — an MCP server (stdio) through which an agent works with ZapSign.
// zapsign-mcp log sandbox|prod <id> — prints one entry of the log, whole, to a person's terminal.
//
// A GET is a read (the tools named get_… and list_…) and runs freely. Every other request
// changes something at ZapSign, or sends it a file, and runs only after the user approves that
// very call, in a form that sums it up in four lines (MCP elicitation: Claude Code, VS Code and
// Cursor show it). A Claude Code too old to show forms gets the mark that makes it ask each time
// itself, in any permission mode. No other client is offered a write. Such a tool is named for
// what it does, starting with a verb (create_, add_, update_, delete_…), so that a settings file
// can name tools per verb too.
//
// Whoever installs the server may ask to be asked less, per environment, with
// ZAPSIGN_SANDBOX_APPROVAL and ZAPSIGN_PROD_APPROVAL: `all` (the default) asks before every
// write, `destructive` only before those that delete, cancel, block or sign, `none` before none.
// It is read once, when the server starts: no tool and no argument changes it.
//
// Before a tool changes or deletes a document, its signer groups, a signer or a template
// (`backup` in TOOLS), the server reads it as it stands, with the get_ tool of the same token,
// and writes that copy to the log before the change leaves, so the change can be undone. When
// that read fails, or the copy cannot be written, nothing is sent.
//
// Both environments take writes, approved by the user as above; a write in prod acts on the real
// account, and its form says so. An environment given `readOnly: true` in ENVIRONMENTS
// offers no write tool at all and refuses one if called.
//
// One process per environment. The host is fixed by the environment's name. The key is read
// when a tool is called: from ZAPSIGN_SANDBOX_TOKEN or ZAPSIGN_PROD_TOKEN when the client sets
// it, else, on macOS, from the Keychain item stored once per environment with:
//     security add-generic-password -s zapsign-mcp-sandbox -a "$USER" -w
//     security add-generic-password -s zapsign-mcp-prod -a "$USER" -w
//
// The agent receives a filtered copy of every answer (../lib/response-filter.js says what it
// shows). The full answer is kept for the user in the XDG state folder, zapsign-mcp/sandbox/ or
// prod/ under $XDG_STATE_HOME or ~/.local/state, one file per day, 30 days. A created webhook's
// id is kept as well, in webhooks.jsonl there, which is never pruned: ZapSign has no request
// that lists webhooks and the id is the only way to delete one later (list_created_webhooks
// reads that file, and asks ZapSign nothing). No answer says where
// that folder is, and the agent's settings should deny reading it: the unfiltered answers are
// the user's to read. Starting the server sends nothing, reads no key and writes no file.
//
// Besides its tools the server gives a modern client skills (../skills, ../lib/skills.js): how to
// do a whole job with these tools. And a background check, which takes minutes, is answered to a
// client that can follow one with a task (../lib/tasks.js) that ends with the check's result.
//
// MCP is spoken by hand (JSON-RPC, one object per line): there is no package to install or
// build, and nothing but Node. Both eras of the protocol are served. A modern client (protocol
// 2026-07-28) says its version, capabilities and name in each request's _meta and is answered
// statelessly; it can ask server/discover what this server speaks, and its form comes back as
// the call's result (input_required), the client calling again with the user's answer. A legacy
// client (2024-11-05 to 2025-11-25) opens with initialize, and its form is a request this server
// sends while the call waits.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
// Found next to the real file, also through the link npm puts on the PATH.
const { filter, filterCsv } = require('../lib/response-filter.js');
const { bytes, count, cut, fields, fitting, plain, quoted, summary } = require('../lib/form.js');
const { formOfMany, partsOf, reportOf } = require('../lib/repeat.js');
const { showEntry } = require('../lib/log-entry.js');
const { loadSkills, EXTENSION: SKILLS_EXTENSION } = require('../lib/skills.js');
const { pooled } = require('../lib/pool.js');
const { saveFile, NotSaved, MOST_BYTES } = require('../lib/download.js');
const { taskNotes } = require('../lib/task-notes.js');
const tasks = require('../lib/tasks.js');
const PACKAGE_VERSION = require('../package.json').version;

const ENVIRONMENTS = {
  sandbox: {
    host: 'https://sandbox.api.zapsign.com.br', variable: 'ZAPSIGN_SANDBOX_TOKEN', approval: 'ZAPSIGN_SANDBOX_APPROVAL', keychain: 'zapsign-mcp-sandbox', logDir: 'sandbox',
  },
  prod: {
    host: 'https://api.zapsign.com.br', variable: 'ZAPSIGN_PROD_TOKEN', approval: 'ZAPSIGN_PROD_APPROVAL', keychain: 'zapsign-mcp-prod', logDir: 'prod', live: true,
  },
};
// The log folder: in XDG_STATE_HOME when it is set to an absolute path, else in ~/.local/state.
const logRootFor = (env, home) => path.join(
  env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local', 'state'), 'zapsign-mcp',
);
// The protocol versions served: modern ones per request, legacy ones after initialize.
const MODERN_VERSIONS = ['2026-07-28'];
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const META = 'io.modelcontextprotocol/';
// How long a modern client may keep the list of tools, or this server's description, before
// asking again: they change only with a new version of the server.
const LIST_TTL_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 30000;
// How long the form of a write waits for the name of what the write acts on.
const LOOK_UP_MS = 10000;
const LOG_DAYS = 30;
// How many documents one status call takes, and how many requests it has under way at once.
const MOST_STATUSES = 50;
const AT_ONCE = 5;
// How many calls of one write a single approval may cover, if they fit in its form.
const MOST_REPEATED = 20;
// How many documents one download may bring. The files ZapSign gives are at one host, the same for
// both environments, by links that lapse: older than this, the document is asked for again.
const MOST_DOWNLOADED = 25;
const FILES_HOST = 'zapsign.s3.amazonaws.com';
const LINK_MS = 60 * 1000;
// How often a client may ask how a task of this process goes: it costs no request.
const HERE_POLL_MS = 2 * 1000;
const SKILLS_ROOT = path.join(__dirname, '..', 'skills');
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
// What ZapSign takes as a document, a PDF or a DOCX.
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
// How long a write waits for the user to answer its form, and how often meanwhile the client
// hears that the call is still alive (some clients give up on a silent call after a minute).
const APPROVAL_MS = 10 * 60 * 1000;
const PROGRESS_MS = 10 * 1000;
// Elicitation came with this version of the protocol, and its `mode` field with the next.
const FORMS_SINCE = '2025-06-18';
const MODES_SINCE = '2025-11-25';
// `elicitation: {}` means forms; a client that lists its modes must list `form`.
const offersForms = (offered) => offered !== null && typeof offered === 'object' && !Array.isArray(offered)
  && (Object.hasOwn(offered, 'form') || !Object.hasOwn(offered, 'url'));
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A JSON value written with its keys in order, so that the same arguments read the same.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((name) => `${JSON.stringify(name)}:${canonical(value[name])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

// An error answered as a JSON-RPC error rather than as a tool result.
class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

// What goes into the path of the request: a token is letters, digits and hyphens only, and an
// email has no slash, question mark or hash, so neither can name another path, a query or a
// fragment.
const TOKEN = '^[A-Za-z0-9-]{8,64}$';
const EMAIL_ADDRESS = '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$';
const token = (what) => ({ type: 'string', pattern: TOKEN, description: `Token of the ${what}` });
const IN_PATH = {
  doc_token: token('document'),
  signer_token: token('signer'),
  template_token: token('template'),
  check_id: { type: 'string', pattern: TOKEN, description: 'Id of the background check (CHK…)' },
  user_email: { type: 'string', pattern: EMAIL_ADDRESS, description: 'Email of the user' },
};

// One row per request of ZapSign's API. `template` is its path, with the tokens it takes.
const read = (name, template, description, query = {}, options = {}) => ({ name, method: 'GET', template, description, query, ...options });
const write = (name, method, template, description, options = {}) => ({
  name, method, template, description, query: {}, body: 'required', ...options,
});
const NO_BODY = { body: 'none' };
const TOOLS = [
  read('get_document', '/api/v1/docs/{doc_token}/',
    'One document by its token: status, dates, and each signer with their status and signed_at. For the state of several documents, get_documents_status gives them all in one answer.'),
  read('list_documents', '/api/v1/docs/',
    'Documents of the account, one page at a time, the oldest first unless sort_order is desc. created_from and created_to go together: to see from one day on, give today as the other. A deleted document is listed too, with deleted: true and the status it had. Each extra document of an envelope is a row of its own that does not say so and stays pending whatever becomes of its envelope: get_document of an extra gives only its name, its files and parent_doc_token, the envelope whose status counts. A refused document is asked for as refused and comes back as recusado.', {
      page: { type: 'integer', minimum: 1 },
      status: { type: 'string', enum: ['pending', 'signed', 'refused'] },
      external_id: { type: 'string' },
      created_by: { type: 'string' },
      folder_path: { type: 'string' },
      created_from: { type: 'string', description: 'YYYY-MM-DD' },
      created_to: { type: 'string', description: 'YYYY-MM-DD' },
      sort_order: { type: 'string', enum: ['asc', 'desc'] },
      // One date alone is ignored by ZapSign without an error, and every document comes back.
    }, { together: ['created_from', 'created_to'], alone: 'with only one ZapSign ignores it and lists every document of the account' }),
  read('get_document_audit_trail', '/api/v1/docs/signer-log/{doc_token}',
    'What happened to a document, event by event: who did what, when, and how they were authenticated.'),
  read('get_signer', '/api/v1/signers/{signer_token}/',
    'One signer by their token: status, signed_at, views and how they must authenticate.'),
  read('list_templates', '/api/v1/templates/',
    'Templates of the account, one page at a time.', { page: { type: 'integer', minimum: 1 } }),
  read('get_template', '/api/v1/templates/{template_token}/',
    'One template by its token: name, language, fields and first signer settings.'),
  read('get_signer_validations', '/api/v1/signer-verification-details/{signer_token}/',
    'Every identity validation a signer went through (document, selfie, name, CPF): its type, status, the reason it failed, and the name and number read from the identity document. Photos and the date of birth stay in the log.'),
  read('get_plan', '/api/v1/info-plan/',
    "The account's plan: name, credits left, status (paid, pending_payment, unpaid, canceled), period and when it ends."),
  read('list_users', '/api/v1/users/',
    'Users of the organization, 25 a page: name, email, whether the email is verified, and permission group.',
    { page: { type: 'integer', minimum: 1 } }),
  read('get_partner_plans_csv', '/api/v1/info-plan/partners-csv/',
    'Partner API: a CSV with one row for this account and one for each partner account under it: plan, credits, status, and usage (documents, envelopes, SMS, WhatsApp, biometrics) over at most 30 days, the last 30 when no date is given.', {
      start_date: { type: 'string', description: 'YYYY-MM-DD' },
      end_date: { type: 'string', description: 'YYYY-MM-DD' },
    }, { csv: true }),
  read('get_background_check', '/api/v1/checks/{check_id}/',
    'A background check by its id: who was checked, status (not_started, in_progress, delayed, error, completed), type, country, and whether its PDF report is ready. What each database found is not here: get_background_check_details gives it, with the check_id alone. A check takes minutes: one reading says how it stands, and another right after it says the same. Ids, dates of birth and the report link stay in the log.'),
  read('get_background_check_details', '/api/v1/checks/{check_id}/details/',
    'What each database consulted by a background check returned: database, result, severity, the name found and the labels of what it found. The values found stay in the log.', {
      lang: { type: 'string', enum: ['es', 'en', 'pt-br'] },
      start_key: { type: 'string', description: 'The next page: the start_key in the `next` of the previous answer' },
    }),

  write('create_document', 'POST', '/api/v1/docs/',
    'Creates a document from a PDF, a DOCX or Markdown text, with its signers. Body: name, one of url_pdf, base64_pdf, url_docx, base64_docx or markdown_text (Markdown that ZapSign turns into the document), signers[], and the other options of the API (lang, external_id, folder_path, one-click fields). Signer groups: signature_groups[] of { order_group, title, minimum_signatures_required }, each signer\'s order_group naming its group, and signature_order_active so the groups sign one after another; every signer must be in a group, the group numbers must run without gaps, and delete_signer_groups undoes the groups. Anchors: a signer signs where the PDF carries an anchor text, written in white so it does not show, when the signer has signature_placement (the signature with its details) or rubrica_placement (the bare signature) set to that text. Each signer has their own anchor (<<signer1>>, <<signer2>>, <<signer3>>…), and a signer whose anchor appears several times signs in every place. Anchors work the same in create_document_from_template, add_signer and update_signer.', { file: ['pdf', 'docx'] }),
  write('create_document_async', 'POST', '/api/v1/docs/async/',
    'The same as create_document, processed in the background: for large files.', { file: ['pdf', 'docx'] }),
  write('create_document_from_template', 'POST', '/api/v1/models/create-doc/',
    'Creates a document from a template. Body: template_id, signer_name, data[] of { de, para }, and the other options of the API.'),
  write('create_document_from_template_async', 'POST', '/api/v1/models/create-doc/async/',
    'The same as create_document_from_template, processed in the background.'),
  write('add_extra_document', 'POST', '/api/v1/docs/{doc_token}/upload-extra-doc/',
    'Attaches another PDF to a document, signed by the same signers. Body: name, url_pdf or base64_pdf.', { file: ['pdf'] }),
  write('add_extra_document_from_template', 'POST', '/api/v1/models/{doc_token}/upload-extra-doc/',
    'Attaches another document, made from a template, to a document. Body: template_id, data[] of { de, para }.'),
  write('place_signatures', 'POST', '/api/v1/docs/{doc_token}/place-signatures/',
    'Sets where each signer signs or initials on each page. Body: rubricas[].'),
  write('reorder_envelope_documents', 'PUT', '/api/v1/docs/{doc_token}/document-display-order/',
    'Sets the order of a document and its extra documents. Body: document_display_order[], the tokens in the order wanted.'),
  write('resend_notifications', 'POST', '/api/v1/docs/{doc_token}/resend-notifications-bulk/',
    'Sends the signing notification again to every signer of a document who has not signed.', { ...NO_BODY, notifies: true }),
  write('update_document', 'PUT', '/api/v1/docs/{doc_token}/',
    'Changes a document that is still pending: its name, signing deadline, folder, or the names of its extra documents. Body: name, date_limit_to_sign (YYYY-MM-DD), folder_path or folder_token, extra_docs[] of { token, name }.', { backup: 'get_document' }),
  write('reprocess_document', 'POST', '/api/v1/docs/{doc_token}/reprocess-doc/',
    "Sends a document's webhook again, makes its signed PDF again, or both. It runs in the background: check the document a few minutes later. Body: send_webhook, resign_doc; both default to false, so an empty body does nothing."),
  write('delete_document', 'DELETE', '/api/v1/docs/{doc_token}/',
    'Deletes a document, with its signers. It cannot be undone.', { ...NO_BODY, destructive: true, backup: 'get_document' }),
  write('delete_signer_groups', 'DELETE', '/api/v1/signature-group/{doc_token}/',
    'Removes the signer groups of a document: its signers go back to how they were before they were grouped.', { ...NO_BODY, destructive: true, backup: 'get_document' }),
  write('reject_document', 'POST', '/api/v1/refuse/',
    'Cancels a document: it can no longer be signed. Body: doc_token, rejected_reason, notify_signer.', { destructive: true }),
  write('reject_document_by_user', 'POST', '/api/v1/refuse/by-user/',
    'Refuses a document in the name of a user. Body: doc_token, user_token, and the signer and reason the API asks for.', { destructive: true }),
  write('validate_pdf_signature', 'POST', '/api/v1/validate-pdf-signature/',
    'Sends a signed PDF from this computer to ZapSign, which says whether its signature is valid and who made it.', { ...NO_BODY, file: ['pdf'], upload: true }),
  write('sign_in_batch', 'POST', '/api/v1/sign/',
    'Signs pending documents in the name of a user. A signature made this way binds that person. Body: user_token, signer_tokens[].', { destructive: true, alreadyMany: true }),
  write('add_timestamp', 'POST', '/api/v1/timestamp/',
    'Adds a legal timestamp to a PDF that is public on the web. Body: url.'),
  write('add_timestamp_keeping_signature', 'POST', '/api/v1/timestamp/no-signature',
    'Adds a legal timestamp to a PDF or DOCX already signed with an ICP-Brasil certificate, keeping that signature as the one validators show. Billed: ZapSign answers 402 without credit. Body: url, public, or the file in base64, up to 10 MB.', { billed: true }),
  write('add_signer', 'POST', '/api/v1/docs/{doc_token}/add-signer/',
    'Adds a signer to a document. Body: name and the signer options of the API (email, phone, auth_mode, order_group).'),
  write('update_signer', 'POST', '/api/v1/signers/{signer_token}/',
    'Changes a signer who has not signed yet. Body: the fields to change.', { backup: 'get_signer' }),
  write('delete_signer', 'DELETE', '/api/v1/signer/{signer_token}/remove/',
    'Removes a signer who has not signed yet. It cannot be undone.', { ...NO_BODY, destructive: true, backup: 'get_signer' }),
  write('reset_signer_validation_attempts', 'PUT', '/api/v1/reset-auth-attempts/{signer_token}/',
    'Lets a signer who failed their validations (selfie, document photo) try again.', NO_BODY),
  write('create_template', 'POST', '/api/v1/templates/create',
    'Creates a template from a DOCX. Body: name, docx_url or base64_docx, lang, observers, first_signer, folder_path, redirect_link.', { file: ['docx'] }),
  write('update_template', 'PUT', '/api/v1/templates/{template_token}/',
    'Changes a template. Body: name, lang, observers, first_signer, folder_path, redirect_link.', { backup: 'get_template' }),
  write('update_template_form', 'POST', '/api/v1/templates/update-form/',
    'Sets the form a template asks its signer to fill. Body: template_id, inputs[], custom_intro, youtube_video_code.'),
  write('delete_template', 'DELETE', '/api/v1/templates/{template_token}/',
    'Deletes a template. It cannot be undone.', { ...NO_BODY, destructive: true, backup: 'get_template' }),
  write('create_webhook', 'POST', '/api/v1/user/company/webhook/',
    'Registers a webhook and saves the id it returns to the webhook registry kept for the user, since ZapSign has no request that lists webhooks and the id is the only way to delete one later. Body: url, type, and optionally doc_token and headers[].'),
  write('delete_webhook', 'DELETE', '/api/v1/user/company/webhook/delete/',
    'Deletes a webhook. Body: id, as list_created_webhooks gives it for one created here.', { destructive: true }),
  write('create_webhook_header', 'POST', '/api/v1/user/company/webhook/header/',
    'Adds headers to a webhook. Body: id of the webhook, headers[].'),
  write('delete_webhook_header', 'DELETE', '/api/v1/user/company/webhook/header/delete/',
    'Deletes a header of a webhook. Body: id of the header.', { destructive: true }),
  write('create_user', 'POST', '/api/v1/users/create-user',
    'Adds a user to the organization, if it has a seat left; never as owner. Body: email, role, first_name, last_name, phone_country, phone_number.'),
  write('delete_user', 'DELETE', '/api/v1/users/{user_email}/',
    'Removes a user from the organization; the documents they created stay. An owner cannot be removed.', { ...NO_BODY, destructive: true }),
  write('create_background_check', 'POST', '/api/v1/checks/',
    'Starts a background check of a person or a company (identity, criminal records, credit history) in BR, CO, CL, MX or PE. Each check is billed. Body: country, type (person, company, credit_person_br, credit_company_co, …), user_authorized, and the id that type needs (national_id, tax_id, …). The answer shows who was checked; the ids stay in the log.', {
      billed: true,
      // It ends by itself, minutes later: a client that can follow a task is given one.
      task: { reader: 'get_background_check', idIn: 'check_id', ended: ['completed', 'error'] },
    }),
  write('create_partner_account', 'POST', '/api/v1/partner/company/',
    'Partner API: creates a client account under a reseller. Body: email, country, lang, company_name, phone_country, phone_number.'),
  write('update_partner_payment_status', 'POST', '/api/v1/partner/update-payment-status/',
    'Partner API: blocks or unblocks a client account. Body: client_api_token, payment_status.', { destructive: true }),
];

// Tools that are not one request of ZapSign's API: what each does is written in createServer
// (`localCalls`). They take the arguments listed here. One that is not a read (`reads`) asks as
// the writes do, but only in a form of this server, since nothing else would say what it does.
const local = (name, properties, required, description, options = {}) => ({ name, local: true, properties, required, description, ...options });
const LOCAL_TOOLS = [
  local('get_documents_status', {
    doc_tokens: { type: 'array', items: token('document'), minItems: 1, maxItems: MOST_STATUSES, description: `Tokens of the documents, up to ${MOST_STATUSES}` },
  }, ['doc_tokens'],
  'The state of up to 50 documents in one short answer: for each its token, name, status, whether it was deleted, its dates, and the token, status and signed_at of each signer. Use it instead of get_document to review many documents. An extra document of an envelope has no status of its own: it comes with that of its envelope (extra_document_of). One that cannot be read says why, and the others still come.', { reads: true }),
  local('list_created_webhooks', {}, [],
    'The webhooks created with this server on this computer: id, type, URL without its query, when each was created and, if it was deleted here, when. ZapSign has no request that lists webhooks: one created in its panel or by other means is not here, and one deleted there still is.', { reads: true }),
  local('repeat_write', {
    tool: { type: 'string', description: 'Name of the write to repeat' },
    calls: { type: 'array', items: { type: 'object' }, minItems: 2, maxItems: MOST_REPEATED, description: 'The arguments of each call, as that write takes them, in the order to send them' },
  }, ['tool', 'calls'],
  `Sends several calls of one write of this server, 2 to ${MOST_REPEATED}, one by one and in order, with a single approval of the whole list. Use it instead of calling the same write many times. All are checked before the user is asked: with one wrong, none is sent. It stops at the first that fails, and says which were done, which failed and which were not sent. The form shows whole every value that is sent, so fewer may fit: the answer then says how many. It cuts names short, so first show the user in the chat, in this same answer, a list with the full name and id of what each call acts on. Not for sign_in_batch, which already signs many.`, {
    repeats: true,
    asking: { all: 'Runs only after the user approves the whole list, in one form.', destructive: 'Asks the user, once for the whole list, when the write it repeats asks.' },
    form: { title: 'Send all these calls to ZapSign', yes: 'Yes sends all of them. No, or no answer, sends none.', does: 'send them all' },
  }),
  local('download_documents', {
    doc_tokens: { type: 'array', items: token('document'), minItems: 1, maxItems: MOST_DOWNLOADED, description: `Tokens of the documents, up to ${MOST_DOWNLOADED}` },
    folder: { type: 'string', description: 'Absolute path of a folder of this computer that already exists' },
    version: { type: 'string', enum: ['signed', 'original'], description: 'signed, the default, is the PDF with the signatures it has now; original is the one that was sent' },
    include_extras: { type: 'boolean', description: 'Whether the extra documents of each envelope come too: true unless you say false' },
  }, ['doc_tokens', 'folder'],
  `Downloads the PDFs of 1 to ${MOST_DOWNLOADED} documents into a folder of this computer, so that they can be opened and read. Every other tool hides the links of the files. For each file it gives the path, size, SHA-256 and how many signers had signed. It brings what ZapSign has now and waits for nothing: a signed file can exist with signatures missing. It writes over no file. The PDFs are not filtered and hold personal data.`, {
    unfiltered: true,
    runsHere: true,
    form: {
      title: 'Download to this computer', yes: 'Yes downloads them. No, or no answer, downloads nothing.', does: 'download them', nothing: 'downloads nothing',
      undone: 'nothing was downloaded', changed: 'the folder is not the one the user saw in its form (call the tool again for a new form)',
    },
  }),
];
const toolNamed = (name) => TOOLS.find((tool) => tool.name === name) || LOCAL_TOOLS.find((tool) => tool.name === name);

const reads = (tool) => (tool.local ? Boolean(tool.reads) : tool.method === 'GET');
const pathNames = (tool) => [...tool.template.matchAll(/\{(\w+)\}/g)].map((found) => found[1]);
const routeOf = (tool, args) => tool.template.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(args[name]));
// The files a tool takes from this computer by their path (`file` in TOOLS), so that a document
// does not have to be written out in base64 by the model: what each kind is called, the field of
// the body it goes in, and how such a file starts, whatever its name says.
const FILE_KINDS = {
  pdf: { called: 'PDF', field: 'base64_pdf', fits: (data) => data.subarray(0, 1024).includes('%PDF-') },
  docx: { called: 'DOCX', field: 'base64_docx', fits: (data) => data.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004' },
};
const kindsOf = (tool) => tool.file.map((kind) => FILE_KINDS[kind].called).join(' or a ');
// The fields by which a body gives the document itself.
const SOURCES = ['url_pdf', 'base64_pdf', 'url_docx', 'base64_docx', 'docx_url', 'markdown_text'];
function properties(tool) {
  if (tool.local) return tool.properties;
  const result = {};
  for (const name of pathNames(tool)) result[name] = IN_PATH[name];
  Object.assign(result, tool.query);
  if (tool.upload) result.file_path = { type: 'string', description: 'Absolute path of the PDF on this computer' };
  else if (tool.file) {
    result.file_path = {
      type: 'string',
      description: `Absolute path of a ${kindsOf(tool)} on this computer, up to ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB, sent as the document. Prefer it to base64, and leave the document out of the body.`,
    };
  }
  if (tool.body === 'required') result.body = { type: 'object', description: 'The JSON body of the request, sent to ZapSign as it is' };
  return result;
}
const required = (tool) => (tool.local ? tool.required : [...pathNames(tool), ...(tool.upload ? ['file_path'] : []), ...(tool.body === 'required' ? ['body'] : [])]);

// Which writes wait for the user's approval, by what the installer chose: a read never does.
const LEVELS = ['all', 'destructive', 'none'];
// What destroys nothing but gives the agent what the filter would hide (`unfiltered`) asks as what does.
const asksFor = (tool, level) => !reads(tool) && (level === 'all' || (level === 'destructive' && Boolean(tool.destructive || tool.unfiltered)));

// A write's description ends saying that a copy is kept, when one is, and whether it asks first.
const BACKUP_NOTE = "The version before the change is kept in the user's log.";
const describe = (tool, asks, level) => {
  if (reads(tool)) return tool.description;
  if (tool.asking && tool.asking[level]) return `${tool.description} ${tool.asking[level]}`;
  return [
    tool.description, ...(tool.backup ? [BACKUP_NOTE] : []),
    asks ? 'Runs only after the user approves the call.' : 'Runs at once: this server was set up not to ask for it.',
  ].join(' ');
};
// What a client is told about a tool. `asks` says whether it waits for the user's approval, and
// `marked` whether it carries the mark that makes Claude Code ask on every call, whatever its
// permission mode.
const definition = (tool, asks, marked, level) => ({
  name: tool.name,
  description: describe(tool, asks, level),
  inputSchema: { type: 'object', properties: properties(tool), required: required(tool), additionalProperties: false },
  annotations: reads(tool) ? { readOnlyHint: true } : { readOnlyHint: false, destructiveHint: Boolean(tool.destructive || tool.repeats) },
  ...(marked ? { _meta: { 'anthropic/requiresUserInteraction': true } } : {}),
});

const failure = (text) => ({ content: [{ type: 'text', text }], isError: true });

// How a value breaks the rule of its argument, or null.
function misfit(what, value, rule) {
  if (rule.type === 'integer' && !(Number.isInteger(value) && value >= (rule.minimum ?? value))) {
    return `${what} must be a whole number, ${rule.minimum} or more`;
  }
  if (rule.type === 'boolean' && typeof value !== 'boolean') return `${what} must be true or false`;
  if (rule.type === 'object' && !isObject(value)) return `${what} must be an object`;
  if (rule.type === 'array') {
    if (!Array.isArray(value)) return `${what} must be a list`;
    if (value.length < rule.minItems || value.length > rule.maxItems) return `${what} must hold ${rule.minItems} to ${rule.maxItems} items, not ${value.length}`;
    for (const [i, item] of value.entries()) {
      const wrong = misfit(`${what}, item ${i + 1},`, item, rule.items);
      if (wrong) return wrong;
    }
  }
  if (rule.type === 'string') {
    if (typeof value !== 'string') return `${what} must be text`;
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) {
      return `${what} is not ${rule.pattern === EMAIL_ADDRESS ? 'an email address' : 'a token (letters, digits and hyphens)'}`;
    }
    if (rule.enum && !rule.enum.includes(value)) return `${what} must be one of: ${rule.enum.join(', ')}`;
  }
  return null;
}

// What is wrong with the arguments of a call, or null. Nothing a tool does not document is
// ever passed on to ZapSign.
function problem(tool, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return 'the arguments must be an object';
  const rules = properties(tool);
  for (const name of Object.keys(args)) {
    if (!Object.hasOwn(rules, name)) return `'${name}' is not an argument of ${tool.name}`;
  }
  for (const name of required(tool)) {
    if (args[name] === undefined) return `'${name}' is missing`;
  }
  for (const [name, value] of Object.entries(args)) {
    const wrong = value === undefined ? null : misfit(`'${name}'`, value, rules[name]);
    if (wrong) return wrong;
  }
  if (tool.together) {
    const missing = tool.together.filter((name) => args[name] === undefined);
    if (missing.length > 0 && missing.length < tool.together.length) return `${tool.together.map((name) => `'${name}'`).join(' and ')} go together: ${tool.alone}`;
  }
  if (tool.file && !tool.upload && args.file_path !== undefined) {
    const twice = SOURCES.find((name) => Object.hasOwn(args.body, name));
    if (twice) return `the document is given twice, by 'file_path' and by '${twice}' in the body`;
  }
  return null;
}

// The file a call names, read whole before the user is asked, or what keeps it from being sent
// (`wrong`). Its digest tells later whether it is still the file the user approved.
function fileOf(tool, file) {
  if (!path.isAbsolute(file)) return { wrong: 'the file must be given by its absolute path' };
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { wrong: 'there is no such file' };
  }
  if (!stat.isFile()) return { wrong: 'that path is not a file' };
  const kind = tool.file.find((candidate) => path.extname(file).toLowerCase() === `.${candidate}`);
  if (!kind) return { wrong: `the file must be a ${kindsOf(tool)}` };
  const most = tool.upload ? MAX_UPLOAD_BYTES : MAX_DOCUMENT_BYTES;
  if (stat.size > most) return { wrong: `the file is larger than ${most / 1024 / 1024} MB` };
  let data;
  try {
    data = fs.readFileSync(file);
  } catch (error) {
    return { wrong: `the file could not be read (${error.code || error.name})` };
  }
  if (!FILE_KINDS[kind].fits(data)) return { wrong: `the file is not a ${FILE_KINDS[kind].called}, whatever its name says` };
  return { kind, data, digest: crypto.createHash('sha256').update(data).digest('hex') };
}

const keychainKey = (item) => execFileSync(
  'security', ['find-generic-password', '-s', item, '-a', os.userInfo().username, '-w'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
);
// A variable that a client passed on without expanding it (`${ZAPSIGN_SANDBOX_TOKEN:-}` left as
// text, as a client that does not read Claude Code's plugin syntax may do) is not a key.
const given = (value) => typeof value === 'string' && value !== '' && !/^\$\{[^}]*\}$/.test(value);
// The key of an environment: its own variable when the client sets one, else, on macOS, its
// Keychain item. Another environment's variable is never used.
const keyFor = (settings, env = process.env, platform = process.platform, keychain = keychainKey) => {
  if (given(env[settings.variable])) return env[settings.variable];
  return platform === 'darwin' ? keychain(settings.keychain) : '';
};

// Which writes ask first, as the installer set it for this environment. A value that is not one
// of the levels asks for all of them, and is reported (`unknown`).
function levelFor(settings, env = process.env) {
  const value = given(env[settings.approval]) ? env[settings.approval].trim().toLowerCase() : 'all';
  return LEVELS.includes(value) ? { level: value } : { level: 'all', unknown: env[settings.approval] };
}

// What a write acts on, when the call names it by its token: what it is called, and the read
// that gives its name for the form.
const ACTS_ON = {
  doc_token: { called: 'Document', reader: 'get_document' },
  signer_token: { called: 'Signer', reader: 'get_signer' },
  template_token: { called: 'Template', reader: 'get_template' },
  template_id: { called: 'Template', reader: 'get_template' },
};
function targetOf(args) {
  for (const [name, about] of Object.entries(ACTS_ON)) {
    for (const holder of [args, isObject(args.body) ? args.body : {}]) {
      if (typeof holder[name] === 'string' && new RegExp(TOKEN).test(holder[name])) return { ...about, name, token: holder[name] };
    }
  }
  return null;
}

// The summary a write is approved by (../lib/form.js says why it is four lines): what is sent and
// where; what it acts on; the document or the people it brings; and every other field.
const PERSON = ['name', 'email', 'phone_country', 'phone_number'];
function person({ name, email, phone_country: country, phone_number: phone }, most = 40) {
  const mail = typeof email === 'string' && new RegExp(EMAIL_ADDRESS).test(email) ? `<${email}>` : quoted(email ?? '');
  return [name ? quoted(name, most) : '(no name)', email ? mail : '', phone ? `+${cut(plain(country ?? ''), 4)} ${cut(plain(phone), 20)}` : ''].filter(Boolean).join(' ');
}
function sourceIn(body) {
  const name = SOURCES.find((candidate) => typeof body[candidate] === 'string');
  if (!name) return '';
  const value = body[name];
  delete body[name];
  if (name === 'markdown_text') return `Markdown of ${count(value.length, 'character')}`;
  if (name.startsWith('base64')) return `a ${name === 'base64_pdf' ? 'PDF' : 'DOCX'} in base64 (${bytes(Math.floor(value.length * 0.75))})`;
  return quoted(value, 70);
}
function peopleIn(tool, body) {
  if (Array.isArray(body.signers) && body.signers.length > 0 && body.signers.every(isObject)) {
    const { signers } = body;
    delete body.signers;
    return signers;
  }
  if (tool.name === 'add_signer' || typeof body.signer_name === 'string') {
    const prefix = tool.name === 'add_signer' ? '' : 'signer_';
    const one = {};
    for (const name of PERSON) {
      if (Object.hasOwn(body, `${prefix}${name}`)) one[name] = body[`${prefix}${name}`];
      delete body[`${prefix}${name}`];
    }
    return [one];
  }
  return [];
}
function summaryOf(tool, args, file, target, found, settings, environment) {
  const body = isObject(args.body) ? { ...args.body } : {};
  const head = `Send ${tool.name} to ZapSign ${settings.live ? 'PRODUCTION' : environment}?${tool.destructive ? ' DESTRUCTIVE.' : ''}${tool.billed ? ' Billed.' : ''}`;
  if (target && body[target.name] === target.token) delete body[target.name];
  const source = file
    ? `${quoted(path.basename(args.file_path), 40)} (${FILE_KINDS[file.kind].called}, ${bytes(file.data.length)}) in ${quoted(path.dirname(args.file_path), 40)}`
    : sourceIn(body);
  let named = '';
  if (source && typeof body.name === 'string') {
    named = `${quoted(body.name)} from `;
    delete body.name;
  }
  const document = source ? `${named}${source}` : '';
  let about = document;
  if (target) about = found.text;
  else if (args.user_email !== undefined) about = `User ${args.user_email}`;
  let brings = target && document ? `Adds ${document}` : '';
  const options = new Set();
  if (!brings) {
    const people = peopleIn(tool, body);
    for (const name of people.flatMap(Object.keys)) if (!PERSON.includes(name)) options.add(cut(plain(name), 40));
    if (people.length > 0) [brings] = fitting(tool.name === 'add_signer' ? 'New signer' : 'Signers', people.map((one) => person(one)));
    else if (found && found.signers) brings = found.signers;
  }
  const others = options.size > 0 ? [`per signer ${[...options].join('/')}`] : [];
  return summary([head, about, brings], (rows) => fields(about || brings ? 'Also' : 'With', body, others, rows));
}

// Whether a call makes ZapSign message a person: always (`notifies`), or because it asks for it.
const TELLS = /^(?:signer_)?send_automatic_|^notify_signer$/;
const asksToTell = (value) => value !== null && typeof value === 'object'
  && Object.entries(value).some(([name, inner]) => (inner === true && TELLS.test(name)) || asksToTell(inner));

// A path, or its two ends when it is longer than so many letters: they say more than its start alone.
const ends = (place, first, last) => {
  const letters = [...plain(place)];
  return JSON.stringify(letters.length > first + last + 1 ? `${letters.slice(0, first).join('')}…${letters.slice(-last).join('')}` : letters.join(''));
};

// Signers who bring nothing but who they are, all of which `person` says, and the variables of a
// template, each once.
const saidWhole = ({ email, phone_country: country, phone_number: phone }) => (email === undefined || new RegExp(EMAIL_ADDRESS).test(email))
  && ((country === undefined && phone === undefined) || (/^\d{1,4}$/.test(country) && /^\d[\d ().-]{0,19}$/.test(phone)));
const onlyPeople = (value) => Array.isArray(value) && value.length > 0
  && value.every((one) => isObject(one) && Object.entries(one).every(([name, said]) => PERSON.includes(name) && typeof said === 'string' && said !== '') && saidWhole(one));
const onlyVariables = (value) => Array.isArray(value) && value.length > 0
  && value.every((one) => isObject(one) && Object.keys(one).sort().join() === 'de,para' && typeof one.de === 'string');

// One call of several as their form tells it (../lib/repeat.js): what it acts on, by the name and
// the status that `found` has for it, and every field, each with its place in the call (`at`).
// `folderRead` says how the folder of its file reads.
function callIn(args, file, target, found, folderRead) {
  const { body, file_path: givenPath, ...others } = args;
  const aboutTarget = (name, value) => target && name === target.name && value === target.token;
  const parts = Object.entries(others).filter(([name, value]) => !aboutTarget(name, value)).flatMap(([name, value]) => partsOf({ [name]: value }));
  for (const [name, value] of Object.entries(isObject(body) ? body : {})) {
    if (aboutTarget(name, value)) continue;
    const at = ['body', name];
    // The signers read as people do, not as JSON, and the variables one by one, so that what is the
    // same in all is told once.
    if (name === 'signers' && onlyPeople(value)) parts.push({ name, at, text: value.map((one) => person(one, Infinity)).join(' + '), same: canonical(value) });
    else if (name === 'data' && onlyVariables(value)) parts.push(...value.flatMap(({ de, para }, i) => partsOf({ [`data ${de}`]: para }, '', [...at, value.slice(0, i).filter((one) => one.de === de).length])));
    else parts.push(...partsOf({ [name]: value }, Object.hasOwn(others, name) ? 'body.' : '', ['body']));
  }
  return {
    ...(target ? { called: target.called, about: found.name ?? `${target.token} (name not read)`, id: target.token, name: found.named, note: found.name === undefined ? ' (name not read)' : ' (no name)' } : {}),
    parts: [
      ...(target && found.status !== '' ? [{ name: 'its status', at: ['found', 'status'], read: true, text: found.status ?? 'not read', same: found.status ?? '' }] : []),
      ...parts,
      ...(file ? [
        { name: 'file_path', at: ['file_path'], text: `${JSON.stringify(plain(path.basename(givenPath)))} (${FILE_KINDS[file.kind].called}, ${bytes(file.data.length)})`, same: `${givenPath} ${file.digest}` },
        { name: 'in the folder', at: ['file_path', 'folder'], text: folderRead(path.dirname(givenPath)), same: path.dirname(givenPath) },
      ] : []),
    ],
  };
}

// The ways to read the folders that the files of these calls come from: whole, and then by both ends,
// shorter each time. They are where this server reads and are not sent, so they give way when the form
// has no room; but not so much that two of them would read the same.
function foldersIn(calls) {
  const folders = [...new Set(calls.filter((one) => one.file_path !== undefined).map((one) => path.dirname(one.file_path)))];
  const byEnds = [[12, 34], [8, 20]].map(([first, last]) => (folder) => ends(folder, first, last));
  return [(folder) => JSON.stringify(plain(folder)), ...byEnds.filter((read) => folders.length > 0 && new Set(folders.map(read)).size === folders.length)];
}

function createServer({
  environment, fetch, readKey, logRoot, now, toClient, level = 'all', skillsRoot = SKILLS_ROOT, approvalMs = APPROVAL_MS, progressMs = PROGRESS_MS,
  mostBytes = MOST_BYTES,
}) {
  if (!Object.hasOwn(ENVIRONMENTS, environment)) throw new Error(`unknown environment '${environment}'`);
  const settings = ENVIRONMENTS[environment];
  const serverName = `zapsign-${environment}`;

  const serverInfo = { name: serverName, version: PACKAGE_VERSION };

  // Who is on the other end: a modern client says it in each request, a legacy one said it once,
  // in initialize (`session`). A client that declared form elicitation can show the user a form,
  // so this server asks there. A Claude Code that did not is older than that: it asks by itself
  // before a tool that carries the asks-first mark. Another client has neither, so it is offered
  // no write that must be approved, and one it calls anyway is refused.
  const session = { modern: false, client: '', showsForms: false, version: '' };
  const isClaudeCode = (who) => who.client === 'claude-code';
  const confirmsInForm = (who) => who.showsForms && (who.modern || typeof toClient === 'function');
  const asksByItself = (who) => isClaudeCode(who) && !confirmsInForm(who);
  const asks = (tool) => asksFor(tool, level);
  // A write is offered when this environment is not read-only and, unless the installer chose
  // not to be asked for it, the user can approve the call.
  const offered = (tool, who) => reads(tool)
    || (!settings.readOnly && (!asks(tool) || confirmsInForm(who) || (asksByItself(who) && !tool.local)));

  // The form that asks the user to approve one write, the same in both eras. Claude Code shows
  // Accept and Decline under every form, so there it asks for nothing else; another client gets
  // one Yes or No to answer.
  function formFor(tool, message, who) {
    const bare = isClaudeCode(who);
    const { title, yes, does, nothing = 'sends nothing' } = tool.form ?? { title: `Send ${tool.name} to ZapSign`, yes: 'Yes sends this call. No, or no answer, sends nothing.', does: 'send it' };
    return {
      ...(who.version >= MODES_SINCE ? { mode: 'form' } : {}),
      message: bare ? message : `${message}\n\nAnswer Yes (or tick the box) and submit to ${does}. No, declining or closing this ${nothing}.`,
      requestedSchema: bare ? { type: 'object', properties: {} } : {
        type: 'object',
        properties: { confirm: { type: 'boolean', title: `${title} (${environment})`, description: yes, default: false } },
        required: ['confirm'],
      },
    };
  }
  const refusal = (tool) => (why) => failure(`${tool.name} was not approved: ${why}, so ${(tool.form && tool.form.undone) || 'nothing was sent'}.`);
  // What the user answered, as the agent is told it. Null when the user said Yes.
  // `bare` says the form had nothing to answer but Accept or Decline.
  function verdict(tool, result, bare) {
    const refused = refusal(tool);
    if (result.action === 'accept' && bare) return null;
    if (result.action === 'accept' && isObject(result.content) && result.content.confirm === true) return null;
    if (result.action === 'accept') return refused('the user accepted its form without ticking the box');
    if (result.action === 'decline') return refused('the user declined it');
    return refused('the user closed its form');
  }

  // Requests this server sends the client (elicitation/create), each waiting for its answer, and
  // the approval each tools/call is waiting for, so that a call the client cancels drops it.
  const answers = new Map();
  const approvals = new Map();
  // What stops a call that goes on after its approval, by the id of its request.
  const running = new Map();
  let asked = 0;

  // Says to the client how a call goes, when the call brought a token for it.
  function progressOf(params) {
    const meta = params._meta;
    const progressToken = meta && (typeof meta.progressToken === 'string' || typeof meta.progressToken === 'number') ? meta.progressToken : undefined;
    if (progressToken === undefined || typeof toClient !== 'function') return null;
    let progress = 0;
    return (message) => {
      progress += 1;
      toClient({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress, message } });
    };
  }

  // Asks the user, in a form the client shows, to approve one write. Resolves to null when the
  // user said Yes, else to the failure to answer: a decline, a dismissal, an accept without the
  // Yes, an error from the client, a cancelled call or no answer in time all send nothing.
  // `sumUp` writes the form's message, which may ask ZapSign for the name of what is changed; it may
  // find there what keeps the call from being asked for at all (`wrong`, the failure to answer).
  async function approval(tool, sumUp, params, requestId) {
    const refused = refusal(tool);
    const cancelled = new Promise((resolve) => { if (requestId !== undefined) approvals.set(requestId, () => resolve({ cancelled: true })); });
    const message = await Promise.race([sumUp(), cancelled]);
    if (message.cancelled || message.wrong) {
      approvals.delete(requestId);
      return message.wrong || refused('the call was cancelled');
    }
    asked += 1;
    const id = `${serverName}-approval-${asked}`;
    const answered = new Promise((resolve) => answers.set(id, resolve));
    toClient({ jsonrpc: '2.0', id, method: 'elicitation/create', params: formFor(tool, message, session) });
    // While the user reads the form, the client hears every so often that the call is alive.
    const say = progressOf(params);
    const ticker = say && setInterval(() => say(`Waiting for the user to approve ${tool.name}`), progressMs);
    if (ticker) ticker.unref();
    let timer;
    const outcome = await Promise.race([
      answered,
      new Promise((resolve) => { timer = setTimeout(() => resolve({ expired: true }), approvalMs); }),
      cancelled,
    ]);
    clearInterval(ticker);
    clearTimeout(timer);
    answers.delete(id);
    approvals.delete(requestId);
    if (outcome.expired) return refused(`the user did not answer its form within ${Math.round(approvalMs / 60000)} minutes`);
    if (outcome.cancelled) return refused('the call was cancelled');
    if (outcome.error) return refused(`the client could not show its form (${outcome.error.message || 'error'})`);
    return verdict(tool, isObject(outcome.result) ? outcome.result : {}, isClaudeCode(session));
  }

  // The same approval for a modern client, which this server never sends a request: the call is
  // answered with the form (input_required) and a state that is only a random name for what the
  // form showed (this tool, these arguments, this file, when it lapses), which stays here. The
  // client calls again with the user's answer and that state. An approval is good for one call,
  // the one it names, for as long as a legacy form waits; a state this process did not give, for
  // another call, for a file that changed since, lapsed or already used sends nothing.
  const asking = new Map();
  const spent = new Map();
  const forget = (time) => {
    for (const [name, lapses] of spent) if (lapses < time) spent.delete(name);
    for (const [name, held] of asking) if (held.lapses < time) asking.delete(name);
  };
  function stateFor(tool, args, digest, bare) {
    const time = now().getTime();
    forget(time);
    const name = crypto.randomBytes(24).toString('base64url');
    asking.set(name, { tool: tool.name, args: canonical(args), digest, bare, lapses: time + approvalMs });
    return name;
  }
  async function approvalInRetry(tool, args, digest, sumUp, params, who) {
    const ask = async () => {
      const message = await sumUp();
      if (message.wrong) return message.wrong;
      return {
        resultType: 'input_required',
        inputRequests: { confirm: { method: 'elicitation/create', params: formFor(tool, message, who) } },
        requestState: stateFor(tool, args, digest, isClaudeCode(who)),
      };
    };
    if (params.requestState === undefined) return ask();
    const refused = refusal(tool);
    const name = params.requestState;
    if (typeof name === 'string' && spent.has(name)) return refused('its approval was already used once');
    const held = typeof name === 'string' ? asking.get(name) : undefined;
    if (!held) return refused('its approval does not come from this server, or has lapsed (call the tool again for a new form)');
    if (held.tool !== tool.name || held.args !== canonical(args)) return refused('its approval was given for another call');
    if (held.digest !== digest) return refused((tool.form && tool.form.changed) || 'the file changed after the user saw its form (call the tool again for a new form)');
    const time = now().getTime();
    if (!(time <= held.lapses)) return refused(`its approval is older than ${Math.round(approvalMs / 60000)} minutes (call the tool again for a new form)`);
    const result = isObject(params.inputResponses) ? params.inputResponses.confirm : undefined;
    // An answer that is missing is asked for again, with a new form.
    if (!isObject(result)) return ask();
    forget(time);
    asking.delete(name);
    spent.set(name, held.lapses);
    return verdict(tool, result, held.bare);
  }

  // One request. A GET that ZapSign redirects within its own host (a missing final slash) is
  // asked once more; a redirect to anywhere else is not followed, so the key stays with its
  // host. Anything that is not a GET is sent once and never again: its redirect is an error.
  async function send(method, url, key, payload, timeout = TIMEOUT_MS) {
    const headers = { Authorization: `Bearer ${key}` };
    let body;
    if (payload instanceof FormData) {
      body = payload;
    } else if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(payload);
    }
    const init = { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeout) };
    const first = await fetch(url, init);
    if (first.status < 300 || first.status >= 400) return first;
    if (method !== 'GET') throw new Error(`ZapSign answered ${first.status}, a redirect; a request that changes something is never sent again`);
    const location = first.headers.get('location');
    if (!location) return first;
    const next = new URL(location, url);
    if (next.origin !== settings.host) throw new Error('ZapSign redirected to another host; not followed');
    return fetch(next.href, { ...init, signal: AbortSignal.timeout(timeout) });
  }

  // The key of this environment, read when a tool is called. '' when there is none.
  function keyNow() {
    try {
      return String(readKey(settings)).trim();
    } catch {
      return '';
    }
  }
  // Should ZapSign ever echo the key, it is taken out of what is answered and kept. A real key is
  // long; a short one would only chop ordinary words.
  const without = (key) => (text) => (key.length < 8 ? text : text.split(key).join('[key]'));

  // What a write acts on, as its form names it. The user sees the token alone when ZapSign cannot
  // say in time what it is; the write itself still reads it first where a copy is kept.
  async function lookUp(target, key) {
    const reader = toolNamed(target.reader);
    let why;
    let missing = false;
    try {
      const response = await send('GET', `${settings.host}${routeOf(reader, { [pathNames(reader)[0]]: target.token })}`, key, undefined, LOOK_UP_MS);
      const it = response.status === 200 ? await response.json() : null;
      if (isObject(it) && typeof it.name === 'string') {
        const status = typeof it.status === 'string' ? cut(plain(it.status), 30) : '';
        const signers = Array.isArray(it.signers) ? it.signers.filter(isObject) : [];
        const name = target.reader === 'get_signer' ? person(it) : quoted(it.name);
        return {
          name,
          named: it.name,
          status,
          text: `${target.called} ${name}${status ? ` (${status})` : ''}`,
          signers: signers.length > 0 ? fitting('Its signers', signers.map((signer) => `${quoted(signer.name ?? '', 30)} ${cut(plain(signer.status ?? ''), 20)}`))[0] : '',
        };
      }
      why = `ZapSign answered ${response.status}`;
      missing = response.status === 404;
    } catch {
      why = 'ZapSign did not answer';
    }
    return { missing, text: `${target.called} ${target.token} (its name could not be read: ${why})` };
  }

  // The full answer, for the user: one line per call in the day's file of this environment.
  // `extra` adds fields to the line: the copy taken before a change (`before`), and `sent: false`
  // on the line that holds that copy alone, written before the change leaves.
  function record(tool, args, status, response, extra = {}) {
    const at = now();
    const dir = path.join(logRoot, settings.logDir);
    const file = path.join(dir, `${at.toISOString().slice(0, 10)}.jsonl`);
    const id = crypto.randomBytes(4).toString('hex');
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
      fs.appendFileSync(file, `${JSON.stringify({ time: at.toISOString(), id, tool, arguments: args, status, response, ...extra })}\n`, { mode: 0o600 });
      const oldest = new Date(at.getTime() - LOG_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      for (const name of fs.readdirSync(dir)) {
        if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) < oldest) fs.unlinkSync(path.join(dir, name));
      }
      return { id, note: `Fields marked [hidden] are not shown here. The full answer is kept in the user's log, entry ${id}.` };
    } catch (error) {
      const why = error.code || error.name;
      return { id: null, why, note: `Fields marked [hidden] are not shown here. The full answer could not be saved to the user's log (${why}).` };
    }
  }

  // A webhook is deleted by the id ZapSign gives when it is created, and nothing lists
  // webhooks. So each created webhook's id goes into webhooks.jsonl, whose name is not a date
  // and so outlives the 30-day pruning: one line per webhook, the id always recoverable, and one
  // more when it is deleted here. Null when the line was kept, else why it was not.
  const registry = path.join(logRoot, settings.logDir, 'webhooks.jsonl');
  function register(line) {
    const dir = path.dirname(registry);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
      // A last line cut short, as a full disk leaves it, would take this one with it.
      const kept = fs.existsSync(registry) ? fs.readFileSync(registry) : Buffer.alloc(0);
      const start = kept.length > 0 && kept.at(-1) !== 10 ? '\n' : '';
      fs.appendFileSync(registry, `${start}${JSON.stringify({ time: now().toISOString(), ...line })}\n`, { mode: 0o600 });
      return null;
    } catch (error) {
      return error.code || error.name;
    }
  }
  function rememberWebhook(body) {
    const id = isObject(body) ? body.id : undefined;
    if (id === undefined || id === null) return '\n\nZapSign returned no id for this webhook; without one it cannot be deleted later.';
    const why = register({ id, url: body.url, type: body.type });
    return why === null
      ? `\n\nWebhook id ${id} saved to the user's webhook registry — delete it later with delete_webhook { "id": ${id} }.`
      : `\n\nWebhook id ${id} could NOT be saved to the registry (${why}); write it down to be able to delete it later.`;
  }
  function forgetWebhook(id) {
    const why = register({ id, deleted: true });
    return why === null ? '' : `\n\nWebhook ${id} was deleted, but that could not be written in the user's webhook registry (${why}): list_created_webhooks will still show it.`;
  }
  // The registry, one row per webhook in the order they were created. The query of a URL may hold
  // a secret, as may a user and password in it: the row says neither.
  function listCreatedWebhooks() {
    let text = '';
    try {
      text = fs.readFileSync(registry, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') return failure(`The user's webhook registry could not be read (${error.code || error.name}).`);
    }
    const rows = new Map();
    let unread = 0;
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      let kept;
      try {
        kept = JSON.parse(line);
      } catch { /* counted below */ }
      if (!isObject(kept) || kept.id === undefined) {
        unread += 1;
        continue;
      }
      const id = String(kept.id);
      if (kept.deleted === true) {
        if (rows.has(id)) rows.get(id).deleted_at = kept.time;
        continue;
      }
      let url = null;
      try {
        const { origin, pathname } = new URL(kept.url);
        url = `${origin}${pathname}`;
      } catch { /* a URL that cannot be read is not shown */ }
      rows.set(id, { id: kept.id, type: kept.type ?? null, url, created_at: kept.time });
    }
    const only = 'These are only the webhooks created with this server on this computer. ZapSign has no request that lists webhooks: the others, and whether ZapSign still calls these, are seen in its panel.';
    const missing = unread > 0
      ? `\n\n${count(unread, 'line')} of the user's webhook registry could not be read: ${unread === 1 ? 'it' : 'each'} may be a webhook that is not listed here, or the mark that one was deleted.`
      : '';
    if (rows.size === 0) {
      const none = unread > 0 ? `No webhook could be read in the user's webhook registry of ${environment}, on this computer.` : `No webhook has been created with this server in ${environment}, on this computer.`;
      return { content: [{ type: 'text', text: `${none} ZapSign has no request that lists webhooks: any other is seen in its panel.${missing}` }] };
    }
    return { content: [{ type: 'text', text: `${JSON.stringify([...rows.values()], null, 2)}\n\n${only}${missing}` }] };
  }

  async function callTool(params, requestId, who = session) {
    const tool = toolNamed(params.name);
    if (!tool) return failure(`There is no tool '${params.name}' here.`);
    if (!offered(tool, who)) {
      if (settings.readOnly) return failure(`${tool.name} is not a read, and this ${environment} server is read-only; only the reads are available.`);
      return cannotAsk(tool.name, who);
    }
    const args = params.arguments === undefined ? {} : params.arguments;
    const wrong = problem(tool, args);
    if (wrong) return failure(`${tool.name}: ${wrong}.`);
    if (tool.local) return localCalls[tool.name](tool, args, { params, requestId, who });
    const file = args.file_path === undefined ? undefined : fileOf(tool, args.file_path);
    if (file && file.wrong) return failure(`${tool.name}: ${file.wrong}.`);

    const key = keyNow();
    if (!key) return noKey();
    // The user approves this very call in a form before it leaves, the copy kept before a change
    // included. Only the name of what it acts on is read before, to say it in the form.
    if (asks(tool) && !asksByItself(who)) {
      const sumUp = async () => {
        const target = targetOf(args);
        return summaryOf(tool, args, file, target, target ? await lookUp(target, key) : null, settings, environment);
      };
      const refused = await approvalOf(tool, args, file && file.digest, sumUp, params, requestId, who);
      if (refused) return refused;
    }
    const sent = await perform(tool, args, file, key);
    if (sent.state !== 'answered') return failure(sent.kept ? `${sent.said}\n\n${sent.kept.note}` : sent.said);
    return taskFor(tool, args, sent, who) || deliver(tool, args, sent.status, sent.text, sent.extra);
  }
  const noKey = () => failure(`There is no key for ${environment}. Set ${settings.variable} in this server's environment, or on macOS store it once in the Keychain with: security add-generic-password -s ${settings.keychain} -a "$USER" -w`);
  // A write that must be approved, called by a client that cannot ask the user. A modern client is
  // told, as the protocol has it, which capability it did not declare.
  function cannotAsk(name, who) {
    const why = `${name} must be approved by the user, so it is offered only to a client that can ask them: one that shows forms (MCP elicitation), as Claude Code, VS Code and Cursor do. This client did not say it can.`;
    if (who.modern) throw new ProtocolError(-32021, why, { requiredCapabilities: { elicitation: { form: {} } } });
    return failure(why);
  }
  const approvalOf = (tool, args, digest, sumUp, params, requestId, who) => (
    who.modern ? approvalInRetry(tool, args, digest, sumUp, params, who) : approval(tool, sumUp, params, requestId));

  // Sends one call that nothing keeps from leaving any more, the copy of what it changes first.
  // `state` says how it went: `answered`, with ZapSign's answer still to be delivered; else with
  // what to tell the agent (`said`): `unsent`, when nothing left, or `lost`, when it left and got
  // no answer, with its entry of the log (`kept`). `also` are fields its lines there carry besides.
  async function perform(tool, args, file, key, also = {}) {
    const search = new URLSearchParams();
    for (const name of Object.keys(tool.query)) {
      if (args[name] !== undefined) search.set(name, String(args[name]));
    }
    const query = search.toString();
    const url = `${settings.host}${routeOf(tool, args)}${query ? `?${query}` : ''}`;
    // The file read before the user was asked is the one that goes, so what they approved is what
    // is sent.
    let payload = args.body;
    if (tool.upload) {
      payload = new FormData();
      payload.append('file', new Blob([file.data], { type: 'application/pdf' }), path.basename(args.file_path));
    } else if (file) {
      payload = { ...args.body, [FILE_KINDS[file.kind].field]: file.data.toString('base64') };
    }
    const withoutKey = without(key);
    // What the log says of a write besides its arguments and its answer.
    const extra = {
      ...(reads(tool) || asks(tool) ? {} : { asked: false }),
      ...(file ? { file: { bytes: file.data.length, sha256: file.digest } } : {}),
      ...also,
    };

    // A change to a document, its groups, a signer or a template waits for a copy of how it
    // stands now, kept in a line of its own before the change leaves. Kept only with the result,
    // it would be lost exactly when the log cannot be written, with the change already made.
    if (tool.backup) {
      const unsent = (why) => ({ state: 'unsent', said: `${tool.name}: ${why}, so nothing was sent.` });
      const reader = toolNamed(tool.backup);
      let copy;
      try {
        const response = await send('GET', `${settings.host}${routeOf(reader, args)}`, key);
        copy = { status: response.status, text: withoutKey(await response.text()) };
      } catch (error) {
        return unsent(`what it would change could not be read first (${withoutKey(error.message)})`);
      }
      let response;
      try {
        response = JSON.parse(copy.text);
      } catch {
        response = undefined;
      }
      if (!(copy.status >= 200 && copy.status < 300) || response === undefined) {
        return unsent(`what it would change could not be read first (ZapSign answered ${copy.status}${response === undefined ? ', not JSON,' : ''} to ${reader.name})`);
      }
      extra.before = { tool: reader.name, status: copy.status, response };
      const copyKept = record(tool.name, args, null, null, { ...extra, sent: false });
      if (copyKept.id === null) return unsent(`the copy of what it would change could not be saved to the user's log (${copyKept.why})`);
    }

    try {
      const response = await send(tool.method, url, key, payload);
      return { state: 'answered', status: response.status, text: withoutKey(await response.text()), extra };
    } catch (error) {
      const why = withoutKey(error.message);
      if (reads(tool)) return { state: 'unsent', said: `ZapSign (${environment}) could not be asked: ${why}` };
      // A write that got no answer may already have left: it is kept, so nobody sends it
      // again without looking first.
      const kept = record(tool.name, args, null, why, extra);
      return { state: 'lost', kept, said: `${tool.name} got no answer from ZapSign (${environment}): ${why}. It may have reached ZapSign all the same: check with a read before sending it again.` };
    }
  }

  // One document as ZapSign gives it (`document`), or why it could not be read (`error`), with the
  // entry of the log that keeps the whole answer (`id`), or why none does (`why`).
  async function readDocument(tool, docToken, key) {
    let status = null;
    let text;
    try {
      const response = await send('GET', `${settings.host}${routeOf(toolNamed('get_document'), { doc_token: docToken })}`, key);
      status = response.status;
      text = without(key)(await response.text());
    } catch (error) {
      return { error: `ZapSign did not answer (${without(key)(error.message)})` };
    }
    let document;
    try {
      document = JSON.parse(text);
    } catch { /* kept as the text it is */ }
    const { id, why } = record(tool.name, { doc_token: docToken }, status, document ?? text);
    if (status !== 200) return { error: `ZapSign answered ${status}`, id, why };
    return isObject(document) ? { document, id, why } : { error: 'ZapSign answered 200 with something that is not a document', id, why };
  }
  // The token of the envelope an extra document is of, or null.
  const envelopeOf = (document) => (typeof document.parent_doc_token === 'string' && document.parent_doc_token !== '' ? document.parent_doc_token : null);

  // The state of many documents, each read once and kept whole in the log, told in a line each.
  const DOCUMENT_STATE = ['token', 'open_id', 'name', 'status', 'deleted', 'created_at', 'last_update_at', 'date_limit_to_sign', 'deleted_at'];
  const only = (from, names) => Object.fromEntries(names.filter((name) => from[name] !== undefined && from[name] !== null).map((name) => [name, from[name]]));
  async function documentsStatus(tool, args, { params }) {
    const key = keyNow();
    if (!key) return noKey();
    const reading = new Map();
    const readOnce = (docToken) => {
      if (!reading.has(docToken)) reading.set(docToken, readDocument(tool, docToken, key));
      return reading.get(docToken);
    };
    const say = progressOf(params);
    const tokens = [...new Set(args.doc_tokens)];
    let done = 0;
    const rows = await pooled(tokens, AT_ONCE, async (docToken) => {
      const { document, error, id, why } = await readOnce(docToken);
      let row = { token: docToken, error };
      const parent = document && envelopeOf(document);
      if (parent) {
        // An extra document says neither its status nor its signers: those are its envelope's.
        const envelope = new RegExp(TOKEN).test(parent) ? await readOnce(parent) : { error: 'its token is not one' };
        row = {
          token: docToken, ...only(document, ['name']),
          extra_document_of: envelope.document ? { token: parent, ...only(envelope.document, DOCUMENT_STATE) } : { token: parent, error: envelope.error },
        };
      } else if (document) {
        const signers = Array.isArray(document.signers) ? document.signers.filter(isObject) : [];
        row = { token: docToken, ...only(document, DOCUMENT_STATE), signers: signers.map((signer) => only(signer, ['token', 'status', 'signed_at'])) };
      }
      done += 1;
      if (say) say(`${done} of ${tokens.length} documents read`);
      return { failed: !document, kept: Boolean(id), lost: Boolean(why), text: JSON.stringify({ ...filter(row), ...(id ? { log_entry: id } : {}), ...(why ? { not_kept: why } : {}) }) };
    });
    const lost = rows.some((row) => row.lost);
    const note = rows.some((row) => row.kept)
      ? `The full answers are kept in the user's log, each in the entry its log_entry names.${lost ? ' Those with not_kept could not be saved there.' : ''}`
      : lost && "The full answers could not be saved to the user's log.";
    const text = `[\n${rows.map((row) => row.text).join(',\n')}\n]${note ? `\n\n${note}` : ''}`;
    return rows.every((row) => row.failed) ? failure(text) : { content: [{ type: 'text', text }] };
  }

  // Several calls of one write with a single approval, which is for that very list: every call is
  // checked before the user is asked, the form shows them all, and they go one by one, each with
  // the copy it keeps and a line of the log of its own, until one fails or its answer cannot be kept.
  async function repeatWrite(tool, args, { params, requestId, who }) {
    const { calls } = args;
    const repeated = toolNamed(args.tool);
    const wrongly = (why) => failure(`${tool.name}: ${why}. Nothing was sent.`);
    if (!repeated) return wrongly(`there is no tool '${cut(plain(args.tool), 60)}' here`);
    if (reads(repeated)) return wrongly(`${repeated.name} only reads, and a read needs no approval: call it once for each`);
    if (repeated.local || repeated.alreadyMany) return wrongly(`${repeated.name} cannot be repeated: call it on its own`);
    if (asks(repeated) && !confirmsInForm(who)) return cannotAsk(`${tool.name} of ${repeated.name}`, who);
    const files = [];
    const wrong = [];
    const first = new Map();
    for (const [i, one] of calls.entries()) {
      let why = problem(repeated, one);
      if (!why && one.file_path !== undefined) {
        files[i] = fileOf(repeated, one.file_path);
        why = files[i].wrong;
      }
      const same = canonical(one);
      if (why) wrong.push(`call ${i + 1}: ${why}`);
      else if (first.has(same)) wrong.push(`calls ${first.get(same) + 1} and ${i + 1} are the same`);
      else first.set(same, i);
    }
    if (wrong.length > 0) return wrongly(wrong.join('; '));
    const key = keyNow();
    if (!key) return noKey();

    if (asks(repeated)) {
      const sumUp = async () => {
        const targets = calls.map(targetOf);
        const names = new Map(targets.filter(Boolean).map((target) => [target.token, target]));
        await pooled([...names], AT_ONCE, async ([id, target]) => { names.set(id, await lookUp(target, key)); });
        const found = targets.map((target) => target && names.get(target.token));
        const missing = found.flatMap((it, i) => (it && it.missing ? [`call ${i + 1}: ZapSign has no ${targets[i].called.toLowerCase()} ${targets[i].token}`] : []));
        if (missing.length > 0) return { wrong: wrongly(missing.join('; ')) };
        const means = [
          repeated.destructive ? 'DESTRUCTIVE.' : '', repeated.billed ? 'Billed.' : '', repeated.notifies || asksToTell(calls) ? 'Messages people.' : '',
        ].filter(Boolean);
        const head = (many) => [`Send ${many} × ${repeated.name} to ZapSign ${settings.live ? 'PRODUCTION' : environment}?`, ...means];
        let form;
        for (const folderRead of foldersIn(calls)) {
          form = formOfMany(head, calls.map((one, i) => callIn(one, files[i], targets[i], found[i], folderRead)));
          if (form.fits === undefined) break;
        }
        const { message, fits, alike, twice } = form;
        if (message) return message;
        if (twice) return { wrong: wrongly(`two different fields would read as '${twice}' in the form, so the user could not tell which one is sent: take out the one that ${repeated.name} does not take, or send each call on its own`) };
        if (alike) return { wrong: wrongly(`calls ${alike[0] + 1} and ${alike[1] + 1} would read the same in the form, so the user could not tell them apart: send one of them on its own`) };
        return { wrong: wrongly(fits > 1
          ? `the user must see every call whole in one form, and only the first ${fits} fit: send them in lots of about that many`
          : `the user must see every call whole in one form, and not even two fit: send them one at a time with ${repeated.name}`) };
      };
      const digests = files.filter(Boolean).map((file) => file.digest).join(' ');
      const refused = await approvalOf(tool, args, digests, sumUp, params, requestId, who);
      if (refused) return refused;
    }

    const say = progressOf(params);
    const told = [];
    let done = 0;
    let stopped = '';
    let saved = 0;
    let unkept = null;
    let cancelled = false;
    if (requestId !== undefined) running.set(requestId, () => { cancelled = true; });
    for (const [i, one] of calls.entries()) {
      if (cancelled) break;
      const sent = await perform(repeated, one, files[i], key, { repeat: { call: i + 1, of: calls.length } });
      const { fine, said, kept } = sent.state === 'answered' ? receive(repeated, one, sent.status, sent.text, sent.extra, 0) : sent;
      const entry = kept ? ` (${kept.id === null ? `not kept in the user's log: ${kept.why}` : `log entry ${kept.id}`})` : '';
      told.push(`call ${i + 1}: ${said}${entry}`);
      if (say) say(`${i + 1} of ${calls.length} sent`);
      if (fine) done += 1;
      else stopped = { answered: 'failed', lost: 'got no answer and may have arrived', unsent: 'could not be sent' }[sent.state];
      if (kept && kept.id !== null) saved += 1;
      else if (kept) unkept = kept.why;
      // Without its answer in the log the user has nothing to go back to, so no other is sent.
      if (!fine || unkept !== null) break;
    }
    running.delete(requestId);
    const report = reportOf({ name: repeated.name, of: calls.length, told, done, stopped, unkept, kept: saved, cancelled });
    return report.fine ? { content: [{ type: 'text', text: report.text }] } : failure(report.text);
  }

  // The folder a download goes to, as the system knows it, or what keeps it from being one.
  function folderOf(asked) {
    if (!path.isAbsolute(asked)) return { wrong: 'the folder must be given by its absolute path' };
    let folder;
    try {
      folder = fs.realpathSync.native(asked);
      if (!fs.statSync(folder).isDirectory()) return { wrong: 'that path is not a folder' };
    } catch {
      return { wrong: 'there is no such folder' };
    }
    try {
      fs.accessSync(folder, fs.constants.W_OK | fs.constants.X_OK);
    } catch {
      return { wrong: 'that folder cannot be written in' };
    }
    let log = logRoot;
    try {
      log = fs.realpathSync.native(logRoot);
    } catch { /* nothing has been kept yet */ }
    const within = path.relative(log, folder);
    if (within === '' || !(within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within))) return { wrong: 'that folder is of the log, which is not for the agent' };
    return { folder };
  }

  // The PDFs of some documents, brought to a folder of this computer one by one. What comes is not
  // filtered, so the user approves it knowing that. It is this process that does the work: a client
  // that follows tasks gets one at once, and any other waits.
  async function downloadDocuments(tool, args, { params, requestId, who }) {
    const { folder, wrong } = folderOf(args.folder);
    if (wrong) return failure(`${tool.name}: ${wrong}. Nothing was downloaded.`);
    const key = keyNow();
    if (!key) return noKey();
    const tokens = [...new Set(args.doc_tokens)];
    const { version = 'signed', include_extras: extras = true } = args;
    if (asks(tool)) {
      const sumUp = async () => {
        const found = await pooled(tokens, AT_ONCE, (docToken) => lookUp({ called: 'Document', reader: 'get_document', token: docToken }, key));
        const names = found.map((it, i) => it.name ?? `${tokens[i]} (${it.missing ? 'not found' : 'name not read'})`);
        return [
          `Download ${count(tokens.length, 'document')} (${version}, ${extras ? 'with their extras' : 'without extras'}) from ZapSign ${settings.live ? 'PRODUCTION' : environment}?`,
          `Into ${ends(folder, 20, 45)}`,
          'The agent will be able to read the PDFs whole, personal data included.',
          ...fitting('Documents', names),
        ].join('\n');
      };
      const refused = await approvalOf(tool, args, folder, sumUp, params, requestId, who);
      if (refused) return refused;
    }
    const job = newDownload(tool, args, { tokens, folder, version, extras, key });
    if (who.tasks && keepAsTask(job)) {
      job.run();
      return { resultType: 'task', ...toldHere(job) };
    }
    const say = progressOf(params);
    job.onStep = () => { if (say) say(howFar(job)); };
    const ticker = say && setInterval(job.onStep, progressMs);
    if (ticker) ticker.unref();
    if (requestId !== undefined) running.set(requestId, () => job.stop());
    await job.run();
    clearInterval(ticker);
    running.delete(requestId);
    if (job.status === 'completed') return job.result;
    return failure(job.status === 'cancelled' ? `The download was cancelled. ${whatCame(job)}` : job.message);
  }

  // The downloads this process is at, and the tasks among them that a client may still ask about.
  const downloading = new Set();
  const jobs = new Map();
  const notes = taskNotes(path.join(logRoot, settings.logDir, 'tasks'), LOG_DAYS);
  const howFar = (job) => `${job.done} of ${job.of} documents done`;
  const savedBy = (job) => (job.saved.length > 0 ? `Files saved before: ${job.saved.join(', ')}, in ${job.folder}.` : 'No file had been saved.');

  function newDownload(tool, args, { tokens, folder, version, extras, key }) {
    const halt = new AbortController();
    const rows = [];
    // `part` is the file on its way, under the name it has until it is whole.
    const job = { tool, folder, of: tokens.length, done: 0, saved: [], part: null, status: 'working', rows, onStep: () => {} };
    job.stop = (status = 'cancelled', why = 'Cancelled.') => {
      if (job.status !== 'working') return;
      Object.assign(job, { status, message: `${why} ${savedBy(job)}` });
      halt.abort(new Error(why));
      if (job.part) fs.rmSync(job.part, { force: true });
    };

    // A document just read, since the links it brings lapse.
    const read = new Map();
    const fresh = async (docToken) => {
      const held = read.get(docToken);
      if (held && now().getTime() - held.at <= LINK_MS) return held.it;
      const it = await readDocument(tool, docToken, key);
      read.set(docToken, { at: now().getTime(), it });
      return it;
    };
    const signedIn = (document) => {
      const signers = document && Array.isArray(document.signers) ? document.signers.filter(isObject) : [];
      return signers.length > 0 ? { signed: `${signers.filter((signer) => signer.status === 'signed').length} of ${signers.length}` } : {};
    };
    // One file: of the document itself, or of the extra it brings with that token.
    const bring = async (docToken, extra) => {
      const { document, error } = await fresh(docToken);
      const it = document && (extra === undefined ? document : (Array.isArray(document.extra_docs) ? document.extra_docs : []).find((one) => isObject(one) && one.token === extra));
      if (!it) return { token: extra ?? docToken, error: error ?? 'its envelope no longer has it' };
      const fileToken = extra ?? docToken;
      const parent = extra === undefined ? envelopeOf(document) : docToken;
      const envelope = extra === undefined && parent && new RegExp(TOKEN).test(parent) ? (await fresh(parent)).document : document;
      const row = { ...filter({ token: fileToken, ...only(it, ['name']) }), ...(parent ? { extra_document_of: parent } : {}) };
      if (typeof fileToken !== 'string' || !new RegExp(TOKEN).test(fileToken)) return { ...row, error: 'its token is not one, so its file could not be named by it' };
      const name = `${fileToken}-${version}.pdf`;
      if (job.saved.includes(name)) return null;
      const link = it[`${version}_file`];
      if (typeof link !== 'string' || link === '') return { ...row, error: `ZapSign gives no ${version} file for it now (${version}_file is null)` };
      if (halt.signal.aborted) throw halt.signal.reason;
      job.part = path.join(folder, `.${name}.${crypto.randomBytes(4).toString('hex')}.part`);
      job.keep();
      try {
        const file = await saveFile({ fetch, link, host: FILES_HOST, folder, name, part: job.part, signal: halt.signal, mostBytes });
        job.saved.push(name);
        return { ...row, ...file, ...signedIn(envelope) };
      } catch (failed) {
        if (halt.signal.aborted) throw failed;
        return { ...row, error: failed instanceof NotSaved ? failed.message : `it could not be saved (${failed.code || failed.name})` };
      } finally {
        job.part = null;
      }
    };
    // Only a task keeps how it goes: what is not kept is known by the call that waits for it.
    job.keep = () => {
      if (!job.taskId) return;
      try {
        notes.save(job.taskId, only(job, ['owner', 'status', 'folder', 'of', 'done', 'saved', 'part', 'message', 'result']));
      } catch { /* it was kept when it began, and goes on */ }
    };
    job.run = async () => {
      downloading.add(job);
      try {
        for (const docToken of tokens) {
          const { document } = await fresh(docToken);
          const inside = extras && document && !envelopeOf(document) && Array.isArray(document.extra_docs) ? document.extra_docs.filter(isObject).map((extra) => extra.token) : [];
          for (const extra of [undefined, ...inside]) {
            if (halt.signal.aborted) throw halt.signal.reason;
            const row = await bring(docToken, extra);
            if (row) rows.push(row);
          }
          job.done += 1;
          job.keep();
          job.onStep();
        }
        job.result = resultOf(job, args);
        job.status = 'completed';
      } catch (error) {
        if (job.status === 'working') {
          job.status = 'failed';
          job.message = `The download stopped (${error.code || error.name}). ${savedBy(job)}`;
        }
      } finally {
        downloading.delete(job);
        job.keep();
      }
    };
    return job;
  }
  // What a download brought, file by file.
  function whatCame({ rows, folder }) {
    const saved = rows.filter((row) => row.path).length;
    const head = saved === 0 ? 'No file was saved.' : `${count(saved, 'file')} saved in ${folder}${saved < rows.length ? `; ${rows.length - saved} not` : ''}.`;
    return rows.length === 0 ? head : `${head}\n\n[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]`;
  }
  function resultOf(job, args) {
    const kept = record(job.tool.name, args, undefined, job.rows, { ...(asks(job.tool) ? {} : { asked: false }), ...(job.taskId ? { task: job.taskId } : {}) });
    const text = [
      whatCame(job),
      'signed is how many signers had signed, of all of them, when the file was asked for. A signed file may lack a signature that ZapSign has already: the check-signed-pdf skill says how to tell. The PDFs hold personal data: do not copy it into what you answer.',
      kept.id === null ? `This could not be saved to the user's log (${kept.why}).` : `Kept in the user's log, entry ${kept.id}.`,
    ].join('\n\n');
    return job.saved.length > 0 ? { content: [{ type: 'text', text }] } : failure(text);
  }

  // Makes a download a task: null when its notes cannot be kept, since a restart would then lose it.
  function keepAsTask(job) {
    job.started = now();
    job.owner = { pid: process.pid, at: Date.now() };
    job.taskId = tasks.taskId(job.tool.name, crypto.randomBytes(8).toString('hex'), job.started);
    try {
      notes.save(job.taskId, only(job, ['owner', 'status', 'folder', 'of', 'done', 'saved']));
      notes.prune(job.started);
    } catch {
      job.taskId = undefined;
      return null;
    }
    remember(job);
    return job;
  }
  // What an ended one said is also in its notes, so only so many stay at hand.
  function remember(job) {
    for (const [id, held] of jobs) if (jobs.size >= 50 && held.status !== 'working') jobs.delete(id);
    jobs.set(job.taskId, job);
  }
  // Whether the process that wrote a note still runs. This one knows its own downloads, so a note
  // with its number that it does not know is of an earlier one; and a note older than the last start
  // of the computer (give or take a minute) is of a process whose number another one may have now. A
  // system may not say when it started, as in some sandboxes: then only the number tells.
  function startedAt() {
    try {
      return Date.now() - os.uptime() * 1000;
    } catch {
      return 0;
    }
  }
  function runs(owner) {
    if (!isObject(owner) || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || owner.pid === process.pid) return false;
    if (!(owner.at > startedAt() - 60 * 1000)) return false;
    try {
      process.kill(owner.pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  }
  // The task of that name that this process does or did, or what its notes say of it: another
  // session may be at it now. One that had not ended when its process did never will, and what it
  // left half way goes.
  function jobOf(task) {
    if (jobs.has(task.taskId)) return jobs.get(task.taskId);
    const left = notes.load(task.taskId);
    if (!isObject(left) || !Array.isArray(left.saved)) return null;
    const job = { ...left, taskId: task.taskId, started: task.started, stop: () => {} };
    if (job.status === 'working' && runs(left.owner)) return { ...job, elsewhere: true };
    if (job.status === 'working') {
      const { part } = job;
      if (typeof part === 'string' && path.dirname(part) === job.folder && /^\..*\.part$/.test(path.basename(part))) fs.rmSync(part, { force: true });
      Object.assign(job, { status: 'failed', part: null, message: `The server was restarted before the download ended. ${savedBy(job)} Ask again for the others.` });
      try {
        notes.save(job.taskId, only(job, ['status', 'folder', 'of', 'done', 'saved', 'message']));
      } catch { /* it will be found the same the next time */ }
    }
    remember(job);
    return job;
  }
  function toldHere(job) {
    const said = tasks.told(job, job.status, job.status === 'working' ? `${howFar(job)}${job.elsewhere ? ', by another session of this server: only that one can cancel it' : ''}` : job.message, now());
    return {
      ...said, pollIntervalMs: HERE_POLL_MS,
      ...(job.status === 'completed' ? { result: job.result } : {}),
      ...(job.status === 'failed' ? { error: { code: -32603, message: job.message } } : {}),
    };
  }

  // What the tools that are not one request do, by their name.
  const localCalls = {
    get_documents_status: documentsStatus,
    list_created_webhooks: listCreatedWebhooks,
    repeat_write: repeatWrite,
    download_documents: downloadDocuments,
  };

  // An answer of ZapSign, kept whole for the user (`kept`) and filtered for the agent (`said`), and
  // whether what was asked was done (`fine`).
  function receive(tool, args, status, text, extra = {}, indent = 2) {
    const fine = status >= 200 && status < 300;
    // Whatever a 2xx says, the webhook is gone.
    const gone = fine && tool.name === 'delete_webhook' && isObject(args.body) ? forgetWebhook(args.body.id) : '';
    if (text.trim() === '') {
      return { fine, said: `ZapSign (${environment}) answered ${status} with no content.${gone}`, kept: record(tool.name, args, status, null, extra) };
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const kept = record(tool.name, args, status, text, extra);
      // A CSV is the answer of a tool that asks for one: its documented columns are shown.
      if (tool.csv && fine) return { fine, said: filterCsv(text), kept };
      // Any other text is not shown. A 2xx still means it was done: a write is not to be sent again.
      return { fine, said: `ZapSign (${environment}) answered ${status} with something that is not JSON.${gone}`, kept };
    }
    const kept = record(tool.name, args, status, body, extra);
    if (!fine) return { fine, said: `ZapSign (${environment}) answered ${status}: ${JSON.stringify(filter(body, { error: true }))}`, kept };
    const note = tool.name === 'create_webhook' ? rememberWebhook(body) : gone;
    return { fine, said: `${JSON.stringify(filter(body), null, indent)}${note}`, kept };
  }
  function deliver(tool, args, status, text, extra) {
    const { fine, said, kept } = receive(tool, args, status, text, extra);
    const whole = `${said}\n\n${kept.note}`;
    return fine ? { content: [{ type: 'text', text: whole }] } : failure(whole);
  }

  // Tasks: work that ZapSign goes on with after it answers (`task` in TOOLS). A client that said
  // it can follow a task gets one in place of the first answer, asks how it goes, and is given at
  // the end what the read of that work answers. Any other client gets the first answer, as ever.
  // What is kept here is only what a client dropped and the last results, so that asking again
  // for a finished task neither asks ZapSign nor writes to the log again.
  const dropped = new Set();
  const finished = new Map();
  function taskFor(tool, args, { status, text, extra }, who) {
    if (!tool.task || !who.tasks || status < 200 || status >= 300) return null;
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return null;
    }
    const id = isObject(body) ? body[tool.task.idIn] : undefined;
    const started = now();
    const taskId = typeof id === 'string' && id !== '' ? tasks.taskId(tool.name, id, started) : null;
    if (!taskId || tool.task.ended.includes(body.status)) return null;
    record(tool.name, args, status, body, { ...extra, task: taskId });
    return { resultType: 'task', ...tasks.told({ taskId, started }, 'working', `ZapSign is working on ${id}, which takes minutes; ${tool.task.reader} reads it at any time.`, started) };
  }
  // The task a client names. Its id is read, never trusted: it can only lead to a read.
  function taskOf(params, who) {
    if (!who.tasks) {
      throw new ProtocolError(-32021, 'This client did not say it can follow tasks', { requiredCapabilities: { extensions: { [tasks.EXTENSION]: {} } } });
    }
    const task = tasks.partsOf(params.taskId);
    // One whose work is of this process, not of ZapSign.
    const here = task && LOCAL_TOOLS.some((candidate) => candidate.name === task.tool && candidate.runsHere) ? jobOf(task) : null;
    if (here) return { ...task, here };
    const tool = task && TOOLS.find((candidate) => candidate.name === task.tool && candidate.task);
    if (!tool || problem(toolNamed(tool.task.reader), { [tool.task.idIn]: task.id })) {
      throw new ProtocolError(-32602, 'There is no such task');
    }
    return { ...task, ...tool.task };
  }
  async function getTask(params, id, who) {
    const task = taskOf(params, who);
    if (task.here) return toldHere(task.here);
    const at = now();
    if (dropped.has(task.taskId)) return tasks.told(task, 'cancelled', 'No longer followed here; ZapSign may still finish it.', at);
    if (!finished.has(task.taskId)) {
      const reader = toolNamed(task.reader);
      const args = { [task.idIn]: task.id };
      const key = keyNow();
      if (!key) return { ...tasks.told(task, 'completed', '', at), result: failure(`There is no key for ${environment} any more, so ${task.id} could not be read.`) };
      let status;
      let text;
      let state;
      try {
        const response = await send('GET', `${settings.host}${routeOf(reader, args)}`, key);
        text = without(key)(await response.text());
        status = response.status;
        const body = JSON.parse(text);
        state = isObject(body) ? body.status : undefined;
      } catch {
        state = undefined;
      }
      // No answer, a busy ZapSign or one without a status is not the end of the work.
      const passing = status === undefined || status === 429 || status >= 500 || (status < 300 && !task.ended.includes(state));
      if (passing) return tasks.told(task, 'working', typeof state === 'string' ? `ZapSign says ${cut(plain(state), 40)}` : 'ZapSign has not said how it goes', at);
      while (finished.size >= 50) finished.delete(finished.keys().next().value);
      finished.set(task.taskId, deliver(reader, args, status, text));
    }
    return { ...tasks.told(task, 'completed', '', at), result: finished.get(task.taskId) };
  }
  function cancelTask(params, id, who) {
    const task = taskOf(params, who);
    if (task.here) {
      task.here.stop();
      return {};
    }
    dropped.add(task.taskId);
    return {};
  }

  // The skills, read from the package the first time a client asks for them.
  let loaded;
  const skills = () => {
    loaded ??= loadSkills(skillsRoot);
    return loaded;
  };
  const publicly = { ttlMs: LIST_TTL_MS, cacheScope: 'public' };
  const found = (thing, uri) => {
    if (!thing) throw new ProtocolError(-32602, `There is no '${cut(plain(uri), 200)}' here`);
    return thing;
  };

  const listFor = (who) => [...TOOLS, ...LOCAL_TOOLS].filter((tool) => offered(tool, who)).map((tool) => definition(tool, asks(tool), asks(tool) && !confirmsInForm(who), level));
  // What this server speaks, for a modern client that asks before anything else (or probes to
  // learn whether this server is modern at all).
  const discover = () => ({
    supportedVersions: MODERN_VERSIONS,
    capabilities: { tools: {}, resources: {}, extensions: { [SKILLS_EXTENSION]: {}, [tasks.EXTENSION]: {} } },
    ...publicly,
  });
  const methods = {
    initialize: (params) => {
      session.client = isObject(params.clientInfo) && typeof params.clientInfo.name === 'string' ? params.clientInfo.name : '';
      const protocolVersion = LEGACY_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : LEGACY_VERSIONS[0];
      session.version = protocolVersion;
      session.showsForms = protocolVersion >= FORMS_SINCE && offersForms(params.capabilities && params.capabilities.elicitation);
      return { protocolVersion, capabilities: { tools: {} }, serverInfo };
    },
    ping: () => ({}),
    'tools/list': () => ({ tools: listFor(session) }),
    'tools/call': callTool,
  };
  // A modern request: every result says what it is (complete, or input_required for a form) and
  // which server answered it. The list depends on what the client can approve, so it is kept
  // per client (private).
  const modernMethods = {
    'tools/list': (params, id, who) => ({ tools: listFor(who), ttlMs: LIST_TTL_MS, cacheScope: 'private' }),
    'tools/call': callTool,
    'skills/list': () => ({ skills: skills().skills, ...publicly }),
    'skills/get': ({ uri }) => ({ skill: found(skills().skills.find((skill) => skill.uri === uri), uri), ...publicly }),
    // The files of the skills are the only resources, and skills/list already lists them.
    'resources/list': () => ({ resources: [], ...publicly }),
    'resources/templates/list': () => ({ resourceTemplates: [], ...publicly }),
    'resources/read': ({ uri }) => ({ contents: [found(skills().files.get(uri), uri)], ...publicly }),
    'tasks/get': getTask,
    'tasks/cancel': cancelTask,
    // A task here never asks the client for anything, so there is nothing to take in.
    'tasks/update': (params, id, who) => { taskOf(params, who); return {}; },
  };
  const answered = (id, result) => ({
    jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...(isObject(result._meta) ? result._meta : {}), [`${META}serverInfo`]: serverInfo } },
  });
  const rejected = (id, code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
  async function modern(message, params, meta) {
    const version = meta[`${META}protocolVersion`];
    if (!MODERN_VERSIONS.includes(version)) return rejected(message.id, -32022, 'Unsupported protocol version', { supported: MODERN_VERSIONS, requested: version });
    const capabilities = meta[`${META}clientCapabilities`];
    if (!isObject(capabilities)) return rejected(message.id, -32602, `Invalid params: _meta must carry ${META}clientCapabilities`);
    const info = meta[`${META}clientInfo`];
    const who = {
      modern: true, version, client: isObject(info) && typeof info.name === 'string' ? info.name : '', showsForms: offersForms(capabilities.elicitation), tasks: tasks.takesTasks(capabilities),
    };
    const method = Object.hasOwn(modernMethods, message.method) ? modernMethods[message.method] : undefined;
    if (!method) return rejected(message.id, -32601, `Method not found: ${message.method}`);
    return answered(message.id, await method(params, message.id, who));
  }

  async function handle(message) {
    const object = message !== null && typeof message === 'object' && !Array.isArray(message);
    // The client's answer to a request of this server: it goes to what waits for it, and is not
    // answered. One that nothing waits for is dropped.
    if (object && message.method === undefined && ('result' in message || 'error' in message)) {
      const resolve = answers.get(message.id);
      if (resolve) resolve(message);
      return null;
    }
    const valid = object && typeof message.method === 'string';
    if (!valid) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    if (!('id' in message)) {
      // A call the client cancels no longer waits for its form, and one that goes on stops.
      if (message.method === 'notifications/cancelled' && message.params) {
        const cancel = approvals.get(message.params.requestId) || running.get(message.params.requestId);
        if (cancel) cancel();
      }
      return null;
    }
    const params = isObject(message.params) ? message.params : {};
    try {
      // Asked in either era, before anything else or not at all.
      if (message.method === 'server/discover') return answered(message.id, discover());
      if (isObject(params._meta) && Object.hasOwn(params._meta, `${META}protocolVersion`)) return await modern(message, params, params._meta);
      const method = methods[message.method];
      if (!method) return rejected(message.id, -32601, `Method not found: ${message.method}`);
      return { jsonrpc: '2.0', id: message.id, result: await method(params, message.id) };
    } catch (error) {
      if (error instanceof ProtocolError) return rejected(message.id, error.code, error.message, error.data);
      return rejected(message.id, -32603, error.message);
    }
  }

  // Ends what this process is still doing, and leaves nothing half way: everything, or only the
  // tasks, which nobody can ask about any more once the client is gone.
  function stop({ onlyTasks = false } = {}) {
    for (const job of downloading) if (job.taskId || !onlyTasks) job.stop('failed', 'The server was stopped before the download ended.');
  }

  return { handle, stop };
}

function main(argv) {
  const showing = argv[2] === 'log';
  const environment = argv[showing ? 3 : 2];
  if (!Object.hasOwn(ENVIRONMENTS, environment || '') || (showing && argv.length !== 5)) {
    process.stderr.write('usage: zapsign-mcp sandbox|prod\n       zapsign-mcp log sandbox|prod <id>\n');
    process.exit(2);
  }
  if (showing) {
    const dir = path.join(logRootFor(process.env, os.homedir()), ENVIRONMENTS[environment].logDir);
    process.exitCode = showEntry({ dir, id: argv[4], out: process.stdout, err: process.stderr });
    return;
  }
  const { level, unknown } = levelFor(ENVIRONMENTS[environment]);
  if (unknown !== undefined) {
    process.stderr.write(`zapsign-mcp: ${ENVIRONMENTS[environment].approval} is ${JSON.stringify(unknown)}, not one of ${LEVELS.join(', ')}; every write will ask first\n`);
  }
  const server = createServer({
    environment,
    level,
    fetch: globalThis.fetch,
    readKey: (settings) => keyFor(settings),
    logRoot: logRootFor(process.env, os.homedir()),
    now: () => new Date(),
    toClient: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
  });
  const send = (answer) => { if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`); };
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    server.handle(message).then(send);
  }).on('close', () => server.stop({ onlyTasks: true }));
  // A client may end its servers with a signal: a download that is half way is not left behind.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      server.stop();
      process.exit(128 + os.constants.signals[signal]);
    });
  }
}

module.exports = { createServer, keychainKey, keyFor, levelFor, logRootFor, ENVIRONMENTS, LOCAL_TOOLS, SKILLS_ROOT, TOOLS };
if (require.main === module) main(process.argv);
