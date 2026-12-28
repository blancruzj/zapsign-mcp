#!/usr/bin/env node
'use strict';
// zapsign-mcp sandbox|prod — an MCP server (stdio) through which an agent works with ZapSign.
//
// A GET is a read (the tools named get_… and list_…) and runs freely. Every other request
// changes something at ZapSign, or sends it a file, and runs only after the user approves that
// very call. In Claude Code it carries the mark that makes Claude Code ask each time, in any
// permission mode. A client that can show the user a form (MCP elicitation, as Cursor and VS
// Code do) is sent one for each such call, and only a form the user accepts with its box ticked
// lets the call go. No other client is offered a write. Such a tool is named for what it does,
// starting with a verb (create_, add_, update_, delete_…), so that a settings file can ask per
// verb too (examples/claude-settings.json).
//
// Before a tool changes or deletes a document, its signer groups, a signer or a template
// (`backup` in TOOLS), the server reads it as it stands, with the get_ tool of the same token,
// and writes that copy to the log before the change leaves, so the change can be undone. When
// that read fails, or the copy cannot be written, nothing is sent.
//
// Both environments take writes, each approved by the user as above; a write in prod acts on
// the real account, and its form says so. An environment given `readOnly: true` in ENVIRONMENTS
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
// that lists webhooks and the id is the only way to delete one later. No answer says where
// that folder is, and the agent's settings should deny reading it: the unfiltered answers are
// the user's to read. Starting the server sends nothing, reads no key and writes no file.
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
const PACKAGE_VERSION = require('../package.json').version;

const ENVIRONMENTS = {
  sandbox: {
    host: 'https://sandbox.api.zapsign.com.br', variable: 'ZAPSIGN_SANDBOX_TOKEN', keychain: 'zapsign-mcp-sandbox', logDir: 'sandbox',
  },
  prod: {
    host: 'https://api.zapsign.com.br', variable: 'ZAPSIGN_PROD_TOKEN', keychain: 'zapsign-mcp-prod', logDir: 'prod', live: true,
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
const LOG_DAYS = 30;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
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
    'One document by its token: status, dates, and each signer with their status and signed_at.'),
  read('list_documents', '/api/v1/docs/',
    'Documents of the account, one page at a time, newest first unless sort_order says otherwise.', {
      page: { type: 'integer', minimum: 1 },
      status: { type: 'string', enum: ['pending', 'signed', 'refused'] },
      external_id: { type: 'string' },
      created_by: { type: 'string' },
      folder_path: { type: 'string' },
      created_from: { type: 'string', description: 'YYYY-MM-DD' },
      created_to: { type: 'string', description: 'YYYY-MM-DD' },
      sort_order: { type: 'string', enum: ['asc', 'desc'] },
    }),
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
    'A background check by its id: who was checked, status (not_started, in_progress, delayed, error, completed), type, country, and whether its PDF report is ready. Ids, dates of birth and the report link stay in the log.'),
  read('get_background_check_details', '/api/v1/checks/{check_id}/details/',
    'What each database consulted by a background check returned: database, result, severity, the name found and the labels of what it found. The values found stay in the log.', {
      lang: { type: 'string', enum: ['es', 'en', 'pt-br'] },
      start_key: { type: 'string', description: 'The next page: the start_key in the `next` of the previous answer' },
    }),

  write('create_document', 'POST', '/api/v1/docs/',
    'Creates a document from a PDF, a DOCX or Markdown text, with its signers. Body: name, one of url_pdf, base64_pdf, url_docx, base64_docx or markdown_text (Markdown that ZapSign turns into the document), signers[], and the other options of the API (lang, external_id, folder_path, one-click fields). Signer groups: signature_groups[] of { order_group, title, minimum_signatures_required }, each signer\'s order_group naming its group, and signature_order_active so the groups sign one after another; every signer must be in a group, the group numbers must run without gaps, and delete_signer_groups undoes the groups. Anchors: a signer signs where the PDF carries an anchor text, written in white so it does not show, when the signer has signature_placement (the signature with its details) or rubrica_placement (the bare signature) set to that text. Each signer has their own anchor (<<signer1>>, <<signer2>>, <<signer3>>…), and a signer whose anchor appears several times signs in every place. Anchors work the same in create_document_from_template, add_signer and update_signer.'),
  write('create_document_async', 'POST', '/api/v1/docs/async/',
    'The same as create_document, processed in the background: for large files.'),
  write('create_document_from_template', 'POST', '/api/v1/models/create-doc/',
    'Creates a document from a template. Body: template_id, signer_name, data[] of { de, para }, and the other options of the API.'),
  write('create_document_from_template_async', 'POST', '/api/v1/models/create-doc/async/',
    'The same as create_document_from_template, processed in the background.'),
  write('add_extra_document', 'POST', '/api/v1/docs/{doc_token}/upload-extra-doc/',
    'Attaches another PDF to a document, signed by the same signers. Body: name, url_pdf or base64_pdf.'),
  write('add_extra_document_from_template', 'POST', '/api/v1/models/{doc_token}/upload-extra-doc/',
    'Attaches another document, made from a template, to a document. Body: template_id, data[] of { de, para }.'),
  write('place_signatures', 'POST', '/api/v1/docs/{doc_token}/place-signatures/',
    'Sets where each signer signs or initials on each page. Body: rubricas[].'),
  write('reorder_envelope_documents', 'PUT', '/api/v1/docs/{doc_token}/document-display-order/',
    'Sets the order of a document and its extra documents. Body: document_display_order[], the tokens in the order wanted.'),
  write('resend_notifications', 'POST', '/api/v1/docs/{doc_token}/resend-notifications-bulk/',
    'Sends the signing notification again to every signer of a document who has not signed.', NO_BODY),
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
    'Sends a signed PDF from this computer to ZapSign, which says whether its signature is valid and who made it.', { ...NO_BODY, upload: true }),
  write('sign_in_batch', 'POST', '/api/v1/sign/',
    'Signs pending documents in the name of a user. A signature made this way binds that person. Body: user_token, signer_tokens[].', { destructive: true }),
  write('add_timestamp', 'POST', '/api/v1/timestamp/',
    'Adds a legal timestamp to a PDF that is public on the web. Body: url.'),
  write('add_timestamp_keeping_signature', 'POST', '/api/v1/timestamp/no-signature',
    'Adds a legal timestamp to a PDF or DOCX already signed with an ICP-Brasil certificate, keeping that signature as the one validators show. Billed: ZapSign answers 402 without credit. Body: url, public, or the file in base64, up to 10 MB.'),
  write('add_signer', 'POST', '/api/v1/docs/{doc_token}/add-signer/',
    'Adds a signer to a document. Body: name and the signer options of the API (email, phone, auth_mode, order_group).'),
  write('update_signer', 'POST', '/api/v1/signers/{signer_token}/',
    'Changes a signer who has not signed yet. Body: the fields to change.', { backup: 'get_signer' }),
  write('delete_signer', 'DELETE', '/api/v1/signer/{signer_token}/remove/',
    'Removes a signer who has not signed yet. It cannot be undone.', { ...NO_BODY, destructive: true, backup: 'get_signer' }),
  write('reset_signer_validation_attempts', 'PUT', '/api/v1/reset-auth-attempts/{signer_token}/',
    'Lets a signer who failed their validations (selfie, document photo) try again.', NO_BODY),
  write('create_template', 'POST', '/api/v1/templates/create',
    'Creates a template from a DOCX. Body: name, docx_url or base64_docx, lang, observers, first_signer, folder_path, redirect_link.'),
  write('update_template', 'PUT', '/api/v1/templates/{template_token}/',
    'Changes a template. Body: name, lang, observers, first_signer, folder_path, redirect_link.', { backup: 'get_template' }),
  write('update_template_form', 'POST', '/api/v1/templates/update-form/',
    'Sets the form a template asks its signer to fill. Body: template_id, inputs[], custom_intro, youtube_video_code.'),
  write('delete_template', 'DELETE', '/api/v1/templates/{template_token}/',
    'Deletes a template. It cannot be undone.', { ...NO_BODY, destructive: true, backup: 'get_template' }),
  write('create_webhook', 'POST', '/api/v1/user/company/webhook/',
    'Registers a webhook and saves the id it returns to the webhook registry kept for the user, since ZapSign has no request that lists webhooks and the id is the only way to delete one later. Body: url, type, and optionally doc_token and headers[].'),
  write('delete_webhook', 'DELETE', '/api/v1/user/company/webhook/delete/',
    'Deletes a webhook. Body: id.', { destructive: true }),
  write('create_webhook_header', 'POST', '/api/v1/user/company/webhook/header/',
    'Adds headers to a webhook. Body: id of the webhook, headers[].'),
  write('delete_webhook_header', 'DELETE', '/api/v1/user/company/webhook/header/delete/',
    'Deletes a header of a webhook. Body: id of the header.', { destructive: true }),
  write('create_user', 'POST', '/api/v1/users/create-user',
    'Adds a user to the organization, if it has a seat left; never as owner. Body: email, role, first_name, last_name, phone_country, phone_number.'),
  write('delete_user', 'DELETE', '/api/v1/users/{user_email}/',
    'Removes a user from the organization; the documents they created stay. An owner cannot be removed.', { ...NO_BODY, destructive: true }),
  write('create_background_check', 'POST', '/api/v1/checks/',
    'Starts a background check of a person or a company (identity, criminal records, credit history) in BR, CO, CL, MX or PE. Each check is billed. Body: country, type (person, company, credit_person_br, credit_company_co, …), user_authorized, and the id that type needs (national_id, tax_id, …). The answer shows who was checked; the ids stay in the log.'),
  write('create_partner_account', 'POST', '/api/v1/partner/company/',
    'Partner API: creates a client account under a reseller. Body: email, country, lang, company_name, phone_country, phone_number.'),
  write('update_partner_payment_status', 'POST', '/api/v1/partner/update-payment-status/',
    'Partner API: blocks or unblocks a client account. Body: client_api_token, payment_status.', { destructive: true }),
];

const reads = (tool) => tool.method === 'GET';
const pathNames = (tool) => [...tool.template.matchAll(/\{(\w+)\}/g)].map((found) => found[1]);
function properties(tool) {
  const result = {};
  for (const name of pathNames(tool)) result[name] = IN_PATH[name];
  Object.assign(result, tool.query);
  if (tool.upload) result.file_path = { type: 'string', description: 'Absolute path of the PDF on this computer' };
  if (tool.body === 'required') result.body = { type: 'object', description: 'The JSON body of the request, sent to ZapSign as it is' };
  return result;
}
const required = (tool) => [...pathNames(tool), ...(tool.upload ? ['file_path'] : []), ...(tool.body === 'required' ? ['body'] : [])];

// A write's description ends saying that a copy is kept, when one is, and that it asks first.
const BACKUP_NOTE = "The version before the change is kept in the user's log.";
const describe = (tool) => {
  if (reads(tool)) return tool.description;
  return [tool.description, ...(tool.backup ? [BACKUP_NOTE] : []), 'Runs only after the user approves the call.'].join(' ');
};
// What a client is told about a tool. A tool that is not a read carries the mark that makes
// Claude Code ask on every call, whatever its permission mode.
const definition = (tool) => ({
  name: tool.name,
  description: describe(tool),
  inputSchema: { type: 'object', properties: properties(tool), required: required(tool), additionalProperties: false },
  annotations: reads(tool) ? { readOnlyHint: true } : { readOnlyHint: false, destructiveHint: Boolean(tool.destructive) },
  ...(reads(tool) ? {} : { _meta: { 'anthropic/requiresUserInteraction': true } }),
});

const failure = (text) => ({ content: [{ type: 'text', text }], isError: true });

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
    if (value === undefined) continue;
    const rule = rules[name];
    if (rule.type === 'integer' && !(Number.isInteger(value) && value >= (rule.minimum ?? value))) {
      return `'${name}' must be a whole number, ${rule.minimum} or more`;
    }
    if (rule.type === 'object' && (value === null || typeof value !== 'object' || Array.isArray(value))) {
      return `'${name}' must be an object`;
    }
    if (rule.type === 'string') {
      if (typeof value !== 'string') return `'${name}' must be text`;
      if (rule.pattern && !new RegExp(rule.pattern).test(value)) {
        return `'${name}' is not ${rule.pattern === EMAIL_ADDRESS ? 'an email address' : 'a token (letters, digits and hyphens)'}`;
      }
      if (rule.enum && !rule.enum.includes(value)) return `'${name}' must be one of: ${rule.enum.join(', ')}`;
    }
  }
  return null;
}

// What keeps a file from being sent, or null.
function unfitFile(file) {
  if (!path.isAbsolute(file)) return 'the file must be given by its absolute path';
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return 'there is no such file';
  }
  if (!stat.isFile()) return 'that path is not a file';
  if (path.extname(file).toLowerCase() !== '.pdf') return 'the file must be a PDF';
  if (stat.size > MAX_UPLOAD_BYTES) return `the file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`;
  return null;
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

// What the form of a write shows: the call's arguments, with each long text cut short (a PDF
// in base64 runs to megabytes) and the whole cut at a size a dialog can show.
const SHOWN_TEXT = 200;
const SHOWN_ALL = 3000;
function shownArguments(args) {
  const text = JSON.stringify(args, (name, value) => (typeof value === 'string' && value.length > SHOWN_TEXT
    ? `${value.slice(0, SHOWN_TEXT)}… [${value.length - SHOWN_TEXT} more characters]`
    : value), 2);
  return text.length > SHOWN_ALL ? `${text.slice(0, SHOWN_ALL)}\n… [${text.length - SHOWN_ALL} more characters]` : text;
}

function createServer({
  environment, fetch, readKey, logRoot, now, toClient, approvalMs = APPROVAL_MS, progressMs = PROGRESS_MS,
}) {
  if (!Object.hasOwn(ENVIRONMENTS, environment)) throw new Error(`unknown environment '${environment}'`);
  const settings = ENVIRONMENTS[environment];
  const serverName = `zapsign-${environment}`;

  const serverInfo = { name: serverName, version: PACKAGE_VERSION };

  // Who is on the other end: a modern client says it in each request, a legacy one said it once,
  // in initialize (`session`). Claude Code asks the user before a tool that carries the
  // asks-first mark or matches an ask rule. A client that declared form elicitation can show the
  // user a form, so this server asks there itself. Another client has neither, so it is offered
  // the reads only and a write it calls anyway is refused.
  const session = { modern: false, client: '', showsForms: false, version: '' };
  const asksFirst = (who) => who.client === 'claude-code';
  const confirmsInForm = (who) => !asksFirst(who) && who.showsForms && (who.modern || typeof toClient === 'function');
  // A write is offered only when this environment is not read-only and the user approves each
  // such call: in Claude Code's prompt, or in this server's form.
  const writesAllowed = (who) => !settings.readOnly && (asksFirst(who) || confirmsInForm(who));

  // The form that asks the user to approve one write, the same in both eras.
  function formFor(tool, args, version) {
    const summary = tool.description.split(/(?<=\.)\s/)[0];
    return {
      ...(version >= MODES_SINCE ? { mode: 'form' } : {}),
      message: `${serverName} wants to send ${tool.name} to ZapSign (${environment})${settings.live ? ', on your production account' : ''}. ${summary}\n\n${shownArguments(args)}\n\nAnswer Yes (or tick the box) and submit to send it. No, declining or closing this sends nothing.`,
      requestedSchema: {
        type: 'object',
        properties: { confirm: { type: 'boolean', title: `Send ${tool.name} to ZapSign (${environment})`, description: 'Yes sends this call. No, or no answer, sends nothing.', default: false } },
        required: ['confirm'],
      },
    };
  }
  const refusal = (tool) => (why) => failure(`${tool.name} was not approved: ${why}, so nothing was sent.`);
  // What the user answered, as the agent is told it. Null when the user said Yes.
  function verdict(tool, result) {
    const refused = refusal(tool);
    if (result.action === 'accept' && isObject(result.content) && result.content.confirm === true) return null;
    if (result.action === 'accept') return refused('the user accepted its form without ticking the box');
    if (result.action === 'decline') return refused('the user declined it');
    return refused('the user closed its form');
  }

  // Requests this server sends the client (elicitation/create), each waiting for its answer, and
  // the approval each tools/call is waiting for, so that a call the client cancels drops it.
  const answers = new Map();
  const approvals = new Map();
  let asked = 0;

  // Asks the user, in a form the client shows, to approve one write. Resolves to null when the
  // user accepted with the box ticked, else to the failure to answer: a decline, a dismissal, an
  // accept without the box, an error from the client, a cancelled call or no answer in time all
  // send nothing.
  async function approval(tool, args, params, requestId) {
    asked += 1;
    const id = `${serverName}-approval-${asked}`;
    const answered = new Promise((resolve) => answers.set(id, resolve));
    toClient({ jsonrpc: '2.0', id, method: 'elicitation/create', params: formFor(tool, args, session.version) });
    // While the user reads the form, the client hears every so often that the call is alive.
    const meta = params._meta;
    const progressToken = meta && (typeof meta.progressToken === 'string' || typeof meta.progressToken === 'number') ? meta.progressToken : undefined;
    let progress = 0;
    const ticker = progressToken === undefined ? null : setInterval(() => {
      progress += 1;
      toClient({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress, message: `Waiting for the user to approve ${tool.name}` } });
    }, progressMs);
    if (ticker) ticker.unref();
    let timer;
    const outcome = await Promise.race([
      answered,
      new Promise((resolve) => { timer = setTimeout(() => resolve({ expired: true }), approvalMs); }),
      new Promise((resolve) => { if (requestId !== undefined) approvals.set(requestId, () => resolve({ cancelled: true })); }),
    ]);
    clearInterval(ticker);
    clearTimeout(timer);
    answers.delete(id);
    approvals.delete(requestId);
    const refused = refusal(tool);
    if (outcome.expired) return refused(`the user did not answer its form within ${Math.round(approvalMs / 60000)} minutes`);
    if (outcome.cancelled) return refused('the call was cancelled');
    if (outcome.error) return refused(`the client could not show its form (${outcome.error.message || 'error'})`);
    return verdict(tool, isObject(outcome.result) ? outcome.result : {});
  }

  // The same approval for a modern client, which this server never sends a request: the call is
  // answered with the form (input_required) and a state that only this process can have signed,
  // naming this tool, a nonce and when it lapses; the arguments the form showed stay here, under
  // that nonce, and never travel in the state. The client calls again with the user's answer
  // and that state. An approval is good for one call, the one it names, for as long as a legacy
  // form waits; a state that is forged, for another call, lapsed or already used sends nothing.
  const stateKey = crypto.randomBytes(32);
  const asking = new Map();
  const spent = new Map();
  const sign = (payload) => crypto.createHmac('sha256', stateKey).update(payload).digest('base64url');
  const forget = (time) => {
    for (const [nonce, lapses] of spent) if (lapses < time) spent.delete(nonce);
    for (const [nonce, held] of asking) if (held.lapses < time) asking.delete(nonce);
  };
  function stateFor(tool, args) {
    const time = now().getTime();
    forget(time);
    const nonce = crypto.randomBytes(16).toString('base64url');
    const lapses = time + approvalMs;
    asking.set(nonce, { args: canonical(args), lapses });
    const payload = Buffer.from(JSON.stringify({ tool: tool.name, server: serverName, lapses, nonce })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }
  function readState(text) {
    if (typeof text !== 'string') return null;
    const [payload, mac, ...rest] = text.split('.');
    if (!payload || !mac || rest.length > 0) return null;
    const expected = Buffer.from(sign(payload));
    const given = Buffer.from(mac);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    try {
      const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return isObject(state) ? state : null;
    } catch {
      return null;
    }
  }
  function approvalInRetry(tool, args, params, who) {
    const ask = () => ({
      resultType: 'input_required',
      inputRequests: { confirm: { method: 'elicitation/create', params: formFor(tool, args, who.version) } },
      requestState: stateFor(tool, args),
    });
    if (params.requestState === undefined) return ask();
    const refused = refusal(tool);
    const state = readState(params.requestState);
    if (!state) return refused('its approval does not come from this server (call the tool again for a new form)');
    if (state.tool !== tool.name || state.server !== serverName) return refused('its approval was given for another call');
    const time = now().getTime();
    if (!(time <= state.lapses)) return refused(`its approval is older than ${Math.round(approvalMs / 60000)} minutes (call the tool again for a new form)`);
    if (spent.has(state.nonce)) return refused('its approval was already used once');
    const held = asking.get(state.nonce);
    if (!held || held.args !== canonical(args)) return refused('its approval was given for another call');
    const result = isObject(params.inputResponses) ? params.inputResponses.confirm : undefined;
    // An answer that is missing is asked for again, with a new form.
    if (!isObject(result)) return ask();
    forget(time);
    asking.delete(state.nonce);
    spent.set(state.nonce, state.lapses);
    return verdict(tool, result);
  }

  // One request. A GET that ZapSign redirects within its own host (a missing final slash) is
  // asked once more; a redirect to anywhere else is not followed, so the key stays with its
  // host. Anything that is not a GET is sent once and never again: its redirect is an error.
  async function send(method, url, key, payload) {
    const headers = { Authorization: `Bearer ${key}` };
    let body;
    if (payload instanceof FormData) {
      body = payload;
    } else if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(payload);
    }
    const init = { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) };
    const first = await fetch(url, init);
    if (first.status < 300 || first.status >= 400) return first;
    if (method !== 'GET') throw new Error(`ZapSign answered ${first.status}, a redirect; a request that changes something is never sent again`);
    const location = first.headers.get('location');
    if (!location) return first;
    const next = new URL(location, url);
    if (next.origin !== settings.host) throw new Error('ZapSign redirected to another host; not followed');
    return fetch(next.href, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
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
  // and so outlives the 30-day pruning: one line per webhook, the id always recoverable.
  function rememberWebhook(body) {
    const id = body !== null && typeof body === 'object' ? body.id : undefined;
    if (id === undefined || id === null) return '\n\nZapSign returned no id for this webhook; without one it cannot be deleted later.';
    const dir = path.join(logRoot, settings.logDir);
    const file = path.join(dir, 'webhooks.jsonl');
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
      fs.appendFileSync(file, `${JSON.stringify({ time: now().toISOString(), id, url: body.url, type: body.type })}\n`, { mode: 0o600 });
      return `\n\nWebhook id ${id} saved to the user's webhook registry — delete it later with delete_webhook { "id": ${id} }.`;
    } catch (error) {
      return `\n\nWebhook id ${id} could NOT be saved to the registry (${error.code || error.name}); write it down to be able to delete it later.`;
    }
  }

  async function callTool(params, requestId, who = session) {
    const tool = TOOLS.find((candidate) => candidate.name === params.name);
    if (!tool) return failure(`There is no tool '${params.name}' here.`);
    if (!reads(tool) && !writesAllowed(who)) {
      if (settings.readOnly) return failure(`${tool.name} changes something at ZapSign, and this ${environment} server is read-only; only the reads are available.`);
      const why = `${tool.name} is not a read, so it is offered only to a client that has the user approve each such call: Claude Code, or a client that can show the user a form (MCP elicitation). From this client only the reads are available.`;
      // A modern client is told, as the protocol has it, which capability it did not declare.
      if (who.modern) throw new ProtocolError(-32021, why, { requiredCapabilities: { elicitation: { form: {} } } });
      return failure(why);
    }
    const args = params.arguments === undefined ? {} : params.arguments;
    const wrong = problem(tool, args) || (tool.upload ? unfitFile(args.file_path) : null);
    if (wrong) return failure(`${tool.name}: ${wrong}.`);

    let key = '';
    try {
      key = String(readKey(settings)).trim();
    } catch {
      key = '';
    }
    if (!key) {
      return failure(`There is no key for ${environment}. Set ${settings.variable} in this server's environment, or on macOS store it once in the Keychain with: security add-generic-password -s ${settings.keychain} -a "$USER" -w`);
    }
    // Outside Claude Code, the user approves this very call in a form before anything leaves,
    // the copy below included.
    if (!reads(tool) && !asksFirst(who)) {
      const refused = who.modern ? approvalInRetry(tool, args, params, who) : await approval(tool, args, params, requestId);
      if (refused) return refused;
    }

    const route = tool.template.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(args[name]));
    const search = new URLSearchParams();
    for (const name of Object.keys(tool.query)) {
      if (args[name] !== undefined) search.set(name, String(args[name]));
    }
    const query = search.toString();
    const url = `${settings.host}${route}${query ? `?${query}` : ''}`;
    let payload = args.body;
    if (tool.upload) {
      payload = new FormData();
      payload.append('file', new Blob([fs.readFileSync(args.file_path)], { type: 'application/pdf' }), path.basename(args.file_path));
    }
    // Should ZapSign ever echo the key, it is taken out of what is answered and kept. A real
    // key is long; a short one would only chop ordinary words.
    const withoutKey = (text) => (key.length < 8 ? text : text.split(key).join('[key]'));

    // A change to a document, its groups, a signer or a template waits for a copy of how it
    // stands now, kept in a line of its own before the change leaves. Kept only with the result,
    // it would be lost exactly when the log cannot be written, with the change already made.
    let before;
    if (tool.backup) {
      const reader = TOOLS.find((candidate) => candidate.name === tool.backup);
      const readRoute = reader.template.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(args[name]));
      let copy;
      try {
        const response = await send('GET', `${settings.host}${readRoute}`, key);
        copy = { status: response.status, text: withoutKey(await response.text()) };
      } catch (error) {
        return failure(`${tool.name}: what it would change could not be read first (${withoutKey(error.message)}), so nothing was sent.`);
      }
      let response;
      try {
        response = JSON.parse(copy.text);
      } catch {
        response = undefined;
      }
      if (!(copy.status >= 200 && copy.status < 300) || response === undefined) {
        return failure(`${tool.name}: what it would change could not be read first (ZapSign answered ${copy.status}${response === undefined ? ', not JSON,' : ''} to ${reader.name}), so nothing was sent.`);
      }
      before = { tool: reader.name, status: copy.status, response };
      const copyKept = record(tool.name, args, null, null, { before, sent: false });
      if (copyKept.id === null) {
        return failure(`${tool.name}: the copy of what it would change could not be saved to the user's log (${copyKept.why}), so nothing was sent.`);
      }
    }
    const extra = before ? { before } : {};

    let status;
    let text;
    try {
      const response = await send(tool.method, url, key, payload);
      status = response.status;
      text = withoutKey(await response.text());
    } catch (error) {
      const why = withoutKey(error.message);
      if (reads(tool)) return failure(`ZapSign (${environment}) could not be asked: ${why}`);
      // A write that got no answer may already have left: it is kept, so nobody sends it
      // again without looking first.
      const kept = record(tool.name, args, null, why, extra);
      return failure(`${tool.name} got no answer from ZapSign (${environment}): ${why}. It may have reached ZapSign all the same: check with a read before sending it again.\n\n${kept.note}`);
    }
    const fine = status >= 200 && status < 300;
    if (text.trim() === '') {
      const kept = record(tool.name, args, status, null, extra);
      const said = `ZapSign (${environment}) answered ${status} with no content.\n\n${kept.note}`;
      return fine ? { content: [{ type: 'text', text: said }] } : failure(said);
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const kept = record(tool.name, args, status, text, extra);
      // A CSV is the answer of a tool that asks for one: its documented columns are shown.
      if (tool.csv && fine) return { content: [{ type: 'text', text: `${filterCsv(text)}\n\n${kept.note}` }] };
      // Any other text is not shown. A 2xx still means it was done: a write is not to be sent again.
      const said = `ZapSign (${environment}) answered ${status} with something that is not JSON.\n\n${kept.note}`;
      return fine ? { content: [{ type: 'text', text: said }] } : failure(said);
    }
    const kept = record(tool.name, args, status, body, extra);
    if (!fine) return failure(`ZapSign (${environment}) answered ${status}: ${JSON.stringify(filter(body, { error: true }))}\n\n${kept.note}`);
    const note = tool.name === 'create_webhook' ? rememberWebhook(body) : '';
    return { content: [{ type: 'text', text: `${JSON.stringify(filter(body), null, 2)}${note}\n\n${kept.note}` }] };
  }

  const listFor = (who) => TOOLS.filter((tool) => reads(tool) || writesAllowed(who)).map(definition);
  // What this server speaks, for a modern client that asks before anything else (or probes to
  // learn whether this server is modern at all).
  const discover = () => ({
    supportedVersions: MODERN_VERSIONS,
    capabilities: { tools: {} },
    ttlMs: LIST_TTL_MS,
    cacheScope: 'public',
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
      modern: true, version, client: isObject(info) && typeof info.name === 'string' ? info.name : '', showsForms: offersForms(capabilities.elicitation),
    };
    const method = modernMethods[message.method];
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
      // A call the client cancels no longer waits for its form.
      if (message.method === 'notifications/cancelled' && message.params) {
        const cancel = approvals.get(message.params.requestId);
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

  return { handle };
}

function main(argv) {
  const environment = argv[2];
  if (!Object.hasOwn(ENVIRONMENTS, environment || '')) {
    process.stderr.write('usage: zapsign-mcp sandbox|prod\n');
    process.exit(2);
  }
  const server = createServer({
    environment,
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
  });
}

module.exports = { createServer, keychainKey, keyFor, logRootFor, ENVIRONMENTS, TOOLS };
if (require.main === module) main(process.argv);
