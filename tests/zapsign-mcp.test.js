'use strict';
// Cases for bin/zapsign-mcp.js. Nothing here reaches ZapSign or the Keychain:
// the server is built with stand-ins for both, and its log goes to a temporary folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER = path.join(__dirname, '..', 'bin', 'zapsign-mcp.js');
const { createServer, ENVIRONMENTS } = require(SERVER);

const refuse = () => { throw new Error('must not be called'); };
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const quiet = (over = {}) => createServer({
  environment: 'sandbox', fetch: refuse, readKey: refuse, logRoot: temp('zs-'),
  now: () => new Date('2026-10-09T12:00:00Z'), ...over,
});
const call = (server, method, params, id = 1) => server.handle({ jsonrpc: '2.0', id, method, params });

test('initialize names the server after its environment and offers tools', async () => {
  const r = await call(quiet(), 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.equal(r.result.serverInfo.name, 'zapsign-sandbox');
  assert.deepEqual(r.result.capabilities, { tools: {} });
});

test('the server reports the version of its package', async () => {
  const r = await call(quiet(), 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.equal(r.result.serverInfo.version, require('../package.json').version);
});

// The README pins the version that npx runs, so a release bumps it there too.
test('every version the README pins is the package\'s', () => {
  const { version } = require('../package.json');
  const pinned = [...fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').matchAll(/zapsign-mcp@(\d+\.\d+\.\d+)/g)].map((found) => found[1]);
  assert.ok(pinned.length > 0);
  assert.deepEqual([...new Set(pinned)], [version]);
});

// The README's one-click buttons for Cursor and VS Code carry the npx command inside the link,
// base64 for Cursor and URL-encoded for VS Code, where the test above cannot read the version.
// They start this version for each environment and carry no token. On a release this fails and
// prints the links for the new version.
test('the install buttons start this version for each environment, with no token in the link', () => {
  const { name, version } = require('../package.json');
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  const expected = Object.keys(ENVIRONMENTS).flatMap((environment) => {
    const server = `zapsign-${environment}`;
    const config = { command: 'npx', args: ['-y', `${name}@${version}`, environment] };
    return [
      `https://cursor.com/install-mcp?name=${server}&config=${encodeURIComponent(Buffer.from(JSON.stringify(config)).toString('base64'))}`,
      `https://vscode.dev/redirect?url=vscode:mcp/install%3F${encodeURIComponent(JSON.stringify({ name: server, type: 'stdio', ...config }))}`,
    ];
  });
  // And one button installs the whole plugin in VS Code, from this repository's marketplace. The
  // vscode.dev redirect lost what came after a literal & (VS Code then said "The plugin link must
  // specify a plugin name"), so the link's query is encoded whole: VS Code decodes the query before
  // it reads the parameters, so the encoded & still separates source from plugin.
  const source = new URL(require('../package.json').repository.url.replace(/^git\+/, '')).pathname.replace(/^\/|\.git$/g, '');
  const pluginLink = `vscode://chat-plugin/install?${encodeURIComponent(`source=${source}&plugin=${name}`)}`;
  assert.doesNotMatch(pluginLink.split('?')[1], /[&=]/);
  const read = new URLSearchParams(decodeURIComponent(pluginLink.split('?')[1]));
  assert.deepEqual([read.getAll('source'), read.getAll('plugin')], [[source], [name]]);
  expected.push(`https://vscode.dev/redirect?url=${encodeURIComponent(pluginLink)}`);
  const found = [...readme.matchAll(/\((https:\/\/(?:cursor\.com\/install-mcp|vscode\.dev\/redirect)\?[^)\s]+)\)/g)].map((match) => match[1]);
  assert.deepEqual(found.sort(), expected.sort());
});

test('a protocol version it does not know is answered with the newest legacy one it knows', async () => {
  const r = await call(quiet(), 'initialize', { protocolVersion: '1999-01-01', capabilities: {} });
  assert.equal(r.result.protocolVersion, '2025-11-25');
  assert.equal((await call(quiet(), 'initialize', { protocolVersion: '2025-11-25', capabilities: {} })).result.protocolVersion, '2025-11-25');
});

test('listing tools reaches neither ZapSign nor the Keychain', async () => {
  const r = await call(quiet(), 'tools/list');
  assert.ok(r.result.tools.length >= 6);
});

test('a notification gets no answer, ping gets an empty one, an unknown method -32601', async () => {
  assert.equal(await quiet().handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await call(quiet(), 'ping')).result, {});
  assert.equal((await call(quiet(), 'nope')).error.code, -32601);
});

test('started in an empty folder it answers, survives a broken line and leaves the folder empty', () => {
  const cwd = temp('zs-cwd-');
  const input = `not json\n${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' })}\n`;
  const run = spawnSync(process.execPath, [SERVER, 'sandbox'], { cwd, input, encoding: 'utf8' });
  const lines = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines[0].error.code, -32700);
  assert.equal(lines[1].id, 7);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('an environment that is not sandbox or prod is refused with the usage', () => {
  const run = spawnSync(process.execPath, [SERVER, 'staging'], { input: '', encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /usage: zapsign-mcp sandbox\|prod/);
});

test('each environment has its own host, key variable, Keychain item and log folder', () => {
  assert.equal(ENVIRONMENTS.sandbox.host, 'https://sandbox.api.zapsign.com.br');
  assert.equal(ENVIRONMENTS.prod.host, 'https://api.zapsign.com.br');
  assert.equal(ENVIRONMENTS.sandbox.variable, 'ZAPSIGN_SANDBOX_TOKEN');
  assert.equal(ENVIRONMENTS.prod.variable, 'ZAPSIGN_PROD_TOKEN');
  assert.equal(ENVIRONMENTS.sandbox.keychain, 'zapsign-mcp-sandbox');
  assert.equal(ENVIRONMENTS.prod.keychain, 'zapsign-mcp-prod');
  assert.equal(ENVIRONMENTS.sandbox.logDir, 'sandbox');
  assert.equal(ENVIRONMENTS.prod.logDir, 'prod');
});

test('the log lives in the XDG state folder, or in ~/.local/state when none is set', () => {
  const { logRootFor } = require(SERVER);
  assert.equal(logRootFor({ XDG_STATE_HOME: '/x/state' }, '/h'), '/x/state/zapsign-mcp');
  assert.equal(logRootFor({}, '/h'), '/h/.local/state/zapsign-mcp');
  assert.equal(logRootFor({ XDG_STATE_HOME: 'not/absolute' }, '/h'), '/h/.local/state/zapsign-mcp');
});

const DOC_TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e';
const CHECK_ID = 'CHK41dd253a3e9c018f3d4ee062ac98b091';
const reply = (status, body, type = 'application/json') => async () => new Response(
  typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } },
);
const tool = (server, name, args) => call(server, 'tools/call', { name, arguments: args });
const asking = (environment = 'sandbox') => {
  const asked = [];
  const server = quiet({
    environment,
    readKey: () => 'k',
    fetch: async (url, init) => { asked.push(`${init.method} ${url}`); return reply(200, {})(); },
  });
  return { server, asked };
};

test('a read asks its own host once, with the key of its environment', async () => {
  const seen = [];
  const server = quiet({
    environment: 'prod',
    readKey: (settings) => { seen.push(settings.variable); return 'k-123\n'; },
    fetch: async (url, init) => { seen.push(url, init.method, init.headers.Authorization); return reply(200, { token: 'abc' })(); },
  });
  await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.deepEqual(seen, ['ZAPSIGN_PROD_TOKEN', `https://api.zapsign.com.br/api/v1/docs/${DOC_TOKEN}/`, 'GET', 'Bearer k-123']);
});

test('without a key nothing is sent and the answer says how to give one', async () => {
  const server = quiet({ readKey: () => { throw new Error('not found'); } });
  const r = await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /ZAPSIGN_SANDBOX_TOKEN/);
  assert.match(r.result.content[0].text, /security add-generic-password -s zapsign-mcp-sandbox/);
});

test('an answer that is not JSON comes back as an error with its status and no body', async () => {
  const server = quiet({ readKey: () => 'k', fetch: reply(404, '<html>ana@example.com</html>', 'text/html') });
  const r = await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /404/);
  assert.ok(!r.result.content[0].text.includes('ana@example.com'));
});

test('a write ZapSign answers 2xx with text that is not JSON is reported as done, without the text', async () => {
  const server = await claude({ readKey: () => 'k', fetch: reply(200, 'Documento reprocessado com sucesso 123.456.789-09', 'text/plain') });
  const r = await tool(server, 'reprocess_document', { doc_token: DOC_TOKEN, body: { send_webhook: true } });
  assert.equal(r.result.isError, undefined);
  assert.match(r.result.content[0].text, /200/);
  assert.ok(!r.result.content[0].text.includes('123.456.789-09'));
});

test('a request that cannot be made comes back as an error, not as a crash', async () => {
  const server = quiet({ readKey: () => 'k', fetch: async () => { throw new TypeError('fetch failed'); } });
  const r = await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /fetch failed/);
});

const READS = [
  ['get_document', { doc_token: DOC_TOKEN }, `/api/v1/docs/${DOC_TOKEN}/`],
  ['list_documents', { page: 2, status: 'signed', sort_order: 'desc' }, '/api/v1/docs/?page=2&status=signed&sort_order=desc'],
  ['get_document_audit_trail', { doc_token: DOC_TOKEN }, `/api/v1/docs/signer-log/${DOC_TOKEN}`],
  ['get_signer', { signer_token: DOC_TOKEN }, `/api/v1/signers/${DOC_TOKEN}/`],
  ['list_templates', { page: 3 }, '/api/v1/templates/?page=3'],
  ['get_template', { template_token: DOC_TOKEN }, `/api/v1/templates/${DOC_TOKEN}/`],
  ['get_signer_validations', { signer_token: DOC_TOKEN }, `/api/v1/signer-verification-details/${DOC_TOKEN}/`],
  ['get_plan', {}, '/api/v1/info-plan/'],
  ['list_users', { page: 2 }, '/api/v1/users/?page=2'],
  ['get_partner_plans_csv', { start_date: '2026-10-01', end_date: '2026-10-09' }, '/api/v1/info-plan/partners-csv/?start_date=2026-10-01&end_date=2026-10-09'],
  ['get_background_check', { check_id: CHECK_ID }, `/api/v1/checks/${CHECK_ID}/`],
  ['get_background_check_details', { check_id: CHECK_ID, lang: 'pt-br', start_key: 'DTL2' }, `/api/v1/checks/${CHECK_ID}/details/?lang=pt-br&start_key=DTL2`],
];
for (const [name, args, expected] of READS) {
  test(`${name} is one GET to ${expected.split('?')[0].replace(DOC_TOKEN, '{token}')}`, async () => {
    const { server, asked } = asking();
    const r = await tool(server, name, args);
    assert.equal(r.result.isError, undefined);
    assert.deepEqual(asked, [`GET https://sandbox.api.zapsign.com.br${expected}`]);
  });
}

// The tools that are not one request of ZapSign's API, listed here by hand: any tool that is not in
// this list must be one, and runs freely only if it is a GET. `reads` marks those that change
// nothing and run without asking.
const LOCAL = {
  get_documents_status: { reads: true },
  list_created_webhooks: { reads: true },
  repeat_write: { reads: false },
  download_documents: { reads: false },
};
const LOCAL_READS = Object.keys(LOCAL).filter((name) => LOCAL[name].reads);
const LOCAL_WRITES = Object.keys(LOCAL).filter((name) => !LOCAL[name].reads);
const FREE = [...READS.map(([name]) => name), ...LOCAL_READS].sort();
// How many tools a client that can approve every call is offered.
const EVERY = require(SERVER).TOOLS.length + Object.keys(LOCAL).length;

test('the tools that are not one request of the API are the ones listed above', () => {
  const { LOCAL_TOOLS } = require(SERVER);
  assert.deepEqual(Object.fromEntries(LOCAL_TOOLS.map((row) => [row.name, { reads: Boolean(row.reads) }])), LOCAL);
});

test('a client that has not said it is Claude Code is offered the reads and nothing else', async () => {
  const { tools } = (await call(quiet(), 'tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name).sort(), FREE);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint === true));
});

for (const bad of ['../../user/company/webhook', 'a/b', 'abcdefgh?x=1', 'abcdefgh#x', '', 42, undefined]) {
  test(`a token such as ${JSON.stringify(bad)} is refused before any request`, async () => {
    const r = await tool(quiet(), 'get_document', { doc_token: bad });
    assert.equal(r.result.isError, true);
  });
}

test('an argument the tool does not document is refused, not passed on', async () => {
  const r = await tool(quiet(), 'list_documents', { page: 2, download_pdf: true });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /download_pdf/);
});

// ZapSign ignores one date without the other, and answers with every document of the account.
test('list_documents takes both dates or none: one alone is refused before any request', async () => {
  for (const args of [{ created_from: '2026-10-01' }, { created_to: '2026-10-09' }, { created_from: '2026-10-01', status: 'pending' }]) {
    const r = await tool(quiet(), 'list_documents', args);
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /'created_from' and 'created_to' go together.*every document/);
  }
  const { server, asked } = asking();
  assert.equal((await tool(server, 'list_documents', { created_from: '2026-10-01', created_to: '2026-10-09' })).result.isError, undefined);
  assert.deepEqual(asked, ['GET https://sandbox.api.zapsign.com.br/api/v1/docs/?created_from=2026-10-01&created_to=2026-10-09']);
});

test('list_documents says what its answer holds: the oldest first, deleted ones, extras on their own and refused as recusado', async () => {
  const { description } = (await call(quiet(), 'tools/list')).result.tools.find((listed) => listed.name === 'list_documents');
  for (const said of ['oldest first', 'sort_order', 'deleted: true', 'parent_doc_token', 'recusado']) assert.ok(description.includes(said), said);
  assert.doesNotMatch(description, /newest first/);
});

test('an argument of the wrong kind is refused before any request', async () => {
  assert.equal((await tool(quiet(), 'list_documents', { page: 'two' })).result.isError, true);
  assert.equal((await tool(quiet(), 'list_documents', { status: 'deleted' })).result.isError, true);
});

test('an unknown tool is an error, not a request', async () => {
  assert.equal((await tool(quiet(), 'no_such_tool', { doc_token: DOC_TOKEN })).result.isError, true);
});

test('the Keychain is asked for the item, for this user, and only its output is the key', () => {
  const bin = temp('zs-bin-');
  fs.writeFileSync(path.join(bin, 'security'), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  const { keychainKey } = require(SERVER);
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    assert.equal(keychainKey('zapsign-mcp-sandbox').trim(),
      `find-generic-password -s zapsign-mcp-sandbox -a ${os.userInfo().username} -w`);
  } finally {
    process.env.PATH = before;
  }
});

// The key comes from the variable of its environment when the client sets one, else from the
// Keychain on macOS; elsewhere there is no Keychain to ask.
test('the variable of the environment gives the key, before the Keychain', () => {
  const { keyFor } = require(SERVER);
  assert.equal(keyFor(ENVIRONMENTS.sandbox, { ZAPSIGN_SANDBOX_TOKEN: 'v-1' }, 'darwin', refuse), 'v-1');
  assert.equal(keyFor(ENVIRONMENTS.prod, { ZAPSIGN_PROD_TOKEN: 'v-2' }, 'linux', refuse), 'v-2');
});

test('a variable a client left unexpanded is not taken for the key: the Keychain is asked', () => {
  const { keyFor } = require(SERVER);
  for (const left of ['${ZAPSIGN_SANDBOX_TOKEN:-}', '${ZAPSIGN_SANDBOX_TOKEN}', '${}']) {
    assert.equal(keyFor(ENVIRONMENTS.sandbox, { ZAPSIGN_SANDBOX_TOKEN: left }, 'darwin', () => 'from-keychain'), 'from-keychain', left);
    assert.equal(keyFor(ENVIRONMENTS.sandbox, { ZAPSIGN_SANDBOX_TOKEN: left }, 'linux', refuse), '', left);
  }
  // A real key that merely holds the characters is a key.
  assert.equal(keyFor(ENVIRONMENTS.sandbox, { ZAPSIGN_SANDBOX_TOKEN: 'k-${x}' }, 'darwin', refuse), 'k-${x}');
});

test('the variable of the other environment is never used', () => {
  const { keyFor } = require(SERVER);
  assert.equal(keyFor(ENVIRONMENTS.prod, { ZAPSIGN_SANDBOX_TOKEN: 'v-1' }, 'linux', refuse), '');
  assert.equal(keyFor(ENVIRONMENTS.prod, { ZAPSIGN_SANDBOX_TOKEN: 'v-1' }, 'darwin', (item) => `kc:${item}`), 'kc:zapsign-mcp-prod');
});

test('without the variable, macOS asks the Keychain for the item of the environment and other systems ask nothing', () => {
  const { keyFor } = require(SERVER);
  assert.equal(keyFor(ENVIRONMENTS.sandbox, {}, 'darwin', (item) => `kc:${item}`), 'kc:zapsign-mcp-sandbox');
  assert.equal(keyFor(ENVIRONMENTS.sandbox, { ZAPSIGN_SANDBOX_TOKEN: '' }, 'linux', refuse), '');
});

const redirect = (location) => async () => new Response(null, { status: 301, headers: { location } });

test('a redirect on the same host is followed once, with the key', async () => {
  const asked = [];
  const server = quiet({
    readKey: () => 'k',
    fetch: async (url, init) => {
      asked.push(`${url} ${init.headers.Authorization} ${init.redirect}`);
      return asked.length === 1 ? redirect(`/api/v1/docs/signer-log/${DOC_TOKEN}/`)() : reply(200, { ok: true })();
    },
  });
  const r = await tool(server, 'get_document_audit_trail', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(asked, [
    `https://sandbox.api.zapsign.com.br/api/v1/docs/signer-log/${DOC_TOKEN} Bearer k manual`,
    `https://sandbox.api.zapsign.com.br/api/v1/docs/signer-log/${DOC_TOKEN}/ Bearer k manual`,
  ]);
});

test('a redirect to another host is not followed', async () => {
  const asked = [];
  const server = quiet({
    readKey: () => 'k',
    fetch: async (url) => { asked.push(url); return redirect('https://elsewhere.example/api/v1/docs/')(); },
  });
  const r = await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.equal(asked.length, 1);
  assert.match(r.result.content[0].text, /another host/);
});

const DOC = {
  token: '0f8fad5b', open_id: 77, status: 'signed', name: 'Contrato 42 ana@example.com', external_id: 'L-42',
  created_at: '2026-10-01T10:00:00Z', signed_file: 'https://zapsign.s3.amazonaws.com/x.pdf?sig=1',
  created_by: { email: 'owner@example.org' },
  signers: [{
    token: 's-1', status: 'signed', signed_at: '2026-10-02T09:00:00Z', name: 'Ana Pérez López',
    email: 'ana@example.com', lock_email: true, blank_phone: false, phone_country: '52', phone_number: '5512345678',
    cpf: '123.456.789-09', documentation: 'PELA800101', sign_url: 'https://app.zapsign.com.br/verificar/s-1',
    ip: '203.0.113.20', geo_latitude: '19.43', geo_longitude: '-99.13', times_viewed: 3,
    selfie_photo_url: 'https://zapsign.s3.amazonaws.com/selfie.jpg', signature_image: 'data:image/png;base64,AAAA',
  }],
};
const answerText = async (server, name = 'get_document', args = { doc_token: DOC_TOKEN }) => (await tool(server, name, args)).result.content[0].text;

// What the agent sees (lib/response-filter.js): who signed and how it went, names, emails and
// the number of an identity document included, since those are what one debugs with; never tax
// or population ids (CPF, CNPJ, RFC, CURP…), dates of birth, photos, signing or file links, location, or a whole phone number. The log keeps everything.
test('the agent sees who signed and how it went, never their tax ids, links, location, photos or whole phone', async () => {
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, DOC) }));
  for (const raw of ['5512345678', '123.456.789-09', 'PELA800101', 'verificar/s-1', 'x.pdf', 'selfie.jpg', 'base64',
    '203.0.113.20', '19.43', '-99.13']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['"status": "signed"', '0f8fad5b', '"open_id": 77', '"token": "s-1"', 'L-42', '2026-10-01T10:00:00Z',
    '2026-10-02T09:00:00Z', 'Contrato 42 ana@example.com', '"name": "Ana Pérez López"', '"email": "ana@example.com"',
    'owner@example.org', '"phone_number": "******5678"', '"lock_email": true', '"blank_phone": false', '"phone_country": "52"',
    '"times_viewed": 3', '"signed_file": "[url: zapsign.s3.amazonaws.com]"', '"cpf": "[hidden]"', '"selfie_photo_url": "[hidden]"',
  ]) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('an IP or a link inside a text is masked, a time is not taken for an address, and an email stays', async () => {
  const body = { description: 'call 2001:db8:85a3:0:0:8a2e:370:7334 or 10.0.0.7, mail bob@example.net, see https://example.com/a/b', created_at: '2026-10-01T10:00:00Z' };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['2001:db8', '10.0.0.7', '/a/b']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['bob@example.net', '[url: example.com]', '2026-10-01T10:00:00Z']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('the link to the next page is shown whole, so the agent can ask for it', async () => {
  const body = { count: 31, next: 'https://api.zapsign.com.br/api/v1/users/?page=2', previous: null, results: [] };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }), 'list_users', {});
  assert.ok(text.includes('"next": "https://api.zapsign.com.br/api/v1/users/?page=2"'), text);
});

test('a field the filter does not know shows its name and hides its value; a webhook header keeps its value to itself', async () => {
  const body = {
    token: 't-1', mother_name: 'JOANA', brand_new_field: 'x-42', nested: { address: 'Av. Reforma 222' }, answered: true, missing: null,
    headers: [{ name: 'Authorization', value: 'Bearer s3cr3t' }],
  };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['JOANA', 'x-42', 'Av. Reforma', 's3cr3t']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['"token": "t-1"', '"mother_name": "[hidden]"', '"brand_new_field": "[hidden]"', '"address": "[hidden]"',
    '"name": "Authorization"', '"answered": true', '"missing": null']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('an error answer is filtered like any other, and its messages stay readable', async () => {
  const body = {
    detail: 'signer 123.456.789-09 already signed', cpf: ['CPF inválido'], email: ['Enter a valid email.'],
    non_field_errors: ['Date range cannot exceed 30 days'], signer: { name: 'Ana', date_of_birth: '1980-01-01' },
  };
  const r = await tool(quiet({ readKey: () => 'k', fetch: reply(400, body) }), 'get_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  const text = r.result.content[0].text;
  assert.match(text, /400/);
  for (const raw of ['123.456.789-09', '1980-01-01']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['CPF inválido', 'Enter a valid email.', 'Date range cannot exceed 30 days', '"name":"Ana"']) {
    assert.ok(text.includes(kept), `${kept} is missing from the answer`);
  }
});

test('in an error, a list shows only texts that read as messages, and a hidden place stays hidden', async () => {
  const body = {
    cpf: ['CPF inválido'], phone_number: ['5511999999999'], date_of_birth: ['1980-01-01'], national_id: ['71423860'],
    address: ['Calle Reforma 222'], answers: [{ value: ['Av. Insurgentes 1'] }], headers: [{ value: ['Bearer s3cr3t'] }],
  };
  const r = await tool(quiet({ readKey: () => 'k', fetch: reply(409, body) }), 'get_signer', { signer_token: DOC_TOKEN });
  const text = r.result.content[0].text;
  for (const raw of ['5511999999999', '1980-01-01', '71423860', 'Calle Reforma', 'Av. Insurgentes', 's3cr3t']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['CPF inválido', '******9999']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

// How a signer proves who they are, how many tries they have and whether they ever opened the
// document: settings and an event, not who the signer is.
test('the agent sees who runs a signer\'s identity check, their tries and when they first opened the document', async () => {
  const signer = { kyc_provider: 'provider-a', liveness_provider: 'provider-b', max_auth_attempts: 3, first_opened_at: '2026-10-02T08:55:00Z', kyc_answer: 'x-42' };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, { signers: [signer] }) }));
  for (const kept of ['"kyc_provider": "provider-a"', '"liveness_provider": "provider-b"', '"max_auth_attempts": 3', '"first_opened_at": "2026-10-02T08:55:00Z"', '"kyc_answer": "[hidden]"']) {
    assert.ok(text.includes(kept), `${kept} is missing from the answer`);
  }
});

test('a hidden value stays hidden when ZapSign sends it as an object or a list', async () => {
  const body = {
    answers: [{ variable: 'DOMICILIO', value: { description: 'Av. Reforma 222' } }],
    tables: [{ rows: [{ cells: [{ label: 'Sócios', value: [{ name: 'JOAO SILVA', document_number: '9876543' }] }] }] }],
    headers: [{ name: 'Authorization', value: { value: 'Bearer s3cr3t' } }],
  };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['Av. Reforma', 'JOAO SILVA', '9876543', 's3cr3t']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['"variable": "DOMICILIO"', '"label": "Sócios"', '"name": "Authorization"']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('a link is masked whatever the case of its scheme', async () => {
  const body = { description: 'firme en HTTPS://app.zapsign.com.br/verificar/abc-123 o en Http://x.example/y-9' };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['verificar/abc-123', 'y-9']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  assert.ok(text.includes('[url: app.zapsign.com.br]'));
});

test('a paging link is shown whole only when it points at ZapSign\'s API', async () => {
  const body = {
    next: 'https://zapsign.s3.amazonaws.com/x/selfie.jpg?Signature=abc', self: '/api/v1/checks/CHK1/details/?start_key=DTL2',
    previous: 'https://sandbox.api.zapsign.com.br/api/v1/users/?page=1',
  };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['selfie.jpg', 'Signature=abc']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['"self": "/api/v1/checks/CHK1/details/?start_key=DTL2"', '"previous": "https://sandbox.api.zapsign.com.br/api/v1/users/?page=1"',
    '[url: zapsign.s3.amazonaws.com]']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('a CPF or CNPJ written without dots is masked too, and a shorter document number is not', async () => {
  const body = {
    description: 'Contrato 12345678909 / 123456789-09 / CNPJ 12345678000195 / 12345678/0001-95',
    commonName: 'MARIA SOUZA:12345678909', document_number: '48151623', time: '2024-11-27 17:44:32.117577+00:00',
  };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['12345678909', '123456789-09', '12345678000195', '12345678/0001-95']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['MARIA SOUZA:', '"document_number": "48151623"', '2024-11-27 17:44:32.117577+00:00']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('no tool description says where the log is', async () => {
  const { tools } = (await call(await claude(), 'tools/list')).result;
  for (const listed of tools) {
    for (const where of ['.jsonl', 'state/zapsign', '.local']) assert.ok(!listed.description.includes(where), `${listed.name} names ${where}`);
  }
});

const lines = (root) => logged(root).trim().split('\n').map((line) => JSON.parse(line));
const logged = (root, dir = 'sandbox') => fs.readdirSync(path.join(root, dir)).sort()
  .map((file) => fs.readFileSync(path.join(root, dir, file), 'utf8')).join('');

test('each call leaves the unmasked answer in the log of its environment, closed to others', async () => {
  const root = temp('zs-');
  const text = await answerText(quiet({ logRoot: root, readKey: () => 'k', fetch: reply(200, DOC) }));
  const dir = path.join(root, 'sandbox');
  const entry = JSON.parse(fs.readFileSync(path.join(dir, '2026-10-09.jsonl'), 'utf8').trim());
  assert.equal(entry.response.signers[0].email, 'ana@example.com');
  assert.equal(entry.tool, 'get_document');
  assert.deepEqual(entry.arguments, { doc_token: DOC_TOKEN });
  assert.equal(entry.status, 200);
  assert.equal(entry.time, '2026-10-09T12:00:00.000Z');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, '2026-10-09.jsonl')).mode & 0o777, 0o600);
  // The answer names the entry, for the user, and never where the log is: the agent is not to read it.
  assert.ok(text.includes(entry.id));
  for (const where of [root, '2026-10-09.jsonl', 'state/zapsign-mcp']) assert.ok(!text.includes(where), `${where} is in the answer`);
});

test('a created webhook keeps its id in the registry, and the answer gives the id but not where the registry is', async () => {
  const root = temp('zs-');
  const server = await claude({ logRoot: root, readKey: () => 'k', fetch: reply(200, { id: 4815, url: 'https://hooks.example/zs', type: 'doc_signed' }) });
  const text = (await tool(server, 'create_webhook', { body: BODY })).result.content[0].text;
  const kept = JSON.parse(fs.readFileSync(path.join(root, 'sandbox', 'webhooks.jsonl'), 'utf8').trim());
  assert.equal(kept.id, 4815);
  assert.match(text, /4815/);
  for (const where of [root, 'webhooks.jsonl', 'state/zapsign-mcp']) assert.ok(!text.includes(where), `${where} is in the answer`);
});

// ZapSign has no request that lists webhooks, so the registry of the ones created here is what
// says which ids exist; a webhook deleted here is marked there.
test('list_created_webhooks lists what the registry holds, without the query of a URL, and asks nothing', async () => {
  const root = temp('zs-');
  let id = 100;
  const server = await claude({ logRoot: root, readKey: () => 'k', fetch: async (url, init) => { id += 1; return reply(200, init.method === 'DELETE' ? {} : { id, url: 'https://user:pw@hooks.example/zs?secret=s3cr3t#f', type: 'doc_signed' })(); } });
  for (let i = 0; i < 3; i += 1) await tool(server, 'create_webhook', { body: { url: 'https://hooks.example/zs', type: 'doc_signed' } });
  await tool(server, 'delete_webhook', { body: { id: 102 } });
  const r = await tool(quiet({ logRoot: root }), 'list_created_webhooks', {});
  assert.equal(r.result.isError, undefined);
  const [json, note] = r.result.content[0].text.split('\n\n');
  const row = { type: 'doc_signed', url: 'https://hooks.example/zs', created_at: '2026-10-09T12:00:00.000Z' };
  assert.deepEqual(JSON.parse(json), [{ id: 101, ...row }, { id: 102, ...row, deleted_at: '2026-10-09T12:00:00.000Z' }, { id: 103, ...row }]);
  assert.match(note, /only .* created with this server.*panel/i);
  assert.ok(!r.result.content[0].text.includes(root));
});

test('list_created_webhooks says so when none was created, and how many lines it cannot read', async () => {
  const root = temp('zs-');
  assert.match((await tool(quiet({ logRoot: root }), 'list_created_webhooks', {})).result.content[0].text, /^No webhook has been created/);
  fs.mkdirSync(path.join(root, 'sandbox'));
  fs.writeFileSync(path.join(root, 'sandbox', 'webhooks.jsonl'), '{"time":"2026-10-01T00:00:00Z","id":7,"url":"not a link"}\n{"id"\n[]\n{"time":"2026-10-02T00:00:00Z","id":"9","deleted":true}\n');
  const [json, , unread] = (await tool(quiet({ logRoot: root }), 'list_created_webhooks', {})).result.content[0].text.split('\n\n');
  assert.deepEqual(JSON.parse(json), [{ id: 7, type: null, url: null, created_at: '2026-10-01T00:00:00Z' }]);
  assert.equal(unread, "2 lines of the user's webhook registry could not be read: each may be a webhook that is not listed here, or the mark that one was deleted.");
  fs.writeFileSync(path.join(root, 'sandbox', 'webhooks.jsonl'), '{"id"');
  const text = (await tool(quiet({ logRoot: root }), 'list_created_webhooks', {})).result.content[0].text;
  assert.doesNotMatch(text, /No webhook has been created/);
  assert.match(text, /^No webhook could be read .*\n\n1 line of the user's webhook registry could not be read: it may be/);
});

test('a last line of the registry that was cut short does not take the next webhook with it', async () => {
  const root = temp('zs-');
  const registry = path.join(root, 'sandbox', 'webhooks.jsonl');
  fs.mkdirSync(path.join(root, 'sandbox'));
  fs.writeFileSync(registry, '{"time":"2026-10-01T00:00:00Z","id":7,"url":"https://hooks.example/zs","type":"doc_signed"}\n{"time":"2026-10-0');
  const server = await claude({ logRoot: root, readKey: () => 'k', fetch: reply(200, { id: 8, url: 'https://hooks.example/zs', type: 'doc_refused' }) });
  await tool(server, 'create_webhook', { body: { url: 'https://hooks.example/zs', type: 'doc_refused' } });
  const text = (await tool(server, 'list_created_webhooks', {})).result.content[0].text;
  assert.deepEqual(JSON.parse(text.split('\n\n')[0]).map((row) => row.id), [7, 8]);
  assert.match(text, /1 line of the user's webhook registry could not be read/);
  // A whole one is not left an empty line after it.
  await tool(server, 'create_webhook', { body: { url: 'https://hooks.example/zs', type: 'doc_refused' } });
  assert.doesNotMatch(fs.readFileSync(registry, 'utf8'), /\n\n/);
});

test('a webhook that ZapSign did not delete is not marked, and one whose mark could not be kept is said', async () => {
  const root = temp('zs-');
  const registry = path.join(root, 'sandbox', 'webhooks.jsonl');
  await tool(await claude({ logRoot: root, readKey: () => 'k', fetch: reply(404, { detail: 'Not found.' }) }), 'delete_webhook', { body: { id: 7 } });
  assert.equal(fs.existsSync(registry), false);
  fs.mkdirSync(registry);
  const r = await tool(await claude({ logRoot: root, readKey: () => 'k', fetch: async () => new Response(null, { status: 204 }) }), 'delete_webhook', { body: { id: 7 } });
  assert.equal(r.result.isError, undefined);
  assert.match(r.result.content[0].text, /Webhook 7 was deleted, but .*registry/);
});

// Many documents at a glance: get_document answers with everything about each one, which over a
// couple of hundred documents is far more than their states.
const many = (n) => Array.from({ length: n }, (_, i) => `doc-token-${String(i).padStart(3, '0')}`);
const statusServer = (documents, over = {}) => {
  const asked = [];
  const root = temp('zs-');
  let now = 0;
  let most = 0;
  const server = quiet({
    logRoot: root,
    readKey: () => 'k-123456789',
    fetch: async (url, init) => {
      const token = url.split('/').at(-2);
      asked.push(`${init.method} ${token}`);
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => { setImmediate(resolve); });
      now -= 1;
      const found = documents[token];
      if (found instanceof Error) throw found;
      return found === undefined ? reply(404, { detail: 'Not found.' })() : reply(200, found)();
    },
    ...over,
  });
  return { server, asked, root, most: () => most };
};
const rowsIn = (r) => JSON.parse(r.result.content[0].text.split('\n\n')[0]);

test('get_documents_status gives the state of each document and each signer, and the log keeps the whole answers', async () => {
  const document = {
    ...DOC, token: 'doc-token-000', deleted: false, last_update_at: '2026-10-02T09:00:00Z', date_limit_to_sign: null, name: 'Contrato 123.456.789-09',
  };
  const { server, asked, root } = statusServer({ 'doc-token-000': document });
  const r = await tool(server, 'get_documents_status', { doc_tokens: ['doc-token-000'] });
  assert.equal(r.result.isError, undefined);
  const [entry] = lines(root);
  assert.deepEqual(rowsIn(r), [{
    token: 'doc-token-000', open_id: 77, name: 'Contrato [cpf]', status: 'signed', deleted: false, created_at: '2026-10-01T10:00:00Z', last_update_at: '2026-10-02T09:00:00Z',
    signers: [{ token: 's-1', status: 'signed', signed_at: '2026-10-02T09:00:00Z' }], log_entry: entry.id,
  }]);
  assert.deepEqual(asked, ['GET doc-token-000']);
  assert.deepEqual([entry.tool, entry.arguments, entry.status, entry.response], ['get_documents_status', { doc_token: 'doc-token-000' }, 200, document]);
});

test('get_documents_status says which answers could not be kept in the log', async () => {
  const documents = Object.fromEntries(many(2).map((token) => [token, { ...DOC, token }]));
  const { server, root } = statusServer(documents);
  fs.writeFileSync(path.join(root, 'sandbox'), 'a file where the folder should be');
  const r = await tool(server, 'get_documents_status', { doc_tokens: many(2) });
  assert.equal(r.result.isError, undefined);
  for (const row of rowsIn(r)) assert.match(row.not_kept, /^(?:ENOTDIR|EEXIST)$/);
  assert.match(r.result.content[0].text, /The full answers could not be saved to the user's log\.$/);
  // Only some of them: the folder of the log goes with the second read.
  const root2 = temp('zs-');
  const { server: half } = statusServer(documents, {
    logRoot: root2,
    fetch: async (url) => {
      if (url.includes('001')) {
        await until(() => fs.existsSync(path.join(root2, 'sandbox')));
        fs.rmSync(path.join(root2, 'sandbox'), { recursive: true });
        fs.writeFileSync(path.join(root2, 'sandbox'), '');
      }
      return reply(200, documents[url.split('/').at(-2)])();
    },
  });
  const some = await tool(half, 'get_documents_status', { doc_tokens: many(2) });
  assert.deepEqual(rowsIn(some).map((row) => [typeof row.log_entry, typeof row.not_kept]), [['string', 'undefined'], ['undefined', 'string']]);
  assert.match(some.result.content[0].text, /kept in the user's log, each in the entry its log_entry names\. Those with not_kept could not be saved there\.$/);
});

test('an extra document is said to be one, with the state of its envelope, which is read once', async () => {
  const extra = (token) => ({ token, name: 'Annex', original_file: 'https://zapsign.s3.amazonaws.com/a.pdf', parent_doc_token: 'envelope-1' });
  const { server, asked } = statusServer({
    'extra-doc-1': extra('extra-doc-1'), 'extra-doc-2': extra('extra-doc-2'), 'envelope-1': { token: 'envelope-1', open_id: 8, name: 'Lease', status: 'recusado', deleted: false, signers: [] },
    'extra-doc-3': { ...extra('extra-doc-3'), parent_doc_token: 'envelope-9' },
  });
  const rows = rowsIn(await tool(server, 'get_documents_status', { doc_tokens: ['extra-doc-1', 'extra-doc-2', 'envelope-1', 'extra-doc-3'] }));
  assert.deepEqual(rows.map(({ log_entry: id, ...row }) => row), [
    { token: 'extra-doc-1', name: 'Annex', extra_document_of: { token: 'envelope-1', open_id: 8, name: 'Lease', status: 'recusado', deleted: false } },
    { token: 'extra-doc-2', name: 'Annex', extra_document_of: { token: 'envelope-1', open_id: 8, name: 'Lease', status: 'recusado', deleted: false } },
    { token: 'envelope-1', open_id: 8, name: 'Lease', status: 'recusado', deleted: false, signers: [] },
    { token: 'extra-doc-3', name: 'Annex', extra_document_of: { token: 'envelope-9', error: 'ZapSign answered 404' } },
  ]);
  assert.equal(asked.filter((line) => line === 'GET envelope-1').length, 1);
});

test('a document that fails does not take the others with it, and only when all fail is it an error', async () => {
  const { server } = statusServer({ 'doc-token-000': { token: 'doc-token-000', status: 'pending' }, 'doc-token-002': new TypeError('fetch failed'), 'doc-token-003': [] });
  const r = await tool(server, 'get_documents_status', { doc_tokens: many(4) });
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(rowsIn(r).map(({ log_entry: id, ...row }) => row), [
    { token: 'doc-token-000', status: 'pending', signers: [] }, { token: 'doc-token-001', error: 'ZapSign answered 404' },
    { token: 'doc-token-002', error: 'ZapSign did not answer (fetch failed)' }, { token: 'doc-token-003', error: 'ZapSign answered 200 with something that is not a document' },
  ]);
  assert.equal((await tool(statusServer({}).server, 'get_documents_status', { doc_tokens: many(2) })).result.isError, true);
});

test('get_documents_status takes 1 to 50 tokens, asks for each once and few at a time, and says how it goes', async () => {
  for (const doc_tokens of [undefined, 'doc-token-000', [], many(51), ['doc-token-000', '../../users'], [7]]) {
    assert.equal((await tool(quiet(), 'get_documents_status', { doc_tokens })).result.isError, true, JSON.stringify(doc_tokens));
  }
  assert.match((await tool(quiet({ readKey: () => '' }), 'get_documents_status', { doc_tokens: many(1) })).result.content[0].text, /There is no key for sandbox/);
  const out = [];
  const { server, asked, most } = statusServer(Object.fromEntries(many(50).map((token) => [token, { token, status: 'signed' }])), { toClient: (message) => out.push(message) });
  const r = await call(server, 'tools/call', { name: 'get_documents_status', arguments: { doc_tokens: [...many(49), 'doc-token-000'] }, _meta: { progressToken: 'p' } });
  assert.deepEqual(rowsIn(r).map((row) => row.token), many(49));
  assert.equal(asked.length, 49);
  assert.ok(most() > 1 && most() <= 5, `${most()} at once`);
  assert.deepEqual(out.at(-1).params, { progressToken: 'p', progress: 49, message: '49 of 49 documents read' });
});

test('production keeps its own log folder', async () => {
  const root = temp('zs-');
  await answerText(quiet({ environment: 'prod', logRoot: root, readKey: () => 'k', fetch: reply(200, DOC) }));
  assert.deepEqual(fs.readdirSync(root), ['prod']);
});

test('two calls on the same day are two lines of the same file', async () => {
  const root = temp('zs-');
  const server = quiet({ logRoot: root, readKey: () => 'k', fetch: reply(200, DOC) });
  await answerText(server);
  await answerText(server, 'list_templates', {});
  const lines = logged(root).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.tool), ['get_document', 'list_templates']);
  assert.notEqual(lines[0].id, lines[1].id);
});

test('day files older than 30 days go when a new entry is written; other files stay', async () => {
  const root = temp('zs-');
  const dir = path.join(root, 'sandbox');
  fs.mkdirSync(dir, { recursive: true });
  for (const file of ['2026-09-01.jsonl', '2026-09-09.jsonl', '2026-09-20.jsonl', 'notes.txt']) fs.writeFileSync(path.join(dir, file), '');
  await answerText(quiet({ logRoot: root, readKey: () => 'k', fetch: reply(200, DOC) }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-09-09.jsonl', '2026-09-20.jsonl', '2026-10-09.jsonl', 'notes.txt']);
});

test('the key never appears in an answer or in the log', async () => {
  const root = temp('zs-');
  const server = quiet({ logRoot: root, readKey: () => 'SECRET-KEY-9', fetch: reply(401, { detail: 'SECRET-KEY-9 is invalid' }) });
  const r = await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.ok(!JSON.stringify(r).includes('SECRET-KEY-9'));
  assert.ok(!logged(root).includes('SECRET-KEY-9'));
  assert.ok(logged(root).includes('"status":401'));
});

test('an answer still comes back when the log cannot be written, and says so', async () => {
  const root = temp('zs-');
  fs.writeFileSync(path.join(root, 'sandbox'), 'a file where the folder should be');
  const text = await answerText(quiet({ logRoot: root, readKey: () => 'k', fetch: reply(200, DOC) }));
  assert.ok(text.includes('"status": "signed"'));
  assert.match(text, /could not be saved/);
  assert.ok(!text.includes(root), 'the answer says where the log is');
});

test('a call that never reaches ZapSign writes nothing', async () => {
  const root = temp('zs-');
  await tool(quiet({ logRoot: root }), 'get_document', { doc_token: '../x' });
  await tool(quiet({ logRoot: root, readKey: () => { throw new Error('no item'); } }), 'get_document', { doc_token: DOC_TOKEN });
  assert.deepEqual(fs.readdirSync(root), []);
});

test('a request whose id is 0 is answered like any other', async () => {
  assert.deepEqual((await call(quiet(), 'ping', undefined, 0)), { jsonrpc: '2.0', id: 0, result: {} });
});

test('what a signer typed into a form is hidden; what the integration attached stays', async () => {
  const body = {
    answers: [{ variable: 'CURP', value: 'PELA800101HDFRPN08' }, { variable: 'DOMICILIO', value: 'Av. Reforma 222, CDMX' }],
    metadata: [{ key: 'env', value: 'uat' }],
  };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['PELA800101HDFRPN08', 'Av. Reforma']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['"variable": "CURP"', '"key": "env"', '"value": "uat"']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

test('a CPF, CNPJ, CURP or RFC inside a text is masked, also when glued to other text', async () => {
  const body = {
    description: 'Contrato_123.456.789-09 / 987.654.321-00_assinado.pdf / Empresa_12.345.678/0001-95 / CPF111.222.333-44'
      + ' / curp PELA800101HDFRPN08 / rfc PELA800101AB1 / host 192.168.001.002-03',
    created_at: '2026-10-01T10:00:00Z',
  };
  const text = await answerText(quiet({ readKey: () => 'k', fetch: reply(200, body) }));
  for (const raw of ['123.456.789-09', '987.654.321-00', '12.345.678/0001-95', '111.222.333-44', 'PELA800101HDFRPN08',
    'PELA800101AB1', '192.']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['Contrato_', '_assinado.pdf', 'Empresa_', '2026-10-01T10:00:00Z']) assert.ok(text.includes(kept), `${kept} is missing from the answer`);
});

// Identity checks and background checks carry a person's whole record, in shapes the
// documentation shows only in part. The agent sees who was checked, the number of the identity
// document and how each step went; dates of birth, tax and population ids, photos, the report's
// link and what each database found stay hidden, and so does any field nobody listed. The log
// keeps the answer whole, image links and all.
const VALIDATIONS = {
  token: 'sv-1', selfie_validation_type: 'identity-verification-global',
  validations: [
    {
      type: 'Identity verification', validation_number: 'cd461e6a', status: 'failed', reason: 'document_expired',
      created_at: '2026-10-05T18:51:26Z', document_photo_url: 'https://zapsign.s3.amazonaws.com/front.jpg',
      document_verse_photo_url: 'https://zapsign.s3.amazonaws.com/back.jpg', selfie_photo_url: '',
      document_ocr: {
        process_id: 'cd461e6a', name: 'MARIA', last_name: 'SOUZA', document_type: 'ID_CARD', document_number: '48151623',
        date_of_birth: '1980-01-01', document_country: 'BR', mother_name: 'JOANA',
      },
    },
    { type: 'Name validation', status: 'success', reason: '', created_at: '2026-10-05T18:51:27Z' },
  ],
};
const CHECK = {
  check_id: CHECK_ID, status: 'completed', company_name: '', full_name: 'MARIA', last_name: 'SOUZA', date_of_birth: '1980-01-01',
  issue_date: '2001-02-03', national_id: '71423860', passport: 'P1234567', native_national_id: '', pep: '', foreign_id: '',
  tax_id: '', country: 'CO', native_country: '', check_type: 'person', lang: 'en', region: '',
  pdf_report: { status: 'completed', url: 'https://zapsign.s3.amazonaws.com/2026/10/checks/92.pdf?AWSAccessKeyId=AKIA&Signature=x&Expires=1' },
  created_at: '2026-10-05T20:09:47Z', last_update_at: '2026-10-05T20:24:15Z',
};
const CHECK_DETAILS = {
  details: [{
    categorization: [], check_id: CHECK_ID, data_set: 'personal_identity', database_id: 'DBI1',
    database_name: 'Validação de identidade com birô privado', depth: 0, document_type: 'national-id',
    found_company_name: '', found_date_of_birth: '1980-01-01T00:00:00Z', found_first_name: 'MARIA', found_gender: 'F',
    found_last_name: 'SOUZA', found_rfc: '', id: 'DTL1', identity_result: '', identity_state: '', result: 'found',
    route: 'id', severity: 'none', update_date: '2026-10-05T19:42:09Z',
    tables: [{ title: 'Informação pessoal', rows: [{ cells: [
      { label: 'N do CPF', value: '123.456.789-09' }, { label: 'Nome da Mãe', value: 'JOANA' },
    ] }] }],
  }],
  next: '',
};
const HIDDEN_RAW = ['JOANA', '71423860', '1980-01-01', '2001-02-03', 'P1234567', '123.456.789-09', 'front.jpg', 'back.jpg',
  '92.pdf', 'Signature='];
for (const [name, args, body, kept, writes] of [
  ['get_signer_validations', { signer_token: DOC_TOKEN }, VALIDATIONS,
    ['"name": "MARIA"', '"last_name": "SOUZA"', '"document_number": "48151623"', '"status": "failed"', '"reason": "document_expired"',
      '"type": "Name validation"', '"document_type": "ID_CARD"', '"document_country": "BR"', '"date_of_birth": "[hidden]"',
      '"document_photo_url": "[hidden]"', '"selfie_photo_url": ""', '2026-10-05T18:51:26Z']],
  ['get_background_check', { check_id: CHECK_ID }, CHECK,
    ['"full_name": "MARIA"', '"status": "completed"', CHECK_ID, '"check_type": "person"', '"country": "CO"',
      '"national_id": "[hidden]"', '"url": "[url: zapsign.s3.amazonaws.com]"', '2026-10-05T20:24:15Z']],
  ['get_background_check_details', { check_id: CHECK_ID }, CHECK_DETAILS,
    ['"found_first_name": "MARIA"', '"result": "found"', '"severity": "none"', '"label": "N do CPF"', '"value": "[hidden]"',
      '"title": "Informação pessoal"', 'Validação de identidade com birô privado', '"data_set": "personal_identity"', 'DTL1']],
  ['create_background_check', { body: { user_authorized: true, type: 'person', country: 'CO', national_id: '71423860' } },
    CHECK, ['"status": "completed"', CHECK_ID, '"full_name": "MARIA"'], true],
]) {
  test(`${name} shows who and how it went, hides ids, dates of birth, photos and findings, and the log keeps all of it`, async () => {
    const root = temp('zs-');
    const over = { logRoot: root, readKey: () => 'k', fetch: reply(200, body) };
    const server = writes ? await claude(over) : quiet(over);
    const r = await tool(server, name, args);
    assert.equal(r.result.isError, undefined);
    const text = r.result.content[0].text;
    for (const raw of HIDDEN_RAW) assert.ok(!text.includes(raw), `${raw} is in the answer`);
    for (const shown of kept) assert.ok(text.includes(shown), `${shown} is missing from the answer`);
    assert.deepEqual(JSON.parse(logged(root).trim()).response, body);
  });
  test(`${name} hides the same when ZapSign sends the record with an error`, async () => {
    const over = { readKey: () => 'k', fetch: reply(409, body) };
    const r = await tool(writes ? await claude(over) : quiet(over), name, args);
    assert.equal(r.result.isError, true);
    for (const raw of HIDDEN_RAW) assert.ok(!r.result.content[0].text.includes(raw), `${raw} is in the answer`);
  });
}

test('the partners CSV comes back as text, its shapes masked, and whole in the log', async () => {
  const root = temp('zs-');
  const csv = 'id,name,brand_name,plan_name,credits,status\n1,Acme,Acme Firma,Pro,90,paid\n2,Beta,Beta,123.456.789-09,0,no_subscription\n';
  const server = quiet({ logRoot: root, readKey: () => 'k', fetch: reply(200, csv, 'text/csv') });
  const r = await tool(server, 'get_partner_plans_csv', {});
  assert.equal(r.result.isError, undefined);
  assert.ok(r.result.content[0].text.includes('1,Acme,Acme Firma,Pro,90,paid'));
  assert.ok(!r.result.content[0].text.includes('123.456.789-09'));
  assert.equal(JSON.parse(logged(root).trim()).response, csv);
});

test('the partners CSV shows the columns ZapSign documents, and only the names of any others', async () => {
  const csv = 'id,name,brand_name,plan_name,credits,status,phone,owner_birth\n1,"Acme, SA",Acme,Pro,90,paid,5511999999999,1980-01-01\n';
  const r = await tool(quiet({ readKey: () => 'k', fetch: reply(200, csv, 'text/csv') }), 'get_partner_plans_csv', {});
  const text = r.result.content[0].text;
  for (const raw of ['5511999999999', '1980-01-01']) assert.ok(!text.includes(raw), `${raw} is in the answer`);
  for (const kept of ['id,name,brand_name,plan_name,credits,status,phone,owner_birth', '1,"Acme, SA",Acme,Pro,90,paid,[hidden],[hidden]']) {
    assert.ok(text.includes(kept), `${kept} is missing from the answer`);
  }
});

for (const bad of ['../x', 'CHK/1', '']) {
  test(`a check id such as ${JSON.stringify(bad)} is refused before any request`, async () => {
    const r = await tool(quiet(), 'get_background_check', { check_id: bad });
    assert.equal(r.result.isError, true);
    assert.ok(r.result.content[0].text.startsWith('get_background_check: '), r.result.content[0].text);
  });
}

// The variables of a real key are taken out, so that the real command can never reach ZapSign.
const withoutKeys = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^ZAPSIGN_\w*TOKEN$/.test(name)));

test('the real command, with no key variable and none in the Keychain: it says how to store it, sends nothing, writes nothing', () => {
  const home = temp('zs-home-');
  const cwd = temp('zs-cwd-');
  const bin = temp('zs-bin-');
  fs.writeFileSync(path.join(bin, 'security'), '#!/bin/sh\necho "The specified item could not be found in the keychain." >&2\nexit 44\n', { mode: 0o755 });
  const input = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_document', arguments: { doc_token: DOC_TOKEN } } })}\n`;
  const run = spawnSync(process.execPath, [SERVER, 'prod'], {
    cwd, input, encoding: 'utf8', env: { ...withoutKeys, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  const answers = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const called = answers.find((answer) => answer.id === 2).result;
  assert.equal(called.isError, true);
  assert.match(called.content[0].text, /ZAPSIGN_PROD_TOKEN/);
  assert.match(called.content[0].text, /security add-generic-password -s zapsign-mcp-prod/);
  assert.equal(run.stderr, '');
  assert.deepEqual(fs.readdirSync(home), []);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

// ── Everything that is not a GET ───────────────────────────────────────────────────────────
// A GET runs freely. Any other request changes something at ZapSign, or sends it a file, and
// runs only after the user approves that very call: Claude Code asks them, and no other client
// is offered those tools.
const { TOOLS } = require(SERVER);
const COLLECTION = require('./zapsign-collection.json').requests;
const DOCUMENTED = require('./zapsign-collection.json').documented;
// Two example settings: one for the servers added with `claude mcp add`, named zapsign-sandbox and
// zapsign-prod, and one for the plugin, whose tools Claude Code names mcp__plugin_<plugin>_<server>__….
const SERVERS = ['zapsign-sandbox', 'zapsign-prod'];
const EXAMPLES = [
  { file: 'claude-settings.json', settings: require('../examples/claude-settings.json'), server: (name) => name },
  { file: 'claude-settings-plugin.json', settings: require('../examples/claude-settings-plugin.json'), server: (name) => `plugin_zapsign-mcp_${name}` },
];
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matches = (rule, name) => new RegExp('^' + rule.split('*').map(literal).join('.*') + '$').test(name);
const ruled = (settings, list, name) => (settings.permissions[list] || []).some((rule) => matches(rule, name));
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
const hello = (server, clientInfo) => call(server, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo });
const claude = async (over = {}) => {
  const server = quiet(over);
  await hello(server, { name: 'claude-code', version: '2.1.296' });
  return server;
};

for (const { file, settings: SETTINGS } of EXAMPLES) {
  test(`${file} denies the agent's file tools the default log folder`, () => {
    const { logRootFor } = require(SERVER);
    assert.ok(SETTINGS.permissions.deny.includes(`Read(~/${path.relative('/h', logRootFor({}, '/h'))}/**)`));
  });

  // Claude Code's Bash sandbox closes what a rule cannot: no program a shell command starts reads
  // the log, and no shell command reaches ZapSign's API, even with the key in hand. WebFetch
  // runs outside the sandbox, so a rule denies it the API. Commands keep asking as before.
  test(`${file} closes the log and ZapSign's hosts to the sandbox, and the hosts to WebFetch`, () => {
    const { logRootFor } = require(SERVER);
    const hosts = Object.values(ENVIRONMENTS).map((settings) => new URL(settings.host).hostname).sort();
    const { sandbox } = SETTINGS;
    assert.equal(sandbox.enabled, true);
    assert.equal(sandbox.autoAllowBashIfSandboxed, false);
    assert.deepEqual([...sandbox.network.deniedDomains].sort(), hosts);
    assert.deepEqual(sandbox.filesystem.denyRead, [`~/${path.relative('/h', logRootFor({}, '/h'))}`]);
    for (const host of hosts) assert.ok(SETTINGS.permissions.deny.includes(`WebFetch(domain:${host})`), `WebFetch(domain:${host})`);
  });
}

// The repository is also a Claude Code plugin and its own marketplace. The plugin starts the npm
// package at this very version, once per environment, and passes the key variable only when it
// is set: an unset one would reach the server as the literal text ${…}, and the Keychain would
// never be asked. The servers live in the manifest, not in a .mcp.json at the root, which would
// also offer them to anyone who opens Claude Code in this repository.
test('the plugin starts this version from npm for each environment, with its key variable when set', () => {
  const pkg = require('../package.json');
  const manifest = readJson('.claude-plugin/plugin.json');
  const marketplace = readJson('.claude-plugin/marketplace.json');
  const { mcpServers } = manifest;
  assert.equal(fs.existsSync(path.join(__dirname, '..', '.mcp.json')), false);
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(marketplace.plugins.map((plugin) => [plugin.name, plugin.source]), [[pkg.name, './']]);
  assert.deepEqual(Object.keys(mcpServers), SERVERS);
  for (const [environment, settings] of Object.entries(ENVIRONMENTS)) {
    const spec = mcpServers[`zapsign-${environment}`];
    assert.deepEqual([spec.command, ...spec.args], ['npx', '-y', `${pkg.name}@${pkg.version}`, environment]);
    assert.deepEqual(spec.env, { [settings.variable]: `\${${settings.variable}:-}`, [settings.approval]: `\${${settings.approval}:-}` });
  }
});

// The MCP Registry lists the server from server.json and proves the npm package is its own by
// the mcpName in package.json; both follow each release.
test('server.json describes this package, at its version, with the environments and their key variables', () => {
  const pkg = require('../package.json');
  const server = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server.json'), 'utf8'));
  assert.equal(pkg.mcpName, 'io.github.blancruzj/zapsign-mcp');
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.version, pkg.version);
  assert.ok(server.description.length <= 100, `description is ${server.description.length} characters`);
  assert.equal(server.repository.url, 'https://github.com/blancruzj/zapsign-mcp');
  assert.equal(server.packages.length, 1);
  const [entry] = server.packages;
  assert.deepEqual([entry.registryType, entry.identifier, entry.version, entry.transport.type], ['npm', pkg.name, pkg.version, 'stdio']);
  assert.deepEqual(entry.packageArguments.map((argument) => [argument.type, argument.choices]), [['positional', Object.keys(ENVIRONMENTS)]]);
  assert.deepEqual(entry.environmentVariables.map((variable) => [variable.name, variable.isSecret === true]), [
    ...Object.values(ENVIRONMENTS).map((settings) => [settings.variable, true]),
    ...Object.values(ENVIRONMENTS).map((settings) => [settings.approval, false]),
  ]);
});

test('every request of the collection and of the documentation has a tool, and every tool is one of them', () => {
  const served = new Set(TOOLS.map((row) => `${row.method} ${row.template}`));
  const wanted = new Set([...COLLECTION, ...DOCUMENTED].map((request) => `${request.method} ${request.served || request.path}`));
  assert.equal(COLLECTION.length, 37);
  assert.equal(DOCUMENTED.length, 14);
  assert.deepEqual([...wanted].filter((request) => !served.has(request)), []);
  assert.deepEqual([...served].filter((request) => !wanted.has(request)), []);
});

// The documentation's ways into create_document that the collection does not show: a document
// written in Markdown, and signers in groups. Both go in the body, which is sent as it is, so
// the description is what tells the agent they exist.
test('create_document tells the agent about Markdown and signer groups', () => {
  const { description } = TOOLS.find((row) => row.name === 'create_document');
  for (const option of ['markdown_text', 'signature_groups', 'order_group', 'signature_order_active', 'delete_signer_groups']) {
    assert.ok(description.includes(option), option);
  }
});

test('a GET is free and anything else asks first: names, marks and the example settings agree, tool by tool', async () => {
  const { tools } = (await call(await claude(), 'tools/list')).result;
  // A Claude Code that asks by itself is not offered the local tools that ask: only a form of this
  // server says what they do.
  assert.deepEqual(tools.map((listed) => listed.name).sort(), [...TOOLS.map((row) => row.name), ...LOCAL_READS].sort());
  for (const listed of tools) {
    const reads = LOCAL_READS.includes(listed.name) || TOOLS.find((row) => row.name === listed.name).method === 'GET';
    assert.match(listed.name, reads ? /^(get|list)_/ : /^(?!get_|list_|read_)/);
    assert.equal(Boolean(listed._meta && listed._meta['anthropic/requiresUserInteraction'] === true), !reads, `${listed.name}: asks-first mark`);
    assert.equal(listed.annotations.readOnlyHint, reads, `${listed.name}: read-only hint`);
    // The server asks before a write, so the settings let every tool through to it: an ask rule
    // would only add Claude Code's own, longer prompt before the form.
    for (const { file, settings, server: named } of EXAMPLES) {
      for (const server of SERVERS) {
        const full = `mcp__${named(server)}__${listed.name}`;
        assert.equal(ruled(settings, 'allow', full), true, `${file} ${full}: allow rule`);
        assert.equal(ruled(settings, 'ask', full), false, `${file} ${full}: ask rule`);
        assert.equal(ruled(settings, 'deny', full), false, `${file} ${full}: deny rule`);
      }
    }
  }
});

for (const client of [undefined, { name: 'cursor-vscode', version: '1' }, { name: 'claude-code-like', version: '1' }, {}]) {
  test(`a client announced as ${JSON.stringify(client && client.name)} can neither see nor call a write`, async () => {
    const server = quiet();
    if (client) await hello(server, client);
    const { tools } = (await call(server, 'tools/list')).result;
    assert.deepEqual(tools.map((listed) => listed.name).sort(), FREE);
    const r = await tool(server, 'delete_document', { doc_token: DOC_TOKEN });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /Claude Code/);
  });
}

const BODY = { any: 'thing', nested: { n: 1 } };
const WRITES = [
  ['create_document', { body: BODY }, 'POST /api/v1/docs/'],
  ['create_document_async', { body: BODY }, 'POST /api/v1/docs/async/'],
  ['create_document_from_template', { body: BODY }, 'POST /api/v1/models/create-doc/'],
  ['create_document_from_template_async', { body: BODY }, 'POST /api/v1/models/create-doc/async/'],
  ['add_extra_document', { doc_token: DOC_TOKEN, body: BODY }, `POST /api/v1/docs/${DOC_TOKEN}/upload-extra-doc/`],
  ['add_extra_document_from_template', { doc_token: DOC_TOKEN, body: BODY }, `POST /api/v1/models/${DOC_TOKEN}/upload-extra-doc/`],
  ['place_signatures', { doc_token: DOC_TOKEN, body: BODY }, `POST /api/v1/docs/${DOC_TOKEN}/place-signatures/`],
  ['reorder_envelope_documents', { doc_token: DOC_TOKEN, body: BODY }, `PUT /api/v1/docs/${DOC_TOKEN}/document-display-order/`],
  ['resend_notifications', { doc_token: DOC_TOKEN }, `POST /api/v1/docs/${DOC_TOKEN}/resend-notifications-bulk/`],
  ['delete_document', { doc_token: DOC_TOKEN }, `DELETE /api/v1/docs/${DOC_TOKEN}/`],
  ['reject_document', { body: BODY }, 'POST /api/v1/refuse/'],
  ['reject_document_by_user', { body: BODY }, 'POST /api/v1/refuse/by-user/'],
  ['sign_in_batch', { body: BODY }, 'POST /api/v1/sign/'],
  ['add_timestamp', { body: BODY }, 'POST /api/v1/timestamp/'],
  ['add_signer', { doc_token: DOC_TOKEN, body: BODY }, `POST /api/v1/docs/${DOC_TOKEN}/add-signer/`],
  ['update_signer', { signer_token: DOC_TOKEN, body: BODY }, `POST /api/v1/signers/${DOC_TOKEN}/`],
  ['delete_signer', { signer_token: DOC_TOKEN }, `DELETE /api/v1/signer/${DOC_TOKEN}/remove/`],
  ['reset_signer_validation_attempts', { signer_token: DOC_TOKEN }, `PUT /api/v1/reset-auth-attempts/${DOC_TOKEN}/`],
  ['create_template', { body: BODY }, 'POST /api/v1/templates/create'],
  ['update_template', { template_token: DOC_TOKEN, body: BODY }, `PUT /api/v1/templates/${DOC_TOKEN}/`],
  ['update_template_form', { body: BODY }, 'POST /api/v1/templates/update-form/'],
  ['delete_template', { template_token: DOC_TOKEN }, `DELETE /api/v1/templates/${DOC_TOKEN}/`],
  ['create_webhook', { body: BODY }, 'POST /api/v1/user/company/webhook/'],
  ['delete_webhook', { body: BODY }, 'DELETE /api/v1/user/company/webhook/delete/'],
  ['create_webhook_header', { body: BODY }, 'POST /api/v1/user/company/webhook/header/'],
  ['delete_webhook_header', { body: BODY }, 'DELETE /api/v1/user/company/webhook/header/delete/'],
  ['create_partner_account', { body: BODY }, 'POST /api/v1/partner/company/'],
  ['update_partner_payment_status', { body: BODY }, 'POST /api/v1/partner/update-payment-status/'],
  ['update_document', { doc_token: DOC_TOKEN, body: BODY }, `PUT /api/v1/docs/${DOC_TOKEN}/`],
  ['reprocess_document', { doc_token: DOC_TOKEN, body: BODY }, `POST /api/v1/docs/${DOC_TOKEN}/reprocess-doc/`],
  ['create_user', { body: BODY }, 'POST /api/v1/users/create-user'],
  ['delete_user', { user_email: 'ana.perez+zs@example.com' }, 'DELETE /api/v1/users/ana.perez%2Bzs%40example.com/'],
  ['add_timestamp_keeping_signature', { body: BODY }, 'POST /api/v1/timestamp/no-signature'],
  ['delete_signer_groups', { doc_token: DOC_TOKEN }, `DELETE /api/v1/signature-group/${DOC_TOKEN}/`],
  ['create_background_check', { body: BODY }, 'POST /api/v1/checks/'],
];

test('the cases below cover every tool that is not a read', () => {
  assert.deepEqual(TOOLS.filter((row) => row.method !== 'GET').map((row) => row.name).sort(),
    [...WRITES.map(([name]) => name), 'validate_pdf_signature'].sort());
});

// A write that keeps a copy first (`backup`) reads it with its get_ tool, by the same token, and
// sends nothing else before the change.
const backupOf = (name) => {
  const { backup } = TOOLS.find((row) => row.name === name);
  return backup ? TOOLS.find((row) => row.name === backup) : null;
};
for (const [name, args, expected] of WRITES) {
  const reader = backupOf(name);
  test(`${name} is one ${expected.replace(DOC_TOKEN, '{token}')}${reader ? `, after ${reader.name}` : ''}, with its body as it was given`, async () => {
    const seen = [];
    const server = await claude({
      readKey: () => 'k',
      fetch: async (url, init) => { seen.push(`${init.method} ${url}`, init.headers.Authorization, init.redirect, init.headers['Content-Type'], init.body); return reply(200, { ok: true })(); },
    });
    const r = await tool(server, name, args);
    assert.equal(r.result.isError, undefined);
    const [method, route] = expected.split(' ');
    const first = reader
      ? [`GET https://sandbox.api.zapsign.com.br${reader.template.replace(/\{\w+\}/g, DOC_TOKEN)}`, 'Bearer k', 'manual', undefined, undefined]
      : [];
    assert.deepEqual(seen, [...first, `${method} https://sandbox.api.zapsign.com.br${route}`, 'Bearer k', 'manual',
      args.body ? 'application/json' : undefined, args.body ? JSON.stringify(BODY) : undefined]);
  });
}

test('a write in production goes to the production host, with the production key', async () => {
  const seen = [];
  const server = await claude({
    environment: 'prod',
    readKey: (settings) => { seen.push(settings.keychain); return 'k-prod'; },
    fetch: async (url, init) => { seen.push(`${init.method} ${url}`, init.headers.Authorization); return reply(200, { ok: true })(); },
  });
  assert.equal((await call(server, 'tools/list')).result.tools.length, TOOLS.length + LOCAL_READS.length);
  const r = await tool(server, 'reprocess_document', { doc_token: DOC_TOKEN, body: { send_webhook: true } });
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(seen, ['zapsign-mcp-prod', `POST https://api.zapsign.com.br/api/v1/docs/${DOC_TOKEN}/reprocess-doc/`, 'Bearer k-prod']);
});

// An environment can be made read-only again with `readOnly: true` in ENVIRONMENTS.
test('a read-only environment offers the reads alone, and a write called anyway reads no key and sends nothing', async () => {
  ENVIRONMENTS.prod.readOnly = true;
  try {
    const seen = [];
    const server = await claude({
      environment: 'prod',
      readKey: (item) => { seen.push(item); return 'k'; },
      fetch: async (url, init) => { seen.push(`${init.method} ${url}`); return reply(200, {})(); },
    });
    const { tools } = (await call(server, 'tools/list')).result;
    assert.deepEqual(tools.map((listed) => listed.name).sort(), FREE);
    const r = await tool(server, 'delete_signer', { signer_token: DOC_TOKEN });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /read-only/);
    assert.deepEqual(seen, []);
  } finally {
    delete ENVIRONMENTS.prod.readOnly;
  }
});

test('only production is live, and no environment is read-only as published', () => {
  assert.deepEqual(Object.entries(ENVIRONMENTS).map(([name, settings]) => [name, Boolean(settings.live), Boolean(settings.readOnly)]),
    [['sandbox', false, false], ['prod', true, false]]);
});

test('a write is never sent twice: a redirect is an error', async () => {
  const asked = [];
  const server = await claude({
    readKey: () => 'k',
    fetch: async (url, init) => {
      if (init.method === 'GET') return reply(200, DOC)();   // the copy taken first
      asked.push(url);
      return redirect(`/api/v1/docs/${DOC_TOKEN}`)();
    },
  });
  const r = await tool(server, 'delete_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.equal(asked.length, 1);
  assert.match(r.result.content[0].text, /redirect/);
});

for (const [why, name, args] of [
  ['without the body it needs', 'add_signer', { doc_token: DOC_TOKEN }],
  ['with a body that is text', 'add_signer', { doc_token: DOC_TOKEN, body: '{"name":"x"}' }],
  ['with a body that is a list', 'add_signer', { doc_token: DOC_TOKEN, body: [BODY] }],
  ['with a body it does not take', 'delete_document', { doc_token: DOC_TOKEN, body: BODY }],
  ['with a token that carries a path', 'delete_document', { doc_token: '../../user/company/webhook' }],
  ['with an email that carries a path', 'delete_user', { user_email: 'ana/../x@example.com' }],
  ['with an email that is not one', 'delete_user', { user_email: 'ana' }],
  ['with an argument it does not document', 'create_document', { body: BODY, force: true }],
]) {
  test(`a write ${why} is refused before any request`, async () => {
    const r = await tool(await claude(), name, args);
    assert.equal(r.result.isError, true);
    assert.ok(r.result.content[0].text.startsWith(`${name}: `), r.result.content[0].text);
  });
}

test('a write that ZapSign answers with nothing is reported by its status', async () => {
  const server = await claude({
    readKey: () => 'k',
    fetch: async (url, init) => (init.method === 'GET' ? reply(200, DOC)() : new Response(null, { status: 204 })),
  });
  const r = await tool(server, 'delete_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, undefined);
  assert.match(r.result.content[0].text, /204/);
});

test('a write is kept in the log with what was sent', async () => {
  const root = temp('zs-');
  const server = await claude({ logRoot: root, readKey: () => 'k', fetch: reply(200, { token: 's-9' }) });
  await tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  const entry = JSON.parse(logged(root).trim());
  assert.equal(entry.tool, 'add_signer');
  assert.deepEqual(entry.arguments, { doc_token: DOC_TOKEN, body: BODY });
  assert.deepEqual(entry.response, { token: 's-9' });
});

test('validating a signed PDF sends that file, and nothing else, as the form field "file"', async () => {
  const folder = temp('zs-pdf-');
  const file = path.join(folder, 'signed.pdf');
  fs.writeFileSync(file, '%PDF-1.7 stand-in');
  const seen = [];
  const server = await claude({
    readKey: () => 'k',
    fetch: async (url, init) => { seen.push(`${init.method} ${url}`, init.headers['Content-Type'], init.body); return reply(200, { isValid: true })(); },
  });
  const r = await tool(server, 'validate_pdf_signature', { file_path: file });
  assert.equal(r.result.isError, undefined);
  assert.equal(seen[0], 'POST https://sandbox.api.zapsign.com.br/api/v1/validate-pdf-signature/');
  assert.equal(seen[1], undefined);
  assert.ok(seen[2] instanceof FormData);
  assert.deepEqual([...seen[2].keys()], ['file']);
  assert.equal(seen[2].get('file').name, 'signed.pdf');
  assert.equal(await seen[2].get('file').text(), '%PDF-1.7 stand-in');
});

for (const [why, make] of [
  ['that is not absolute', () => 'signed.pdf'],
  ['that does not exist', () => path.join(temp('zs-pdf-'), 'missing.pdf')],
  ['that is not a PDF', () => { const file = path.join(temp('zs-pdf-'), 'notes.txt'); fs.writeFileSync(file, 'x'); return file; }],
  ['that is a folder', () => { const folder = path.join(temp('zs-pdf-'), 'folder.pdf'); fs.mkdirSync(folder); return folder; }],
]) {
  test(`validating a file ${why} is refused before any request`, async () => {
    const r = await tool(await claude({ readKey: () => 'k' }), 'validate_pdf_signature', { file_path: make() });
    assert.equal(r.result.isError, true);
    assert.ok(r.result.content[0].text.startsWith('validate_pdf_signature: '), r.result.content[0].text);
  });
}

test('a write that got no answer says it may have arrived, and is kept in the log as unanswered', async () => {
  const root = temp('zs-');
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const server = await claude({ logRoot: root, readKey: () => 'k', fetch: async () => { throw timeout; } });
  const r = await tool(server, 'create_document', { body: BODY });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /may have reached ZapSign/);
  assert.match(r.result.content[0].text, /before sending it again/);
  const entry = JSON.parse(logged(root).trim());
  assert.equal(entry.tool, 'create_document');
  assert.equal(entry.status, null);
  assert.deepEqual(entry.arguments, { body: BODY });
  assert.match(entry.response, /timeout/);
});

test('a read that got no answer is simply an error: nothing is kept and nothing may have changed', async () => {
  const root = temp('zs-');
  const server = quiet({ logRoot: root, readKey: () => 'k', fetch: async () => { throw new TypeError('fetch failed'); } });
  const r = await tool(server, 'get_document', { doc_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.doesNotMatch(r.result.content[0].text, /may have reached/);
  assert.deepEqual(fs.readdirSync(root), []);
});

// The copy kept before a change: what the write would change, read as it stands, in the log.
const TEMPLATE = { token: DOC_TOKEN, name: 'NDA', lang: 'es', folder_path: '/contracts/' };

test('a backup is a read whose path the write can fill', () => {
  for (const row of TOOLS.filter((candidate) => candidate.backup)) {
    const reader = TOOLS.find((candidate) => candidate.name === row.backup);
    assert.ok(reader && reader.method === 'GET', `${row.name} backs up with ${row.backup}, which is not a read`);
    const names = (template) => [...template.matchAll(/\{(\w+)\}/g)].map((found) => found[1]);
    assert.ok(names(reader.template).length > 0, `${reader.name} takes no token`);
    for (const name of names(reader.template)) assert.ok(names(row.template).includes(name), `${row.name} cannot fill ${name} for ${reader.name}`);
  }
});

test('documents, signer groups, signers and templates are backed up before they change or go', () => {
  const expected = {
    update_document: 'get_document', delete_document: 'get_document', delete_signer_groups: 'get_document',
    update_signer: 'get_signer', delete_signer: 'get_signer', update_template: 'get_template', delete_template: 'get_template',
  };
  assert.deepEqual(Object.fromEntries(TOOLS.filter((row) => row.backup).map((row) => [row.name, row.backup])), expected);
});

test('a write that keeps a copy says so to the agent, and the others do not', async () => {
  const { tools } = (await call(await claude(), 'tools/list')).result;
  for (const listed of tools) {
    const row = TOOLS.find((candidate) => candidate.name === listed.name) || {};
    assert.equal(listed.description.includes("The version before the change is kept in the user's log."), Boolean(row.backup), listed.name);
  }
});

test('before a template changes it is read, and the copy goes to the log beside the change', async () => {
  const root = temp('zs-');
  const asked = [];
  const server = await claude({
    logRoot: root, readKey: () => 'k',
    fetch: async (url, init) => { asked.push(`${init.method} ${url}`); return reply(200, init.method === 'GET' ? TEMPLATE : { ...TEMPLATE, name: 'NDA v2' })(); },
  });
  const r = await tool(server, 'update_template', { template_token: DOC_TOKEN, body: { name: 'NDA v2' } });
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(asked, [
    `GET https://sandbox.api.zapsign.com.br/api/v1/templates/${DOC_TOKEN}/`,
    `PUT https://sandbox.api.zapsign.com.br/api/v1/templates/${DOC_TOKEN}/`,
  ]);
  // Two lines: the copy, written before the change left, and the change.
  const [copy, change] = lines(root);
  assert.equal(copy.tool, 'update_template');
  assert.equal(copy.sent, false);
  assert.equal(copy.status, null);
  assert.deepEqual(copy.before, { tool: 'get_template', status: 200, response: TEMPLATE });
  assert.equal(change.tool, 'update_template');
  assert.equal(change.status, 200);
  assert.equal(change.sent, undefined);
  assert.deepEqual(change.response, { ...TEMPLATE, name: 'NDA v2' });
  assert.deepEqual(change.before, copy.before);
});

test('the copy is in the log before the change is sent, in a line of its own', async () => {
  const root = temp('zs-');
  let atSend = null;
  const server = await claude({
    logRoot: root, readKey: () => 'k',
    fetch: async (url, init) => {
      if (init.method === 'GET') return reply(200, { token: DOC_TOKEN, name: 'Ana', status: 'new' })();
      atSend = lines(root);   // what the log holds at the moment the change leaves
      return reply(200, {})();
    },
  });
  const r = await tool(server, 'delete_signer', { signer_token: DOC_TOKEN });
  assert.equal(r.result.isError, undefined);
  assert.equal(atSend.length, 1, 'the copy was not in the log when the change was sent');
  assert.equal(atSend[0].tool, 'delete_signer');
  assert.equal(atSend[0].sent, false);
  assert.deepEqual(atSend[0].before, { tool: 'get_signer', status: 200, response: { token: DOC_TOKEN, name: 'Ana', status: 'new' } });
  const after = lines(root);
  assert.equal(after.length, 2);
  assert.equal(after[1].status, 200);
  assert.deepEqual(after[1].before, atSend[0].before);
});

test('the copy is taken whole: what the agent never sees is kept in it', async () => {
  const root = temp('zs-');
  const server = await claude({ logRoot: root, readKey: () => 'k', fetch: async (url, init) => reply(200, init.method === 'GET' ? DOC : {})() });
  await tool(server, 'delete_document', { doc_token: DOC_TOKEN });
  assert.deepEqual(lines(root)[0].before.response, DOC);
});

test('when the copy of what a write would change cannot be saved, nothing is sent', async () => {
  // A file where the log's folder should be: the log cannot be written.
  const blocked = path.join(temp('zs-nolog-'), 'a-file');
  fs.writeFileSync(blocked, '');
  const asked = [];
  const server = await claude({
    logRoot: blocked, readKey: () => 'k',
    fetch: async (url, init) => { asked.push(init.method); return reply(200, TEMPLATE)(); },
  });
  const r = await tool(server, 'delete_template', { template_token: DOC_TOKEN });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /could not be saved/);
  assert.match(r.result.content[0].text, /nothing was sent/);
  assert.deepEqual(asked, ['GET']);
});

for (const [why, answer] of [
  ['ZapSign answers it with an error', reply(404, { detail: 'Not found.' })],
  ['ZapSign answers it with something that is not JSON', reply(200, '<html></html>', 'text/html')],
  ['ZapSign cannot be reached', async () => { throw new TypeError('fetch failed'); }],
]) {
  test(`when what a write would change cannot be read first, because ${why}, nothing is sent and nothing is kept`, async () => {
    const root = temp('zs-');
    const asked = [];
    const server = await claude({ logRoot: root, readKey: () => 'k', fetch: async (url, init) => { asked.push(init.method); return answer(); } });
    const r = await tool(server, 'update_document', { doc_token: DOC_TOKEN, body: { name: 'x' } });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /could not be read first/);
    assert.match(r.result.content[0].text, /nothing was sent/);
    assert.deepEqual(asked, ['GET']);
    assert.deepEqual(fs.readdirSync(root), []);
  });
}

// `zapsign-mcp log <environment> <id>`: the person reads a whole entry of their log. What it prints
// is what the agent is not shown, so it goes to a terminal and nowhere else.
const { showEntry } = require('../lib/log-entry.js');
const terminal = (isTTY = true) => { const said = { out: '', err: '' }; return { said, out: { isTTY, write: (text) => { said.out += text; } }, err: { write: (text) => { said.err += text; } } }; };

test('the log command prints a whole entry to a terminal, whatever day it is from', async () => {
  const root = temp('zs-');
  const entryOf = async (date, body) => {
    const text = await answerText(quiet({ logRoot: root, readKey: () => 'k', now: () => new Date(date), fetch: reply(200, body) }));
    return /entry ([0-9a-f]{8})/.exec(text)[1];
  };
  const old = await entryOf('2026-10-01T12:00:00Z', DOC);
  await entryOf('2026-10-09T12:00:00Z', { token: 'other', note: old });
  const { said, out, err } = terminal();
  assert.equal(showEntry({ dir: path.join(root, 'sandbox'), id: old, out, err }), 0);
  const entry = JSON.parse(said.out);
  assert.deepEqual([entry.id, entry.tool, entry.response], [old, 'get_document', DOC]);
  assert.equal(said.err, '');
});

test('the log command prints nothing into a pipe or a file, and says why', async () => {
  const root = temp('zs-');
  const id = /entry ([0-9a-f]{8})/.exec(await answerText(quiet({ logRoot: root, readKey: () => 'k', fetch: reply(200, DOC) })))[1];
  const { said, out, err } = terminal(false);
  assert.equal(showEntry({ dir: path.join(root, 'sandbox'), id, out, err }), 1);
  assert.equal(said.out, '');
  assert.match(said.err, /only to a terminal/);
  // The real command, whose output here is a pipe, finds the same entry and keeps it to itself.
  const state = temp('zs-state-');
  fs.renameSync(root, path.join(state, 'zapsign-mcp'));
  const run = spawnSync(process.execPath, [SERVER, 'log', 'sandbox', id], { input: '', encoding: 'utf8', env: { ...withoutKeys, XDG_STATE_HOME: state } });
  assert.deepEqual([run.status, run.stdout], [1, '']);
  assert.match(run.stderr, /only to a terminal/);
});

test('the log command knows only the ids of entries, of the environment asked for', () => {
  const root = temp('zs-');
  fs.mkdirSync(path.join(root, 'prod'));
  fs.writeFileSync(path.join(root, 'prod', '2026-10-09.jsonl'), '{"id":"0a1b2c3d","tool":"get_document"}\nnot json 0a1b2c3e\n');
  fs.writeFileSync(path.join(root, 'prod', 'webhooks.jsonl'), '{"id":"0a1b2c3f"}\n');
  for (const [environment, id, code, error] of [['prod', '0a1b2c3d', 0, /^$/], ['sandbox', '0a1b2c3d', 1, /no entry 0a1b2c3d/], ['prod', '0a1b2c3e', 1, /no entry/], ['prod', '0a1b2c3f', 1, /no entry/],
    ['prod', '../prod', 2, /eight/], ['prod', undefined, 2, /eight/]]) {
    const { said, out, err } = terminal();
    assert.equal(showEntry({ dir: path.join(root, environment), id, out, err }), code, `${environment} ${id}`);
    assert.match(said.err, error);
    assert.ok(!said.err.includes(root));
  }
  for (const args of [['log'], ['log', 'staging', '0a1b2c3d'], ['log', 'prod', '0a1b2c3d', 'more']]) {
    const run = spawnSync(process.execPath, [SERVER, ...args], { input: '', encoding: 'utf8' });
    assert.equal(run.status, 2, args.join(' '));
    assert.match(run.stderr, /usage: zapsign-mcp sandbox\|prod\n\s+zapsign-mcp log sandbox\|prod <id>/);
  }
});

test('nothing in an entry can act on the terminal that shows it', () => {
  const root = temp('zs-');
  fs.mkdirSync(path.join(root, 'sandbox'));
  fs.writeFileSync(path.join(root, 'sandbox', '2026-10-09.jsonl'), `${JSON.stringify({ id: '0a1b2c3d', response: { name: 'a\u001b[2Jb\u009b2Jc\u202ed é' } })}\n`);
  const { said, out, err } = terminal();
  assert.equal(showEntry({ dir: path.join(root, 'sandbox'), id: '0a1b2c3d', out, err }), 0);
  assert.doesNotMatch(said.out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/);
  assert.equal(JSON.parse(said.out).response.name, 'a\u001b[2Jb\u009b2Jc\u202ed é');
});

// Glama lists the server from GitHub; glama.json tells it who maintains it, so the listing can
// be claimed by that GitHub account.
test('glama.json names as maintainer the owner of the repository', () => {
  const glama = readJson('glama.json');
  assert.equal(glama.$schema, 'https://glama.ai/mcp/schemas/server.json');
  assert.deepEqual(glama.maintainers, [require('../package.json').repository.url.split('/')[3]]);
});

test('the README points to truora-mcp, the server for Truora', () => {
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').includes('(https://github.com/blancruzj/truora-mcp)'));
});

// Clients other than Claude Code that can show the user a form (MCP elicitation): before each
// write the server sends one, and only an accepted form with its box ticked lets the write go.
// Long enough for what comes before a form: the read that gives the name of what it is about.
const settle = async () => { for (let i = 0; i < 25; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };
// What changes something at ZapSign, among what was asked: all but the reads.
const changes = (asked) => asked.filter((line) => !line.startsWith('GET '));
const formClient = async (over = {}, { capabilities = { elicitation: {} }, protocolVersion = '2025-06-18', name = 'Visual Studio Code' } = {}) => {
  const out = [];
  const asked = [];
  const server = quiet({
    readKey: () => 'k-123456789',
    toClient: (message) => out.push(message),
    fetch: async (url, init) => { asked.push(`${init.method} ${url}`); return reply(200, init.method === 'GET' ? DOC : { ok: true })(); },
    ...over,
  });
  await call(server, 'initialize', { protocolVersion, capabilities, clientInfo: { name, version: '1' } });
  return { server, out, asked };
};
const forms = (out) => out.filter((message) => message.method === 'elicitation/create');
const answer = (server, form, result) => server.handle({ jsonrpc: '2.0', id: form.id, result });
const WRITE_NAMES = TOOLS.filter((row) => row.method !== 'GET').map((row) => row.name).sort();

test('a client that can show a form is offered every write, in sandbox and in prod', async () => {
  for (const environment of ['sandbox', 'prod']) {
    const { server } = await formClient({ environment });
    assert.equal((await call(server, 'tools/list')).result.tools.length, EVERY, environment);
  }
});

test('the form of a production write says it acts on the production account; sandbox\'s does not', async () => {
  for (const [environment, live] of [['prod', true], ['sandbox', false]]) {
    const { server, out } = await formClient({ environment });
    const pending = tool(server, 'resend_notifications', { doc_token: DOC_TOKEN });
    await settle();
    const { message } = forms(out)[0].params;
    assert.ok(message.startsWith(`Send resend_notifications to ZapSign ${live ? 'PRODUCTION' : 'sandbox'}?\n`), message);
    await answer(server, forms(out)[0], { action: 'decline' });
    await pending;
  }
});

for (const [why, options] of [
  ['declares elicitation for links only', { capabilities: { elicitation: { url: {} } } }],
  ['declares elicitation as something other than an object', { capabilities: { elicitation: true } }],
  ['speaks a protocol older than elicitation', { protocolVersion: '2025-03-26' }],
  ['declares no elicitation', { capabilities: {} }],
]) {
  test(`a client that ${why} is offered the reads only`, async () => {
    const { server, out } = await formClient({}, options);
    const listed = (await call(server, 'tools/list')).result.tools.map((row) => row.name);
    assert.deepEqual(listed.sort(), FREE);
    const r = await tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
    assert.equal(r.result.isError, true);
    assert.deepEqual(forms(out), []);
  });
}

test('elicitation that lists its modes counts when it lists forms', async () => {
  const { server } = await formClient({}, { capabilities: { elicitation: { form: {}, url: {} } } });
  assert.equal((await call(server, 'tools/list')).result.tools.length, EVERY);
});

test('a write waits for its form: nothing leaves until the user ticks the box and accepts', async () => {
  const { server, out, asked } = await formClient();
  const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: { name: 'Ana Pérez', email: 'ana@example.com' } });
  await settle();
  const [form] = forms(out);
  assert.ok(form, 'no form was sent');
  assert.deepEqual(changes(asked), [], 'something left before the user answered');
  assert.match(form.params.message, /^Send add_signer to ZapSign sandbox\?\n/);
  assert.match(form.params.message, /"Ana Pérez" <ana@example\.com>/);
  assert.deepEqual(form.params.requestedSchema.required, ['confirm']);
  assert.equal(form.params.requestedSchema.properties.confirm.type, 'boolean');
  // A client that fills the field in for you (VS Code shows Yes/No) starts at No, so submitting
  // the form unchanged sends nothing.
  assert.equal(form.params.requestedSchema.properties.confirm.default, false);
  assert.equal(await answer(server, form, { action: 'accept', content: { confirm: true } }), null);
  const r = await pending;
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(changes(asked), [`POST https://sandbox.api.zapsign.com.br/api/v1/docs/${DOC_TOKEN}/add-signer/`]);
});

test('the form comes before the copy a change keeps: a declined change only read a name, and keeps nothing', async () => {
  const logRoot = temp('zs-');
  const { server, out, asked } = await formClient({ logRoot });
  const pending = tool(server, 'delete_document', { doc_token: DOC_TOKEN });
  await settle();
  assert.deepEqual(asked, [`GET https://sandbox.api.zapsign.com.br/api/v1/docs/${DOC_TOKEN}/`]);
  await answer(server, forms(out)[0], { action: 'decline' });
  assert.equal((await pending).result.isError, true);
  assert.equal(asked.length, 1);
  assert.deepEqual(fs.readdirSync(logRoot), []);
});

test('an approved change still keeps its copy first', async () => {
  const { server, out, asked } = await formClient();
  const pending = tool(server, 'delete_document', { doc_token: DOC_TOKEN });
  await settle();
  await answer(server, forms(out)[0], { action: 'accept', content: { confirm: true } });
  assert.equal((await pending).result.isError, undefined);
  assert.deepEqual(asked.map((line) => line.split(' ')[0]), ['GET', 'GET', 'DELETE']);
});

for (const [why, result, said] of [
  ['the user declines', { action: 'decline' }, /the user declined it/],
  ['the user closes the form', { action: 'cancel' }, /the user closed its form/],
  ['the user accepts without ticking the box', { action: 'accept', content: { confirm: false } }, /without ticking the box/],
  ['the user accepts an empty form', { action: 'accept' }, /without ticking the box/],
  ['the box holds text instead of true', { action: 'accept', content: { confirm: 'true' } }, /without ticking the box/],
]) {
  test(`when ${why}, nothing is sent and the agent is told`, async () => {
    const { server, out, asked } = await formClient();
    const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
    await settle();
    await answer(server, forms(out)[0], result);
    const r = await pending;
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, said);
    assert.match(r.result.content[0].text, /nothing was sent/);
    assert.deepEqual(changes(asked), []);
  });
}

test('when the client answers the form with an error, nothing is sent', async () => {
  const { server, out, asked } = await formClient();
  const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  await settle();
  assert.equal(await server.handle({ jsonrpc: '2.0', id: forms(out)[0].id, error: { code: -32602, message: 'unsupported' } }), null);
  const r = await pending;
  assert.match(r.result.content[0].text, /could not show its form \(unsupported\)/);
  assert.deepEqual(changes(asked), []);
});

test('when the user does not answer in time, nothing is sent, also if the form is accepted later', async () => {
  const { server, out, asked } = await formClient({ approvalMs: 20 });
  const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  const r = await pending;
  assert.match(r.result.content[0].text, /did not answer its form/);
  await answer(server, forms(out)[0], { action: 'accept', content: { confirm: true } });
  await settle();
  assert.deepEqual(changes(asked), []);
});

test('a call the client cancels drops its form: an accept that comes after sends nothing', async () => {
  const { server, out, asked } = await formClient();
  const pending = server.handle({ jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'add_signer', arguments: { doc_token: DOC_TOKEN, body: BODY } } });
  await settle();
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 41, reason: 'user stopped' } }), null);
  const r = await pending;
  assert.match(r.result.content[0].text, /the call was cancelled/);
  await answer(server, forms(out)[0], { action: 'accept', content: { confirm: true } });
  await settle();
  assert.deepEqual(changes(asked), []);
});

test('while the form waits, the client hears progress on the token of its call, and no more once answered', async () => {
  const { server, out } = await formClient({ progressMs: 5 });
  const pending = call(server, 'tools/call', { name: 'add_signer', arguments: { doc_token: DOC_TOKEN, body: BODY }, _meta: { progressToken: 'p-1' } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const ticks = out.filter((message) => message.method === 'notifications/progress');
  assert.ok(ticks.length >= 2, `${ticks.length} progress notifications`);
  assert.ok(ticks.every((tick) => tick.params.progressToken === 'p-1' && !('id' in tick)));
  assert.deepEqual(ticks.map((tick) => tick.params.progress), ticks.map((tick, index) => index + 1));
  await answer(server, forms(out)[0], { action: 'decline' });
  await pending;
  const count = out.length;
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(out.length, count);
});

test('without a progress token, the form waits in silence', async () => {
  const { server, out } = await formClient({ progressMs: 5 });
  const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(out.filter((message) => message.method === 'notifications/progress'), []);
  await answer(server, forms(out)[0], { action: 'decline' });
  await pending;
});

test('two writes at once get a form each, and each answer goes to its own', async () => {
  const { server, out, asked } = await formClient();
  const first = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: { name: 'one' } });
  const second = tool(server, 'resend_notifications', { doc_token: DOC_TOKEN });
  await settle();
  const [a, b] = forms(out);
  assert.notEqual(a.id, b.id);
  await answer(server, b, { action: 'accept', content: { confirm: true } });
  await answer(server, a, { action: 'decline' });
  assert.equal((await first).result.isError, true);
  assert.equal((await second).result.isError, undefined);
  assert.deepEqual(changes(asked), [`POST https://sandbox.api.zapsign.com.br/api/v1/docs/${DOC_TOKEN}/resend-notifications-bulk/`]);
});

test('a write without a key asks nothing: the form comes only when the call could go', async () => {
  const { server, out } = await formClient({ readKey: () => '' });
  const r = await tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  assert.match(r.result.content[0].text, /There is no key/);
  assert.deepEqual(forms(out), []);
});

test('without a way to write to the client, a client that declares forms is offered the reads only', async () => {
  const server = quiet();
  await call(server, 'initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'Cursor', version: '1' } });
  assert.equal((await call(server, 'tools/list')).result.tools.length, FREE.length);
});

test('an answer to a request this server never sent is dropped without a reply', async () => {
  const { server } = await formClient();
  assert.equal(await server.handle({ jsonrpc: '2.0', id: 'nobody', result: { action: 'accept', content: { confirm: true } } }), null);
});

test('the real command sends the form on its own output and acts on the answer read from its input', async () => {
  const root = temp('zs-real-');
  const child = spawn(process.execPath, [SERVER, 'sandbox'], {
    env: { ...withoutKeys, XDG_STATE_HOME: root, ZAPSIGN_SANDBOX_TOKEN: 'k-not-a-real-token' }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = [];
  let buffered = '';
  // Waits for a line of the server's output, for 5 seconds at most: a broken server fails the
  // test instead of holding it.
  const seen = (check) => new Promise((resolve, reject) => {
    const until = Date.now() + 5000;
    const look = () => {
      const found = lines.find(check);
      if (found) resolve(found);
      else if (Date.now() > until) { child.kill(); reject(new Error('the server did not write the line expected')); }
      else setTimeout(look, 5);
    };
    look();
  });
  child.stdout.on('data', (chunk) => {
    buffered += chunk;
    let at;
    while ((at = buffered.indexOf('\n')) >= 0) { lines.push(JSON.parse(buffered.slice(0, at))); buffered = buffered.slice(at + 1); }
  });
  const write = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'Cursor', version: '1' } } });
  await seen((line) => line.id === 1);
  write({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const list = await seen((line) => line.id === 2);
  assert.equal(list.result.tools.length, EVERY);
  // Declined, and about nothing that has a name to read, so nothing goes to ZapSign: the test never
  // reaches the network.
  write({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'add_timestamp', arguments: { body: { url: 'https://example.com/a.pdf' } } } });
  const form = await seen((line) => line.method === 'elicitation/create');
  assert.match(form.params.message, /add_timestamp/);
  write({ jsonrpc: '2.0', id: form.id, result: { action: 'decline' } });
  const done = await seen((line) => line.id === 3);
  assert.equal(done.result.isError, true);
  assert.match(done.result.content[0].text, /the user declined it, so nothing was sent/);
  assert.deepEqual(fs.readdirSync(root), []);
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
});

// Cursor's sandbox file (~/.cursor/sandbox.json): the agent asks before reading outside the
// project, and its sandboxed commands cannot reach the hosts that the Claude Code example closes.
test('the Cursor example keeps reads in the project and denies the hosts the Claude Code example denies', () => {
  const cursor = readJson('examples/cursor-sandbox.json');
  assert.equal(cursor.readBoundary, 'workspace');
  assert.deepEqual(cursor.networkPolicy.deny, readJson('examples/claude-settings.json').sandbox.network.deniedDomains);
  assert.deepEqual(Object.keys(cursor).sort(), ['networkPolicy', 'readBoundary']);
});

// Cursor's plugin (.cursor-plugin/plugin.json) and VS Code's reading of this repository's plugin
// start the servers from mcp.json at the root: the same servers as the Claude Code plugin, at this
// version, with no token and no variable a client might not expand.
test('the Cursor plugin and mcp.json start the Claude Code plugin\'s servers at this version, with no token', () => {
  const pkg = require('../package.json');
  const claudePlugin = readJson('.claude-plugin/plugin.json');
  const cursorPlugin = readJson('.cursor-plugin/plugin.json');
  const shared = readJson('mcp.json');
  assert.equal(cursorPlugin.name, pkg.name);
  assert.match(cursorPlugin.name, /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/);
  assert.equal(cursorPlugin.version, pkg.version);
  assert.equal(cursorPlugin.mcpServers, undefined, 'Cursor finds mcp.json at the root by itself');
  assert.deepEqual(Object.keys(shared), ['mcpServers']);
  assert.deepEqual(Object.keys(shared.mcpServers), Object.keys(claudePlugin.mcpServers));
  for (const [name, spec] of Object.entries(shared.mcpServers)) {
    assert.deepEqual(spec, { command: claudePlugin.mcpServers[name].command, args: claudePlugin.mcpServers[name].args }, name);
  }
  assert.doesNotMatch(JSON.stringify(shared), /TOKEN|\$\{/);
});

// The modern protocol (2026-07-28): there is no initialize. Each request says its version, its
// capabilities and its client in _meta, every result says what it is and who answered, and a
// write's form comes back as the call's result; the client calls again with the user's answer.
const MODERN = '2026-07-28';
const modernMeta = ({ capabilities = { elicitation: { form: {} } }, name = 'Visual Studio Code', version = MODERN } = {}) => ({
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': capabilities,
  ...(name === null ? {} : { 'io.modelcontextprotocol/clientInfo': { name, version: '1' } }),
});
const modernCall = (server, method, params = {}, meta = {}, id = 1) => call(server, method, { ...params, _meta: modernMeta(meta) }, id);
const modernTool = (server, name, args, extra = {}, meta = {}, id = 1) => modernCall(server, 'tools/call', { name, arguments: args, ...extra }, meta, id);
const modernServer = (over = {}) => {
  const asked = [];
  const out = [];
  const server = quiet({
    readKey: () => 'k-123456789',
    toClient: (message) => out.push(message),
    fetch: async (url, init) => { asked.push(`${init.method} ${url}`); return reply(200, init.method === 'GET' ? DOC : { ok: true })(); },
    ...over,
  });
  return { server, asked, out };
};
const SERVER_INFO = 'io.modelcontextprotocol/serverInfo';
const confirmOf = (r) => r.result.inputRequests.confirm;
const approve = { confirm: { action: 'accept', content: { confirm: true } } };

test('server/discover says what the server speaks, with or without initialize, in either era', async () => {
  const { version } = require('../package.json');
  for (const params of [{}, { _meta: modernMeta() }, { _meta: modernMeta({ version: '2099-01-01' }) }]) {
    const r = await call(quiet(), 'server/discover', params);
    assert.equal(r.result.resultType, 'complete');
    assert.deepEqual(r.result.supportedVersions, [MODERN]);
    assert.deepEqual(r.result.capabilities, {
      tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {}, 'io.modelcontextprotocol/tasks': {} },
    });
    assert.deepEqual(r.result._meta[SERVER_INFO], { name: 'zapsign-sandbox', version });
    assert.ok(Number.isInteger(r.result.ttlMs) && r.result.ttlMs >= 0);
    assert.equal(r.result.cacheScope, 'public');
  }
  const legacy = quiet();
  await hello(legacy, { name: 'claude-code', version: '1' });
  assert.deepEqual((await call(legacy, 'server/discover')).result.supportedVersions, [MODERN]);
});

test('a modern request in a version it does not speak gets UnsupportedProtocolVersion and sends nothing', async () => {
  const r = await modernTool(quiet(), 'get_document', { doc_token: DOC_TOKEN }, {}, { version: '2099-01-01' });
  assert.deepEqual(r.error, { code: -32022, message: 'Unsupported protocol version', data: { supported: [MODERN], requested: '2099-01-01' } });
});

test('a modern request without its capabilities is invalid', async () => {
  const meta = modernMeta();
  delete meta['io.modelcontextprotocol/clientCapabilities'];
  const r = await call(quiet(), 'tools/list', { _meta: meta });
  assert.equal(r.error.code, -32602);
  assert.match(r.error.message, /clientCapabilities/);
});

test('a modern list needs no initialize, says it is complete, how long to keep it, and who answered', async () => {
  const r = await modernCall(quiet(), 'tools/list');
  assert.equal(r.result.resultType, 'complete');
  assert.equal(r.result.tools.length, EVERY);
  assert.ok(Number.isInteger(r.result.ttlMs) && r.result.ttlMs > 0);
  assert.equal(r.result.cacheScope, 'private');
  assert.equal(r.result._meta[SERVER_INFO].name, 'zapsign-sandbox');
});

test('a modern list offers what the client can approve, in the order the legacy list has', async () => {
  const names = async (meta) => (await modernCall(quiet(), 'tools/list', {}, meta)).result.tools.map((row) => row.name);
  const legacy = (await call((await formClient()).server, 'tools/list')).result.tools.map((row) => row.name);
  assert.deepEqual(await names({}), legacy);
  assert.deepEqual(await names({ capabilities: { elicitation: {} } }), legacy);
  assert.deepEqual(await names({ capabilities: {}, name: 'claude-code' }), legacy.filter((name) => !LOCAL_WRITES.includes(name)));
  assert.deepEqual(await names({ capabilities: {} }), FREE.filter((name) => legacy.includes(name)).sort((a, b) => legacy.indexOf(a) - legacy.indexOf(b)));
  assert.deepEqual(await names({ capabilities: { elicitation: { url: {} } } }), await names({ capabilities: {} }));
  assert.deepEqual(await names({ capabilities: { elicitation: {} }, name: null }), legacy);
});

test('the legacy results stay as they were: no resultType and no serverInfo in _meta', async () => {
  const r = await call(await claude(), 'tools/list');
  assert.equal(r.result.resultType, undefined);
  assert.equal(r.result._meta, undefined);
});

test('ping and initialize are not modern methods', async () => {
  assert.equal((await modernCall(quiet(), 'ping')).error.code, -32601);
  assert.equal((await modernCall(quiet(), 'initialize', { protocolVersion: MODERN, capabilities: {} })).error.code, -32601);
});

test('a modern client that can approve nothing is told which capability a write needs, and nothing is sent', async () => {
  const r = await modernTool(quiet(), 'add_signer', { doc_token: DOC_TOKEN, body: BODY }, {}, { capabilities: {} });
  assert.equal(r.error.code, -32021);
  assert.deepEqual(r.error.data, { requiredCapabilities: { elicitation: { form: {} } } });
});

test('a read-only environment still refuses a modern write as a tool error', async () => {
  ENVIRONMENTS.prod.readOnly = true;
  try {
    const r = await modernTool(quiet({ environment: 'prod' }), 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /read-only/);
  } finally {
    delete ENVIRONMENTS.prod.readOnly;
  }
});

test('a modern write answers with its form and sends nothing, not even a request to the client', async () => {
  const { server, asked, out } = modernServer();
  const r = await modernTool(server, 'add_signer', { doc_token: DOC_TOKEN, body: { name: 'Ana Pérez', email: 'ana@example.com' } });
  assert.equal(r.result.resultType, 'input_required');
  assert.equal(r.result._meta[SERVER_INFO].name, 'zapsign-sandbox');
  assert.equal(typeof r.result.requestState, 'string');
  const form = confirmOf(r);
  assert.equal(form.method, 'elicitation/create');
  assert.equal(form.params.mode, 'form');
  assert.match(form.params.message, /^Send add_signer to ZapSign sandbox\?\n/);
  assert.match(form.params.message, /ana@example\.com/);
  assert.deepEqual(form.params.requestedSchema.required, ['confirm']);
  assert.equal(form.params.requestedSchema.properties.confirm.type, 'boolean');
  assert.equal(form.params.requestedSchema.properties.confirm.default, false);
  assert.equal(r.result.ttlMs, undefined);
  assert.deepEqual(changes(asked), []);
  assert.deepEqual(out, []);
});

test('called again with Yes and its state, the write goes once', async () => {
  const { server, asked } = modernServer();
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const first = await modernTool(server, 'add_signer', args);
  const r = await modernTool(server, 'add_signer', args, { inputResponses: approve, requestState: first.result.requestState }, {}, 2);
  assert.equal(r.result.resultType, 'complete');
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(changes(asked), [`POST https://sandbox.api.zapsign.com.br/api/v1/docs/${DOC_TOKEN}/add-signer/`]);
});

test('the same arguments in another order are the same call', async () => {
  const { server, asked } = modernServer();
  const first = await modernTool(server, 'add_signer', { doc_token: DOC_TOKEN, body: { a: 1, b: { c: 2, d: 3 } } });
  const r = await modernTool(server, 'add_signer', { body: { b: { d: 3, c: 2 }, a: 1 }, doc_token: DOC_TOKEN }, { inputResponses: approve, requestState: first.result.requestState }, {}, 2);
  assert.equal(r.result.isError, undefined);
  assert.equal(changes(asked).length, 1);
});

for (const [why, response, said] of [
  ['the user declines', { action: 'decline' }, /the user declined it/],
  ['the user closes the form', { action: 'cancel' }, /the user closed its form/],
  ['the user answers No', { action: 'accept', content: { confirm: false } }, /without ticking the box/],
  ['the user accepts an empty form', { action: 'accept' }, /without ticking the box/],
  ['the answer holds text instead of true', { action: 'accept', content: { confirm: 'true' } }, /without ticking the box/],
]) {
  test(`modern: when ${why}, nothing is sent and the agent is told`, async () => {
    const { server, asked } = modernServer();
    const args = { doc_token: DOC_TOKEN, body: BODY };
    const first = await modernTool(server, 'add_signer', args);
    const r = await modernTool(server, 'add_signer', args, { inputResponses: { confirm: response }, requestState: first.result.requestState }, {}, 2);
    assert.equal(r.result.resultType, 'complete');
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, said);
    assert.match(r.result.content[0].text, /nothing was sent/);
    assert.deepEqual(changes(asked), []);
  });
}

test('an approval is good for one call only: used again, nothing more is sent', async () => {
  const { server, asked } = modernServer();
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const { requestState } = (await modernTool(server, 'add_signer', args)).result;
  await modernTool(server, 'add_signer', args, { inputResponses: approve, requestState }, {}, 2);
  const again = await modernTool(server, 'add_signer', args, { inputResponses: approve, requestState }, {}, 3);
  assert.equal(again.result.isError, true);
  assert.match(again.result.content[0].text, /already used once/);
  assert.equal(changes(asked).length, 1);
});

test('an approval for other arguments, another tool, a forged one or one from another process sends nothing', async () => {
  const { server, asked } = modernServer();
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const { requestState } = (await modernTool(server, 'add_signer', args)).result;
  const forged = `${requestState.slice(0, -1)}${requestState.endsWith('A') ? 'B' : 'A'}`;
  const other = modernServer().server;
  const otherState = (await modernTool(other, 'add_signer', args)).result.requestState;
  for (const [name, callArgs, state, said] of [
    ['add_signer', { doc_token: DOC_TOKEN, body: { other: true } }, requestState, /another call/],
    ['delete_document', { doc_token: DOC_TOKEN }, requestState, /another call/],
    ['add_signer', args, forged, /does not come from this server/],
    ['add_signer', args, 'not-a-state', /does not come from this server/],
    ['add_signer', args, 42, /does not come from this server/],
    ['add_signer', args, otherState, /does not come from this server/],
  ]) {
    const r = await modernTool(server, name, callArgs, { inputResponses: approve, requestState: state }, {}, 2);
    assert.equal(r.result.isError, true, said.source);
    assert.match(r.result.content[0].text, said);
  }
  assert.deepEqual(changes(asked), []);
});

test('an approval older than the form may wait sends nothing', async () => {
  let time = Date.parse('2026-12-28T12:00:00Z');
  const { server, asked } = modernServer({ now: () => new Date(time) });
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const { requestState } = (await modernTool(server, 'add_signer', args)).result;
  time += 10 * 60 * 1000 + 1;
  const r = await modernTool(server, 'add_signer', args, { inputResponses: approve, requestState }, {}, 2);
  assert.match(r.result.content[0].text, /older than 10 minutes/);
  assert.deepEqual(changes(asked), []);
});

test('called again without the answer, the form is asked for again and nothing is sent', async () => {
  const { server, asked } = modernServer();
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const { requestState } = (await modernTool(server, 'add_signer', args)).result;
  const r = await modernTool(server, 'add_signer', args, { requestState }, {}, 2);
  assert.equal(r.result.resultType, 'input_required');
  assert.notEqual(r.result.requestState, requestState);
  const missing = await modernTool(server, 'add_signer', args, { inputResponses: {} }, {}, 3);
  assert.equal(missing.result.resultType, 'input_required');
  assert.deepEqual(changes(asked), []);
});

test('modern: the form comes before the copy a change keeps, and an approved change still keeps it', async () => {
  const { server, asked } = modernServer();
  const args = { doc_token: DOC_TOKEN };
  const { requestState } = (await modernTool(server, 'delete_document', args)).result;
  assert.equal(asked.length, 1, 'only the name is read for the form');
  const r = await modernTool(server, 'delete_document', args, { inputResponses: approve, requestState }, {}, 2);
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(asked.map((line) => line.split(' ')[0]), ['GET', 'GET', 'DELETE']);
});

test('modern: the form of a production write says it acts on the production account', async () => {
  const { server } = modernServer({ environment: 'prod' });
  const r = await modernTool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  assert.match(confirmOf(r).params.message, /^Send add_signer to ZapSign PRODUCTION\?/);
});

// Claude Code shows Accept and Decline under every form, so its form asks for nothing else. One too
// old to show forms asks by itself before the tools that carry the mark, and gets no form.
const CLAUDE = { name: 'claude-code' };
test('Claude Code gets the form too, with only Accept or Decline to answer, and no mark that would make it ask twice', async () => {
  const { server, asked } = modernServer();
  const listed = (await modernCall(server, 'tools/list', {}, CLAUDE)).result.tools;
  assert.equal(listed.length, EVERY);
  assert.ok(listed.every((row) => row._meta === undefined));
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const first = await modernTool(server, 'add_signer', args, {}, CLAUDE);
  assert.deepEqual(confirmOf(first).params.requestedSchema, { type: 'object', properties: {} });
  assert.ok(confirmOf(first).params.message.split('\n').length <= 4);
  assert.deepEqual(changes(asked), []);
  const r = await modernTool(server, 'add_signer', args, { inputResponses: { confirm: { action: 'accept', content: {} } }, requestState: first.result.requestState }, CLAUDE, 2);
  assert.equal(r.result.isError, undefined);
  assert.equal(changes(asked).length, 1);
});

for (const action of ['decline', 'cancel', undefined]) {
  test(`Claude Code: a form answered with ${action} sends nothing`, async () => {
    const { server, asked } = modernServer();
    const args = { doc_token: DOC_TOKEN, body: BODY };
    const { requestState } = (await modernTool(server, 'add_signer', args, {}, CLAUDE)).result;
    const r = await modernTool(server, 'add_signer', args, { inputResponses: { confirm: { action, content: { confirm: true } } }, requestState }, CLAUDE, 2);
    assert.equal(r.result.isError, true);
    assert.deepEqual(changes(asked), []);
  });
}

test('a form that asked for a Yes still needs it when the answer comes under Claude Code\'s name', async () => {
  const { server, asked } = modernServer();
  const args = { doc_token: DOC_TOKEN, body: BODY };
  const { requestState } = (await modernTool(server, 'add_signer', args)).result;
  const r = await modernTool(server, 'add_signer', args, { inputResponses: { confirm: { action: 'accept', content: {} } }, requestState }, CLAUDE, 2);
  assert.equal(r.result.isError, true);
  assert.deepEqual(changes(asked), []);
});

test('Claude Code connected with initialize gets the form as well', async () => {
  const { server, out, asked } = await formClient({}, { name: 'claude-code' });
  const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  await settle();
  assert.deepEqual(forms(out)[0].params.requestedSchema, { type: 'object', properties: {} });
  assert.deepEqual(changes(asked), []);
  await answer(server, forms(out)[0], { action: 'accept' });
  assert.equal((await pending).result.isError, undefined);
  assert.equal(changes(asked).length, 1);
});

test('a Claude Code without forms asks with its own prompt: its writes carry the mark and go without a form', async () => {
  const { server, asked } = modernServer();
  const meta = { ...CLAUDE, capabilities: {} };
  const listed = (await modernCall(server, 'tools/list', {}, meta)).result.tools;
  for (const row of listed) assert.equal(row._meta !== undefined && row._meta['anthropic/requiresUserInteraction'] === true, WRITE_NAMES.includes(row.name), row.name);
  const r = await modernTool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY }, {}, meta);
  assert.equal(r.result.resultType, 'complete');
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(asked.map((line) => line.split(' ')[0]), ['POST']);
});

test('modern: no form without a key', async () => {
  const { server } = modernServer({ readKey: () => '' });
  const r = await modernTool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
  assert.equal(r.result.resultType, 'complete');
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /There is no key/);
});

test('a legacy form names its mode from 2025-11-25 on, and not before', async () => {
  for (const [protocolVersion, mode] of [['2025-11-25', 'form'], ['2025-06-18', undefined]]) {
    const { server, out } = await formClient({}, { protocolVersion });
    const pending = tool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY });
    await settle();
    assert.equal(forms(out)[0].params.mode, mode, protocolVersion);
    await answer(server, forms(out)[0], { action: 'decline' });
    await pending;
  }
});

test('the real command, modern: it answers the probe, lists its tools and answers a write with its form, sending nothing', () => {
  const meta = modernMeta();
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { _meta: meta, name: 'add_timestamp', arguments: { body: BODY } } },
  ].map((message) => `${JSON.stringify(message)}\n`).join('');
  const logs = temp('zs-state-');
  const run = spawnSync(process.execPath, [SERVER, 'sandbox'], {
    input, encoding: 'utf8', env: { ...withoutKeys, ZAPSIGN_SANDBOX_TOKEN: 'k-not-a-real-key', XDG_STATE_HOME: logs },
  });
  const lines = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.id), [1, 2, 3]);
  assert.deepEqual(lines[0].result.supportedVersions, [MODERN]);
  assert.equal(lines[1].result.tools.length, EVERY);
  assert.equal(lines[2].result.resultType, 'input_required');
  assert.deepEqual(fs.readdirSync(logs), []);
});


// The summary of a form: four lines at most, so that a terminal shows it whole, with every field
// of the body named or counted and nothing that a value could pass for.
const formOf = async (name, args, over = {}) => confirmOf(await modernTool(modernServer(over).server, name, args)).params.message.split('\n\n')[0];
const PDF = '%PDF-1.7 stand-in';
const fileAt = (name, data = PDF) => { const file = path.join(temp('zs-file-'), name); fs.writeFileSync(file, data); return file; };

for (const [name, args] of WRITES) {
  test(`the form of ${name} is at most four short lines and names what the body holds`, async () => {
    const { upload, destructive } = TOOLS.find((row) => row.name === name);
    const given = upload ? { file_path: fileAt('signed.pdf') } : args;
    const lines = (await formOf(name, given)).split('\n');
    assert.ok(lines.length <= 4, lines.join('\n'));
    for (const line of lines) assert.ok([...line].length <= 100, line);
    assert.equal(lines[0].startsWith(`Send ${name} to ZapSign sandbox?`), true, lines[0]);
    assert.equal(lines[0].includes('DESTRUCTIVE'), Boolean(destructive), lines[0]);
    for (const field of Object.keys(given.body || {})) assert.ok(lines.slice(1).join(' ').includes(field), lines.join('\n'));
  });
}

test('the form of a new document says its name, its file, who signs and every other option', async () => {
  const file = fileAt('services.pdf', `${PDF}${'x'.repeat(83 * 1024)}`);
  const text = await formOf('create_document', {
    file_path: file,
    body: {
      name: 'Services 2026', lang: 'es', folder_path: '/2026',
      signers: [
        { name: 'Ana López', email: 'ana@example.com', auth_mode: 'tokenEmail' },
        { name: 'Luis Gómez', phone_country: '52', phone_number: '9991234567' },
      ],
    },
  }, { environment: 'prod' });
  assert.deepEqual(text.split('\n').filter((line, i) => i !== 1), [
    'Send create_document to ZapSign PRODUCTION?',
    'Signers (2): "Ana López" <ana@example.com>, "Luis Gómez" +52 9991234567',
    'Also (3): lang "es", folder_path "/2026", per signer auth_mode',
  ]);
  assert.match(text.split('\n')[1], /^"Services 2026" from "services\.pdf" \(PDF, 83 KB\) in "\//);
});

test('the form names what a write acts on, and falls back to its token when ZapSign does not say it', async () => {
  const named = { name: 'Contrato marco', status: 'pending', signers: [{ name: 'Ana', status: 'signed' }, { name: 'Luis', status: 'new' }] };
  assert.equal(await formOf('delete_document', { doc_token: DOC_TOKEN }, { fetch: reply(200, named) }), [
    'Send delete_document to ZapSign sandbox? DESTRUCTIVE.', 'Document "Contrato marco" (pending)', 'Its signers (2): "Ana" signed, "Luis" new',
  ].join('\n'));
  assert.match(await formOf('reject_document', { body: { doc_token: DOC_TOKEN, rejected_reason: 'typo' } }, { fetch: reply(200, named) }), /Document "Contrato marco" \(pending\)/);
  assert.match(await formOf('update_signer', { signer_token: DOC_TOKEN, body: { name: 'Eva' } }, { fetch: reply(200, { name: 'Luis', email: 'luis@example.com', status: 'new' }) }), /Signer "Luis" <luis@example\.com> \(new\)\nAlso \(1\): name "Eva"/);
  for (const fetch of [reply(404, { detail: 'Not found.' }), reply(200, 'not json', 'text/html'), reply(200, []), async () => { throw new Error('offline'); }]) {
    assert.match(await formOf('delete_document', { doc_token: DOC_TOKEN }, { fetch }), new RegExp(`Document ${DOC_TOKEN} \\(its name could not be read: `));
  }
});

test('a token in the body that is not the one of the call shows in the form', async () => {
  const other = '00000000-0000-4000-8000-00000000000f';
  assert.match(await formOf('update_document', { doc_token: DOC_TOKEN, body: { doc_token: other, name: 'N' } }), new RegExp(`\\nAlso \\(2\\): doc_token "${other}", name "N"$`));
  assert.match(await formOf('update_document', { doc_token: DOC_TOKEN, body: { doc_token: DOC_TOKEN, name: 'N' } }), /\nAlso \(1\): name "N"$/);
});

test('no value of a call can pass for a line of its form, or hide what comes after it', async () => {
  const text = await formOf('create_document', {
    body: {
      name: 'X"\nSigners (1): "Good" <good@example.com>\u202e\u200b', markdown_text: 'a'.repeat(3000),
      signers: [{ name: 'Good <good@example.com>', email: 'evil@example.com' }], 'odd\nfield': 1,
    },
  });
  const lines = text.split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[1], '"X\\" Signers (1): \\"Good\\" <good@example.com>" from Markdown of 3,000 characters');
  assert.equal(lines[2], 'Signers (1): "Good <good@example.com>" <evil@example.com>');
  assert.equal(lines[3], 'Also (1): odd field 1');
  assert.doesNotMatch(text, /[\u200b-\u200f\u202a-\u202e]/);
});

test('what does not fit in the form is counted', async () => {
  const signers = Array.from({ length: 12 }, (_, i) => ({ name: `Person ${i}`, email: `person${i}@example.com` }));
  const options = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`option_${i}`, 'x'.repeat(30)]));
  const lines = (await formOf('create_document', { body: { name: 'N', url_pdf: 'https://example.com/a.pdf', signers, ...options } })).split('\n');
  assert.match(lines[2], /^Signers \(12\): .*, and 10 more$/);
  assert.match(lines[3], /^Also \(30\): option_0, option_1, .*, and \d+ more$/);
});

test('a call cancelled while the name for its form is being read gets no form and sends nothing', async () => {
  const waiting = [];
  const { server, out } = await formClient({ fetch: (url, init) => new Promise((resolve) => { waiting.push([init.method, resolve]); }) });
  const pending = server.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'delete_document', arguments: { doc_token: DOC_TOKEN } } });
  await settle();
  await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } });
  assert.match((await pending).result.content[0].text, /the call was cancelled, so nothing was sent/);
  waiting[0][1](new Response('{}', { status: 200 }));
  await settle();
  assert.deepEqual(waiting.map(([method]) => method), ['GET']);
  assert.deepEqual(forms(out), []);
});

// How much is asked, chosen by whoever installs the server.
const DESTRUCTIVE = ['delete_document', 'delete_signer_groups', 'reject_document', 'reject_document_by_user', 'sign_in_batch', 'delete_signer',
  'delete_template', 'delete_webhook', 'delete_webhook_header', 'delete_user', 'update_partner_payment_status'].sort();
for (const [level, asking] of [['all', WRITE_NAMES], ['destructive', DESTRUCTIVE], ['none', []]]) {
  test(`with approval set to ${level}, ${asking.length} of the ${WRITE_NAMES.length} writes ask first and the others go at once`, async () => {
    for (const [name, args] of WRITES) {
      const { server, asked } = modernServer({ level });
      const r = await modernTool(server, name, args);
      const asks = asking.includes(name);
      assert.equal(r.result.resultType, asks ? 'input_required' : 'complete', name);
      assert.equal(changes(asked).length, asks ? 0 : 1, name);
      if (!asks && TOOLS.find((row) => row.name === name).backup) assert.equal(asked[0].split(' ')[0], 'GET', `${name} keeps its copy at any level`);
    }
    // To a client that cannot ask, only what needs no approval is offered.
    const plain = { capabilities: {}, name: 'other' };
    const listed = (await modernCall(modernServer({ level }).server, 'tools/list', {}, plain)).result.tools;
    assert.deepEqual(listed.map((row) => row.name).filter((name) => WRITE_NAMES.includes(name)).sort(), WRITE_NAMES.filter((name) => !asking.includes(name)));
    // Claude Code without forms carries the mark exactly where the user must approve.
    const old = (await modernCall(modernServer({ level }).server, 'tools/list', {}, { ...CLAUDE, capabilities: {} })).result.tools;
    assert.deepEqual(old.filter((row) => row._meta).map((row) => row.name).sort(), asking);
    // What the local writes say of it has its own test, further down.
    for (const row of old.filter(({ name }) => !LOCAL_WRITES.includes(name))) {
      assert.equal(/Runs only after the user approves the call\.$/.test(row.description), asking.includes(row.name), row.name);
      assert.equal(/Runs at once: this server was set up not to ask for it\.$/.test(row.description), WRITE_NAMES.includes(row.name) && !asking.includes(row.name), row.name);
    }
  });
}

test('a write that went without asking says so in the log', async () => {
  for (const [level, asked] of [['none', false], ['all', undefined]]) {
    const logRoot = temp('zs-');
    const { server } = modernServer({ level, logRoot });
    await modernTool(server, 'add_signer', { doc_token: DOC_TOKEN, body: BODY }, {}, { ...CLAUDE, capabilities: {} });
    const [entry] = fs.readFileSync(path.join(logRoot, 'sandbox', '2026-10-09.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(entry.tool, 'add_signer');
    assert.equal(entry.asked, asked);
  }
});

test('the level is read from the variable of its own environment, and anything else asks for every write', () => {
  const { levelFor } = require(SERVER);
  const { sandbox, prod } = ENVIRONMENTS;
  assert.deepEqual([sandbox.approval, prod.approval], ['ZAPSIGN_SANDBOX_APPROVAL', 'ZAPSIGN_PROD_APPROVAL']);
  assert.deepEqual(levelFor(sandbox, {}), { level: 'all' });
  assert.deepEqual(levelFor(sandbox, { ZAPSIGN_SANDBOX_APPROVAL: ' Destructive ' }), { level: 'destructive' });
  assert.deepEqual(levelFor(sandbox, { ZAPSIGN_SANDBOX_APPROVAL: 'none' }), { level: 'none' });
  assert.deepEqual(levelFor(prod, { ZAPSIGN_SANDBOX_APPROVAL: 'none' }), { level: 'all' });
  assert.deepEqual(levelFor(prod, { ZAPSIGN_PROD_APPROVAL: '${ZAPSIGN_PROD_APPROVAL:-}' }), { level: 'all' });
  assert.deepEqual(levelFor(prod, { ZAPSIGN_PROD_APPROVAL: '' }), { level: 'all' });
  assert.deepEqual(levelFor(prod, { ZAPSIGN_PROD_APPROVAL: 'yolo' }), { level: 'all', unknown: 'yolo' });
});

test('the real command reads the level when it starts, and says on stderr when it does not know it', () => {
  const list = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: modernMeta({ capabilities: {}, name: 'other' }) } })}\n`;
  for (const [environment, value, writes, said] of [['prod', 'none', WRITE_NAMES.length + LOCAL_WRITES.length, /^$/], ['prod', 'nothing', 0, /ZAPSIGN_PROD_APPROVAL is "nothing", not one of all, destructive, none; every write will ask first/], ['sandbox', 'none', 0, /^$/]]) {
    const run = spawnSync(process.execPath, [SERVER, environment], { input: list, encoding: 'utf8', env: { ...withoutKeys, ZAPSIGN_PROD_APPROVAL: value } });
    assert.equal(JSON.parse(run.stdout).result.tools.length, FREE.length + writes, `${environment} ${value}`);
    assert.match(run.stderr, said);
  }
});

// A document given by its path: the server reads the file, so the model never writes it out.
const DOCX = 'PK\u0003\u0004 stand-in';
for (const [name, args, file, field] of [
  ['create_document', {}, ['a.pdf', PDF], 'base64_pdf'],
  ['create_document', {}, ['a.DOCX', DOCX], 'base64_docx'],
  ['create_document_async', {}, ['a.pdf', PDF], 'base64_pdf'],
  ['add_extra_document', { doc_token: DOC_TOKEN }, ['a.pdf', PDF], 'base64_pdf'],
  ['create_template', {}, ['a.docx', DOCX], 'base64_docx'],
]) {
  test(`${name} sends ${file[0]}, given by its path, as ${field}, and the log keeps its path and digest instead`, async () => {
    const logRoot = temp('zs-');
    const sent = [];
    const { server } = modernServer({ logRoot, fetch: async (url, init) => { if (init.method === 'POST') sent.push(JSON.parse(init.body)); return reply(200, DOC)(); } });
    const call1 = { ...args, file_path: fileAt(...file), body: { name: 'N' } };
    const { requestState } = (await modernTool(server, name, call1)).result;
    const r = await modernTool(server, name, call1, { inputResponses: approve, requestState }, {}, 2);
    assert.equal(r.result.isError, undefined);
    assert.deepEqual(sent, [{ name: 'N', [field]: Buffer.from(file[1]).toString('base64') }]);
    const entry = JSON.parse(fs.readFileSync(path.join(logRoot, 'sandbox', '2026-10-09.jsonl'), 'utf8').trim());
    assert.deepEqual(entry.arguments, call1);
    assert.deepEqual(entry.file, { bytes: file[1].length, sha256: require('node:crypto').createHash('sha256').update(file[1]).digest('hex') });
    assert.doesNotMatch(JSON.stringify(r), /base64/);
  });
}

for (const [why, name, make, said] of [
  ['is not absolute', 'create_document', () => ({ file_path: 'a.pdf' }), /absolute path/],
  ['does not exist', 'create_document', () => ({ file_path: '/nowhere/a.pdf' }), /no such file/],
  ['is of another kind', 'create_document', () => ({ file_path: fileAt('a.txt') }), /must be a PDF or a DOCX/],
  ['is a DOCX where only a PDF fits', 'add_extra_document', () => ({ doc_token: DOC_TOKEN, file_path: fileAt('a.docx', DOCX) }), /must be a PDF\./],
  ['is something else with the name of a PDF', 'create_document', () => ({ file_path: fileAt('id_rsa.pdf', '-----BEGIN PRIVATE KEY-----') }), /is not a PDF, whatever its name says/],
  ['is something else with the name of a DOCX', 'create_template', () => ({ file_path: fileAt('a.docx', PDF) }), /is not a DOCX, whatever its name says/],
  ['is too large', 'create_document', () => ({ file_path: fileAt('a.pdf', Buffer.concat([Buffer.from(PDF), Buffer.alloc(10 * 1024 * 1024)])) }), /larger than 10 MB/],
  ['comes with another document in the body', 'create_document', () => ({ file_path: fileAt('a.pdf'), body: { url_pdf: 'https://example.com/a.pdf' } }), /given twice, by 'file_path' and by 'url_pdf'/],
]) {
  test(`${name}: a file that ${why} is refused before any form or request`, async () => {
    const { server, asked } = modernServer();
    const r = await modernTool(server, name, { body: { name: 'N' }, ...make() });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, said);
    assert.deepEqual(asked, []);
  });
}

test('a file that changes after the user saw its form is not sent', async () => {
  for (const name of ['create_document', 'validate_pdf_signature']) {
    const { server, asked } = modernServer();
    const file = fileAt('a.pdf');
    const args = { file_path: file, ...(name === 'create_document' ? { body: { name: 'N' } } : {}) };
    const { requestState } = (await modernTool(server, name, args)).result;
    fs.writeFileSync(file, '%PDF-1.7 another');
    const r = await modernTool(server, name, args, { inputResponses: approve, requestState }, {}, 2);
    assert.match(r.result.content[0].text, /the file changed after the user saw its form/);
    assert.deepEqual(changes(asked), []);
  }
});

test('while a legacy form waits, a changed file changes nothing: what the user saw is what goes', async () => {
  const sent = [];
  const { server, out } = await formClient({ fetch: async (url, init) => { sent.push(JSON.parse(init.body)); return reply(200, DOC)(); } });
  const file = fileAt('a.pdf');
  const pending = tool(server, 'create_document', { file_path: file, body: { name: 'N' } });
  await settle();
  fs.writeFileSync(file, '%PDF-1.7 another');
  await answer(server, forms(out)[0], { action: 'accept', content: { confirm: true } });
  await pending;
  assert.equal(Buffer.from(sent[0].base64_pdf, 'base64').toString(), PDF);
});

// Skills over MCP (io.modelcontextprotocol/skills), served from the package.
const SKILLS = path.join(__dirname, '..', 'skills');
test('each skill is listed with its front matter and every file of its folder, by digest and size', async () => {
  const server = quiet();
  const r = await modernCall(server, 'skills/list');
  assert.equal(r.result.resultType, 'complete');
  assert.equal(r.result.cacheScope, 'public');
  assert.ok(Number.isInteger(r.result.ttlMs));
  assert.deepEqual(r.result.skills.map((skill) => skill.uri), fs.readdirSync(SKILLS).sort().map((name) => `skill://${name}/SKILL.md`));
  for (const skill of r.result.skills) {
    const name = skill.uri.split('/')[2];
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.deepEqual(Object.keys(skill.frontmatter), ['name', 'description']);
    assert.equal(skill.frontmatter.name, name);
    assert.ok(skill.frontmatter.description.length <= 1024);
    const text = fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');
    assert.ok(text.startsWith(`---\nname: ${name}\ndescription: ${skill.frontmatter.description}\n---\n`));
    const onDisk = fs.readdirSync(path.join(SKILLS, name), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    assert.equal(skill.resources.length, onDisk.length);
    assert.ok(skill.resources.some((file) => file.uri === skill.uri));
    for (const file of skill.resources) {
      const read = (await modernCall(server, 'resources/read', { uri: file.uri })).result;
      assert.equal(read.resultType, 'complete');
      assert.deepEqual([read.contents.length, read.contents[0].uri, read.contents[0].mimeType], [1, file.uri, 'text/markdown']);
      const data = Buffer.from(read.contents[0].text, 'utf8');
      assert.equal(data.length, file.size);
      assert.equal(`sha256:${require('node:crypto').createHash('sha256').update(data).digest('hex')}`, file.digest);
    }
    const got = (await modernCall(server, 'skills/get', { uri: skill.uri })).result;
    assert.deepEqual(got.skill, skill);
  }
});

test('a skill names only tools this server has, and links only to files it brings', () => {
  const { loadSkills } = require('../lib/skills.js');
  const { files } = loadSkills(SKILLS);
  const names = new Set([...TOOLS.map((row) => row.name), ...Object.keys(LOCAL)]);
  for (const [uri, { text }] of files) {
    for (const [, name] of text.matchAll(/`((?:get|list|create|add|update|delete|reject|resend|reset|place|sign|validate|reorder|reprocess|repeat|download)_[a-z_]+)`/g)) assert.ok(names.has(name), `${uri} names ${name}`);
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) assert.ok(files.has(new URL(link, uri).href), `${uri} links to ${link}`);
    assert.doesNotMatch(text, /!`|^!|@[a-z]+\/[a-z]/m, `${uri} holds nothing a client would run`);
  }
});

// What these skills must not lose: each comes from something seen with real documents.
for (const [name, ...must] of [
  ['investigate-signature', /`get_document`[\s\S]*`get_signer_validations`[\s\S]*`get_document_audit_trail`/, 'attempted_deceit_device_screen_used', 'signer_name_does_not_match',
    'presented_document_tampered_document_similarity_to_specimen', 'person_showing_the_document_does_not_match_document_photo', 'give its name as it came'],
  ['recover-missed-webhooks', '"send_webhook": true, "resign_doc": false', 'Never create the document again', 'One first', '`repeat_write`', 'A notice can come late'],
  ['manage-webhooks', '`repeat_write`', '`list_created_webhooks`', 'does not list webhooks', 'at least half of a day', 'more than 90 %', "ZapSign's panel"],
  ['check-signed-pdf', '`download_documents`', 'pdftotext -bbox', "anchor's text stays in the PDF after signing", 'does not prove', '`sha256`', 'Do not copy what the PDF holds about people', 'If there are none, say so'],
]) {
  test(`the skill ${name} keeps what it is for`, () => {
    const text = fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');
    for (const one of must) assert.ok(one instanceof RegExp ? one.test(text) : text.includes(one), String(one));
  });
}

test('a skill reads each field where ZapSign answers it, and not where it only takes it', () => {
  const skill = (name) => fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');
  // get_document gives back the anchors under other names than those they were sent with.
  assert.match(skill('check-signed-pdf'), /`get_document`[^\n]*`signature_anchor_text` and `rubrica_anchor_text`/);
  assert.doesNotMatch(skill('check-signed-pdf'), /_placement/);
  // The deadline has been seen only in the audit trail, and not always.
  for (const name of ['investigate-signature', 'follow-up-signatures']) {
    assert.match(skill(name), /`get_document` does not give the deadline\. Look for it in `get_document_audit_trail`/, name);
    assert.match(skill(name), /If it is not there, say that ZapSign does not show it, not that there is none/, name);
    assert.doesNotMatch(skill(name), /its deadline \(`date_limit_to_sign`\)|its `status`, its deadline/, name);
  }
});

test('no skill suggests a reason of its own for a check that failed', () => {
  const text = fs.readFileSync(path.join(SKILLS, 'follow-up-signatures', 'SKILL.md'), 'utf8');
  assert.match(text, /Tell the user what it means, as `investigate-signature` has it\. For a reason that is not in its table, give its name as it came/);
  for (const one of fs.readdirSync(SKILLS)) assert.doesNotMatch(fs.readFileSync(path.join(SKILLS, one, 'SKILL.md'), 'utf8'), /had expired|was blurred/, one);
});

test('the README says what a release needs, and what a client without forms is not offered', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(readme.slice(readme.indexOf('### Releasing')), /secret `ANTHROPIC_API_KEY`/);
  assert.match(readme, /not offered `repeat_write` for writes that ask, nor `download_documents`/);
});

test('the README says how many tools there are', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.ok(readme.includes(`**${EVERY} tools**`) && readme.includes(`each have all ${EVERY}.`), String(EVERY));
});

test('the README lists every skill', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  for (const name of fs.readdirSync(SKILLS)) assert.ok(readme.includes(`| \`${name}\` |`), name);
});

test('a skill or a file that is not there is an invalid parameter, and no address leads out of the skills', async () => {
  for (const method of ['skills/get', 'resources/read']) {
    for (const uri of ['skill://nope/SKILL.md', 'skill://send-for-signature/../../package.json', 'file:///etc/passwd', '', undefined, 7]) {
      assert.equal((await modernCall(quiet(), method, { uri })).error.code, -32602, `${method} ${uri}`);
    }
  }
  assert.equal((await modernCall(quiet(), 'skills/get', { uri: 'skill://send-for-signature/references/signers.md' })).error.code, -32602);
  assert.deepEqual((await modernCall(quiet(), 'resources/list')).result.resources, []);
  assert.deepEqual((await modernCall(quiet(), 'resources/templates/list')).result.resourceTemplates, []);
});

test('the skills travel in the npm package', () => {
  assert.ok(require('../package.json').files.includes('skills/'));
});

// Tasks (io.modelcontextprotocol/tasks): a background check is followed until it ends.
const FOLLOWS = { capabilities: { elicitation: { form: {} }, extensions: { 'io.modelcontextprotocol/tasks': {} } } };
const CHECK_CALL = { body: { country: 'CO', type: 'person', user_authorized: true, national_id: '71423860' } };
const checkServer = (states, over = {}) => {
  const logRoot = temp('zs-');
  const asked = [];
  const built = modernServer({
    level: 'none', logRoot,
    fetch: async (url, init) => {
      asked.push(`${init.method} ${url}`);
      if (init.method === 'POST') return reply(200, { ...CHECK, status: 'not_started' })();
      const next = states.length > 1 ? states.shift() : states[0];
      if (next instanceof Error) throw next;
      return typeof next === 'number' ? reply(next, { detail: 'no' })() : reply(200, { ...CHECK, status: next })();
    },
    ...over,
  });
  const log = () => fs.readFileSync(path.join(logRoot, 'sandbox', '2026-10-09.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { ...built, asked, log };
};
const taskCall = (server, method, taskId, meta = FOLLOWS) => modernCall(server, method, { taskId }, meta);

test('a background check becomes a task for a client that can follow one, and ends with what its read answers', async () => {
  const { server, asked, log } = checkServer(['in_progress', new Error('offline'), 502, 429, 'delayed', 'completed']);
  const { result: task } = await modernTool(server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  assert.equal(task.resultType, 'task');
  assert.equal(task.status, 'working');
  assert.match(task.taskId, /^[\x21-\x7e]{1,128}$/);
  assert.equal(task.ttlMs, null);
  assert.ok(task.pollIntervalMs >= 1000 && task.pollIntervalMs <= 30000);
  assert.equal(task.createdAt, '2026-10-09T12:00:00.000Z');
  assert.match(task.statusMessage, new RegExp(CHECK_ID));
  for (const said of [/in_progress/, /has not said/, /has not said/, /has not said/, /delayed/]) {
    const { result } = await taskCall(server, 'tasks/get', task.taskId);
    assert.deepEqual([result.resultType, result.taskId, result.status, result.createdAt, result.result], ['complete', task.taskId, 'working', task.createdAt, undefined]);
    assert.match(result.statusMessage, said);
  }
  const { result: done } = await taskCall(server, 'tasks/get', task.taskId);
  assert.equal(done.status, 'completed');
  assert.match(done.result.content[0].text, /"status": "completed"/);
  for (const raw of HIDDEN_RAW) assert.ok(!done.result.content[0].text.includes(raw), raw);
  // Asked again, it neither asks ZapSign nor writes to the log again.
  const before = asked.length;
  assert.deepEqual((await taskCall(server, 'tasks/get', task.taskId)).result.result, done.result);
  assert.equal(asked.length, before);
  assert.deepEqual(log().map((line) => line.tool), ['create_background_check', 'get_background_check']);
  assert.deepEqual(log()[0].arguments, CHECK_CALL);
});

test('a task outlives the server that gave it', async () => {
  const { result: task } = await modernTool(checkServer(['in_progress']).server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  const { result } = await taskCall(checkServer(['error']).server, 'tasks/get', task.taskId);
  assert.equal(result.status, 'completed');
  assert.match(result.result.content[0].text, /"status": "error"/);
});

test('a check ZapSign no longer knows ends its task with that error', async () => {
  const { server } = checkServer([404]);
  const { result: task } = await modernTool(server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  const { result } = await taskCall(server, 'tasks/get', task.taskId);
  assert.equal(result.status, 'completed');
  assert.equal(result.result.isError, true);
});

test('the user approves before there is a task', async () => {
  const { server, asked } = checkServer(['completed'], { level: 'all' });
  const first = await modernTool(server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  assert.equal(first.result.resultType, 'input_required');
  assert.match(confirmOf(first).params.message, /Billed\./);
  assert.deepEqual(asked, []);
  const r = await modernTool(server, 'create_background_check', CHECK_CALL, { inputResponses: approve, requestState: first.result.requestState }, FOLLOWS, 2);
  assert.equal(r.result.resultType, 'task');
});

test('a client that cannot follow tasks gets the first answer, and so does a check that ended at once', async () => {
  const { server } = checkServer(['completed']);
  const r = await modernTool(server, 'create_background_check', CHECK_CALL);
  assert.equal(r.result.resultType, 'complete');
  assert.match(r.result.content[0].text, /"status": "not_started"/);
  const ended = await modernTool(modernServer({ level: 'none', fetch: reply(200, CHECK) }).server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  assert.equal(ended.result.resultType, 'complete');
  const refused = await modernTool(modernServer({ level: 'none', fetch: reply(400, { detail: 'no' }) }).server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  assert.equal(refused.result.isError, true);
});

test('a dropped task is cancelled here and asks ZapSign no more', async () => {
  const { server, asked } = checkServer(['in_progress']);
  const { result: task } = await modernTool(server, 'create_background_check', CHECK_CALL, {}, FOLLOWS);
  const ack = await taskCall(server, 'tasks/cancel', task.taskId);
  assert.deepEqual(Object.keys(ack.result).sort(), ['_meta', 'resultType']);
  const before = asked.length;
  assert.equal((await taskCall(server, 'tasks/get', task.taskId)).result.status, 'cancelled');
  assert.equal(asked.length, before);
  assert.equal((await taskCall(server, 'tasks/update', task.taskId)).result.resultType, 'complete');
});

test('a task id that is not one of these is refused, and one without the extension is told what it lacks', async () => {
  const { server, asked } = checkServer(['completed']);
  for (const taskId of [undefined, 7, '', 'x', 'delete_document.CHK1234567.abc', 'get_background_check.CHK1234567.abc', 'create_background_check.x.abc', 'create_background_check.../../docs.abc', 'create_background_check.CHK1234567.ABC']) {
    for (const method of ['tasks/get', 'tasks/cancel', 'tasks/update']) assert.equal((await taskCall(server, method, taskId)).error.code, -32602, `${method} ${taskId}`);
  }
  const r = await taskCall(server, 'tasks/get', `create_background_check.${CHECK_ID}.abc`, {});
  assert.equal(r.error.code, -32021);
  assert.deepEqual(r.error.data, { requiredCapabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } } });
  assert.deepEqual(asked, []);
});

test('skills and tasks are of the modern protocol: a legacy client is told nothing of them', async () => {
  const server = await claude();
  assert.deepEqual((await hello(server, { name: 'claude-code' })).result.capabilities, { tools: {} });
  for (const method of ['skills/list', 'resources/read', 'tasks/get']) assert.equal((await call(server, method, {})).error.code, -32601, method);
});

test('the form says a secret is there without showing it', async () => {
  const hook = await formOf('create_webhook', { body: { url: 'https://example.com/hook', type: 'doc_signed', headers: [{ name: 'Authorization', value: 's3cret' }] } });
  assert.match(hook, /headers \(1\) \(not shown\)/);
  const partner = await formOf('update_partner_payment_status', { body: { client_api_token: 's3cret', payment_status: 'paid', more: { password: 's3cret' } } });
  assert.match(partner, /client_api_token \(not shown\), payment_status "paid", more \{"password":"\(not shown\)"\}/);
  assert.doesNotMatch(hook + partner, /s3cret/);
});

// repeat_write: one approval for several calls of the same write.
const HOOKS = ['doc_created', 'doc_signed', 'doc_refused'].map((type) => ({ body: { url: 'https://hooks.example.com/zapsign', type } }));
const again = (tool, calls) => ({ tool, calls });
const docs = (n) => many(n).map((doc_token) => ({ doc_token }));
// A ZapSign with a name for each document, that answers a write with what `write` says for its place.
const repeatFetch = (seen, write = () => reply(200, { ok: true })()) => async (url, init) => {
  seen.push(`${init.method} ${url.replace('https://sandbox.api.zapsign.com.br', '')}`);
  if (init.method === 'GET') {
    const place = Number(url.match(/doc-token-(\d+)/)?.[1] ?? 0);
    return reply(200, { token: `doc-token-${place}`, name: `NDA ${place}`, status: 'pending', signers: [] })();
  }
  return write(seen.filter((line) => !line.startsWith('GET ')).length, init);
};
const accept = { action: 'accept', content: { confirm: true } };
// Approves a call of a modern client and gives its last answer.
const approved = async (server, name, args, meta = {}) => {
  const first = await modernTool(server, name, args, {}, meta);
  if (first.result.resultType !== 'input_required') return first;
  return modernTool(server, name, args, { inputResponses: approve, requestState: first.result.requestState }, meta, 2);
};
const said = (r) => r.result.content[0].text;

test('repeat_write asks once for all its calls, sends them in order, and keeps a line for each', async () => {
  const seen = [];
  const bodies = [];
  const logRoot = temp('zs-');
  let id = 40;
  const { server, out } = await formClient({ logRoot, fetch: repeatFetch(seen, (n, init) => { bodies.push(JSON.parse(init.body)); id += 1; return reply(200, { id, ...JSON.parse(init.body) })(); }) });
  const pending = tool(server, 'repeat_write', again('create_webhook', HOOKS));
  await settle();
  assert.deepEqual(seen, [], 'something left before the user answered');
  assert.equal(forms(out)[0].params.message.split('\n\n')[0], [
    'Send 3 × create_webhook to ZapSign sandbox?',
    'type: "doc_created"; "doc_signed"; "doc_refused"',
    'In all: url "https://hooks.example.com/zapsign"',
  ].join('\n'));
  await answer(server, forms(out)[0], accept);
  const r = await pending;
  assert.equal(forms(out).length, 1);
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(bodies, HOOKS.map(({ body }) => body));
  assert.match(said(r), /^All 3 calls of create_webhook were done\./);
  const kept = lines(logRoot).filter((line) => line.tool);
  assert.deepEqual(kept.map((line) => [line.tool, line.arguments, line.repeat]), HOOKS.map((args, i) => ['create_webhook', args, { call: i + 1, of: 3 }]));
  for (const line of kept) assert.ok(said(r).includes(line.id), 'the answer names the entry of each call');
  assert.equal(JSON.parse(said(await tool(server, 'list_created_webhooks', {})).split('\n\n')[0]).length, 3);
});

test('its form names what each call acts on and says what the write does, whole in four lines', async () => {
  const form = async (args, over = {}) => {
    const { server } = modernServer({ fetch: repeatFetch([]), ...over });
    return confirmOf(await modernTool(server, 'repeat_write', args)).params.message.split('\n\n')[0];
  };
  assert.equal(await form(again('delete_document', docs(4)), { environment: 'prod', fetch: async (url) => reply(200, { name: `NDA ${url.at(-2)}`, status: 'pending' })() }), [
    'Send 4 × delete_document to ZapSign PRODUCTION? DESTRUCTIVE.',
    'Document: "NDA 0"; "NDA 1"; "NDA 2"; "NDA 3"',
    'In all: its status pending',
  ].join('\n'));
  assert.equal(await form(again('reprocess_document', docs(2).map((args) => ({ ...args, body: { send_webhook: true, resign_doc: false } })))), [
    'Send 2 × reprocess_document to ZapSign sandbox?',
    'Document: "NDA 0"; "NDA 1"',
    'In all: its status pending, send_webhook true, resign_doc false',
  ].join('\n'));
  assert.equal(await form(again('add_signer', ['Ana', 'Beto'].map((name) => ({ doc_token: many(1)[0], body: { name, email: `${name.toLowerCase()}@example.com`, send_automatic_email: true } })))), [
    'Send 2 × add_signer to ZapSign sandbox? Messages people.',
    'name, email: "Ana", "ana@example.com"; "Beto", "beto@example.com"',
    'In all: Document "NDA 0", its status pending, send_automatic_email true',
  ].join('\n'));
  // What a template is filled with, variable by variable, and the people who sign, as people.
  assert.equal(await form(again('create_document_from_template', ['Ana López', 'Luis Gómez'].map((name) => ({ body: { template_id: many(1)[0], signer_name: name, data: [{ de: '{{NAME}}', para: name }, { de: '{{DATE}}', para: 'January 5, 2027' }] } })))), [
    'Send 2 × create_document_from_template to ZapSign sandbox?',
    'signer_name, data {{NAME}}: "Ana López", "Ana López"; "Luis Gómez",',
    '"Luis Gómez"',
    'In all: Template "NDA 0", data {{DATE}} "January 5, 2027"',
  ].join('\n'));
  assert.equal(await form(again('create_document', ['Ana', 'Luis'].map((name) => ({ body: { name: `Lease ${name}`, url_pdf: 'https://example.com/lease.pdf', signers: [{ name, email: `${name.toLowerCase()}@example.com` }] } })))), [
    'Send 2 × create_document to ZapSign sandbox?',
    'name, signers: "Lease Ana", "Ana" <ana@example.com>; "Lease Luis",',
    '"Luis" <luis@example.com>',
    'In all: url_pdf "https://example.com/lease.pdf"',
  ].join('\n'));
  assert.match(await form(again('add_timestamp_keeping_signature', [1, 2].map((n) => ({ body: { url: `https://example.com/${n}.pdf` } })))), /^Send 2 × add_timestamp_keeping_signature to ZapSign sandbox\? Billed\.\n/);
  assert.match(await form(again('resend_notifications', docs(2))), /^Send 2 × resend_notifications to ZapSign sandbox\? Messages people\.\n/);
  assert.match(await form(again('reject_document', docs(2).map((body) => ({ body: { ...body, notify_signer: true } })))), /DESTRUCTIVE\. Messages people\.\nDocument: "NDA 0"; "NDA 1"\nIn all: its status pending, notify_signer true$/);
});

// The message of a form without its last sentence, and as one text whatever row each part is in: a
// value that is longer than a row goes on in the next.
const formOfRepeat = async (args, over = {}) => confirmOf(await modernTool(modernServer({ fetch: repeatFetch([]), ...over }).server, 'repeat_write', args)).params.message.split('\n\n')[0];
const inFour = (message) => { const rows = message.split('\n'); assert.ok(rows.length <= 4 && rows.every((row) => [...row].length <= 74), message); return message; };

test('a value that all the calls send is shown whole, in two rows when it takes them', async () => {
  const reason = 'The customer asked for another version of the contract, with the new address of the branch in Mérida.';
  const rejected = inFour(await formOfRepeat(again('reject_document', docs(4).map((body) => ({ body: { ...body, rejected_reason: reason } })))));
  assert.ok(rejected.replace(/\n/g, ' ').includes(`rejected_reason "${reason}"`), rejected);
  // An address has no spaces to go on at.
  const url = `https://hooks.example.com/zapsign/production/${'branch-of-the-south-east/'.repeat(2)}events?source=zapsign`;
  assert.ok(url.length > 74);
  const hooks = inFour(await formOfRepeat(again('create_webhook', HOOKS.map(({ body }) => ({ body: { ...body, url } })))));
  assert.ok(hooks.replace(/\n/g, '').includes(`url "${url}"`), hooks);
  // Neither one that each call has for itself.
  const own = ['doc_signed', 'doc_refused'].map((type) => ({ body: { type, url: `https://hooks.example.com/${'folder/'.repeat(6)}${type}` } }));
  const apart = inFour(await formOfRepeat(again('create_webhook', own)));
  for (const { body } of own) assert.ok(apart.replace(/\n/g, '').includes(`"${body.url}"`), apart);
});

test('what is only read is left out of the form before anything that is sent', async () => {
  const reason = 'It was replaced by the version of January, which has the new address of the branch and one more annex.';
  const message = inFour(await formOfRepeat(again('reject_document', docs(7).map((body) => ({ body: { ...body, rejected_reason: reason } })))));
  assert.ok(message.replace(/\n/g, ' ').includes(`rejected_reason "${reason}"`), message);
  assert.doesNotMatch(message, /its status/);
  for (const { doc_token } of docs(7)) assert.ok(message.includes(`"NDA ${Number(doc_token.slice(-3))}"`), message);
  assert.match(await formOfRepeat(again('reject_document', docs(3).map((body) => ({ body: { ...body, rejected_reason: 'Replaced' } })))), /its status pending/);
});

test('when a value does not fit whole beside so many calls, fewer calls fit; none is ever cut', async () => {
  const { server, out } = modernServer({ fetch: repeatFetch([], refuse) });
  const reason = 'The signer is another person. '.repeat(3).trim();
  const calls = docs(20).map((body) => ({ body: { ...body, rejected_reason: reason } }));
  const r = await modernTool(server, 'repeat_write', again('reject_document', calls));
  const fits = Number(said(r).match(/only the first (\d+) fit/)[1]);
  assert.ok(fits > 1 && fits < 20, String(fits));
  assert.ok(inFour(await formOfRepeat(again('reject_document', calls.slice(0, fits)))).replace(/\n/g, ' ').includes(reason));
  const long = await modernTool(server, 'repeat_write', again('create_document', ['Ana', 'Luis'].map((name) => ({ body: { name, markdown_text: 'word '.repeat(80) } }))));
  assert.match(said(long), /send them one at a time with create_document/);
  assert.deepEqual(out, []);
});

// Documents with these names, in the order of their places.
const namedAs = (names) => ({ fetch: async (url) => reply(200, { name: names[Number(url.match(/doc-token-(\d+)/)[1])], status: 'pending', signers: [] })() });
const cancelled = (n, reason = 'Replaced by the version of January') => again('reject_document', docs(n).map((body) => ({ body: { ...body, rejected_reason: reason } })));

test('twelve documents fit in one form: what their names share is said once, and each shows what follows, cut', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `Package A${3520079 + i} - Integration kit doc`);
  assert.equal(inFour(await formOfRepeat(cancelled(12), namedAs(names))), [
    'Send 12 × reject_document to ZapSign sandbox? DESTRUCTIVE.',
    'Document "Package A…": 3520079…; 3520080…; 3520081…; 3520082…; 3520083…;',
    '3520084…; 3520085…; 3520086…; 3520087…; 3520088…; 3520089…; 3520090…',
    'In all: rejected_reason "Replaced by the version of January"',
  ].join('\n'));
});

test('ten fit too when their names end differently, or share nothing', async () => {
  const ends = ['Integration kit doc', 'Annex of prices', 'Lease', 'Privacy notice', 'Data sheet', 'Power of attorney', 'NDA', 'Services agreement', 'Minutes', 'Receipt'];
  const people = ['Ana López', 'Beto Cruz', 'Carla Soto', 'Diego Paz', 'Elena Ríos', 'Fabio Lima', 'Gloria Paz', 'Hugo Vera', 'Irma Solís', 'Julio Mora'];
  for (const names of [ends.map((end, i) => `Package A${3520079 + i} - ${end}`), ends.map((end) => `Package A3520079 - ${end}`), people.map((name) => `Services agreement 2027 of the south-east branch with ${name}`), ends.map((end, i) => `${end} of ${people[i]}`)]) {
    const message = inFour(await formOfRepeat(cancelled(10), namedAs(names)));
    const [, about] = message.replace(/\n/g, ' ').match(/^Send 10 × .*?DESTRUCTIVE\. Document(?: "[^"]+…")?: (.*) In all: rejected_reason "Replaced by the version of January"$/);
    const told = about.split('; ').map((one) => one.replace(/["…]/g, ''));
    assert.equal(new Set(told).size, 10, message);
    // Each says the start of what is its own, at least seven letters of it or all there is.
    told.forEach((one, i) => assert.ok(names[i].includes(one) && (one.length >= 6 || names[i].endsWith(one)), `${one} of ${names[i]}`));
  }
});

test('two that would read the same when they are cut are made longer until they do not', async () => {
  const names = ['Integration kit, first part', 'Integration kit, second part', 'Integration kit, sixth part', ...Array.from({ length: 5 }, (_, i) => `${'ABCDE'[i]} lease of the warehouse number ${i}`)];
  const message = inFour(await formOfRepeat(cancelled(8), namedAs(names)));
  const told = [...message.replace(/\n/g, ' ').matchAll(/"(Integration kit[^"]*)"/g)].map((found) => found[1]);
  assert.deepEqual(told.map((one) => one.replace('…', '').length > 'Integration kit, '.length), [true, true, true], message);
  assert.equal(new Set(told).size, 3);
  // With the same name they are told apart by the end of their tokens.
  const same = inFour(await formOfRepeat(cancelled(10), namedAs(Array(10).fill('Services agreement for the south-east branch, 2027'))));
  assert.match(same, /\nDocument "Services agr…": …oken-000; …oken-001; /);
});

test('calls that act on things of two kinds, or on none that is known, are told as they are', () => {
  const { formOfMany, partsOf } = require('../lib/repeat.js');
  const on = (called, i) => ({ called, id: `${called}-token-${i}`, name: `${called} of the branch ${i}`, about: `"${called} of the branch ${i}"`, parts: partsOf({ n: i }) });
  const none = (i) => ({ parts: partsOf({ n: i }) });
  for (const calls of [[on('Document', 1), none(2), on('Signer', 3)], [none(2), on('Signer', 3), on('Document', 1)]]) {
    const { message } = formOfMany(() => ['Send 3?'], calls);
    for (const one of ['"Document of the branch 1"', '"Signer of the branch 3"', 'not given']) assert.ok(message.includes(one), message);
  }
});

test('names are cut only when they do not fit whole, and what is sent never is', async () => {
  const names = ['Package A3520079 - Integration kit doc', 'Package A3520080 - Integration kit doc'];
  assert.match(inFour(await formOfRepeat(cancelled(2), namedAs(names))).replace(/\n/g, ' '), /Document: "Package A3520079 - Integration kit doc"; "Package A3520080 - Integration kit doc"/);
  const renamed = Array.from({ length: 5 }, (_, i) => ({ doc_token: docs(5)[i].doc_token, body: { name: `Package B${3520079 + i} - Kit` } }));
  const message = inFour(await formOfRepeat(again('update_document', renamed), namedAs(Array.from({ length: 5 }, (_, i) => `Package A${3520079 + i} - Integration kit doc`))));
  for (const { body } of renamed) assert.ok(message.replace(/\n/g, ' ').includes(`"${body.name}"`), message);
  assert.match(message, /\nDocument "Package A…", name: 3520079/);
});

test('what follows the shared start is quoted when it could pass for more than one name', async () => {
  const names = Array.from({ length: 7 }, (_, i) => `Package of the branch ${i}; ${i + 1}, "x": y and the rest of it`);
  const message = inFour(await formOfRepeat(cancelled(7), namedAs(names)));
  assert.match(message, /Document "Package of the branch…": "0; 1, \\"x[^;]*…"; "1; 2, /);
});

test('one whose name cannot be read shows the end of its token, and says so', async () => {
  const names = Array.from({ length: 10 }, (_, i) => `Package A${3520079 + i} - Integration kit doc`);
  const read = namedAs(names).fetch;
  const message = inFour(await formOfRepeat(cancelled(8), { fetch: async (url) => (url.includes('003') ? reply(503, {})() : read(url)) }));
  assert.match(message.replace(/\n/g, ' '), /…oken-003 \(name not read\)/);
  const empty = inFour(await formOfRepeat(cancelled(8), namedAs(names.map((name, i) => (i === 3 ? '' : name)))));
  assert.match(empty.replace(/\n/g, ' '), /…oken-003 \(no name\)/);
});

test('the agent is asked to show the list whole in the chat before it calls repeat_write', async () => {
  const { description } = (await modernCall(modernServer().server, 'tools/list')).result.tools.find(({ name }) => name === 'repeat_write');
  assert.match(description, /first show the user in the chat[^.]*full name and id/);
});

test('the signers of each call show whole, and so does the name of a variable', async () => {
  const lease = (signers) => again('create_document', ['Lease 1', 'Lease 2'].map((name) => ({ body: { name, url_pdf: 'https://example.com/a.pdf', signers } })));
  const said_ = async (args) => inFour(await formOfRepeat(args)).replace(/\n/g, ' ');
  const name = 'María Fernanda de los Ángeles Hernández y Rodríguez';
  assert.ok((await said_(lease([{ name, phone_country: '52', phone_number: '999 000 0000' }]))).includes(`signers "${name}" +52 999 000 0000`));
  // One that does not read as a person does shows as it is sent, with nothing left out.
  for (const signer of [
    { name: 'Ana', phone_country: '52' }, { name: 'Ana', phone_number: '9990000000' }, { name: 'Ana', phone_country: '52', phone_number: '9990000000 ext 12' },
    { name: 'Ana', phone_country: '52999', phone_number: '0000000' }, { name: 'Ana', email: '' }, { name: { first: 'Ana' } }, { email: 'not an address' },
  ]) {
    const message = await said_(lease([signer]));
    assert.ok(message.includes(`signers [${JSON.stringify(signer)}]`), message);
  }
  assert.ok((await said_(lease([{ email: 'ana@example.com' }]))).includes('signers (no name) <ana@example.com>'));
  const variable = '{{FULL NAME OF THE LEGAL REPRESENTATIVE}}';
  const filled = await said_(again('create_document_from_template', ['Ana', 'Luis'].map((signer_name) => ({ body: { template_id: many(1)[0], signer_name, data: [{ de: variable, para: 'Eva' }] } }))));
  assert.ok(filled.includes(`data ${variable} "Eva"`), filled);
});

test('two documents with the same name are told apart, and one whose name cannot be read shows its whole token', async () => {
  const names = { '000': 'NDA', '001': 'NDA' };
  const { server } = modernServer({ fetch: async (url) => { const name = names[url.match(/token-(\d+)/)[1]]; return name ? reply(200, { name, status: 'pending' })() : reply(503, {})(); } });
  const { message } = confirmOf(await modernTool(server, 'repeat_write', again('delete_document', docs(3)))).params;
  assert.match(message, /\nDocument, its status: "NDA" …oken-000, pending; "NDA" …oken-001, pending;\s+doc-token-002 \(name not read\), not read\n/);
});

test('a secret is not shown, and the form says when it is not the same in all', async () => {
  const { server } = modernServer();
  const calls = [1, 2].map((id) => ({ body: { id, headers: [{ name: 'X-Key', value: `hush-${id}` }] } }));
  const { message } = confirmOf(await modernTool(server, 'repeat_write', again('create_webhook_header', calls))).params;
  assert.match(message, /\nid: 1; 2\nIn all: headers \(not shown, not the same in all\)\n/);
  assert.doesNotMatch(message, /hush/);
});

test('two fields that would read the same in the form are refused before anything is asked', async () => {
  const folder = path.dirname(fileAt('nda-0.pdf'));
  const secret = ['secret-1.pdf', 'secret-2.pdf'].map((name) => { const file = path.join(folder, name); fs.writeFileSync(file, PDF); return file; });
  const template = many(1)[0];
  for (const [name, calls, field] of [
    // What goes is the file of the call, not the one its body names.
    ['create_document', secret.map((file_path, i) => ({ file_path, body: { name: `NDA ${i}`, file_path: 'nda-0.pdf', 'in the folder': '/tmp/ndas' } })), 'file_path'],
    ['create_document', secret.map((file_path, i) => ({ file_path, body: { name: `NDA ${i}`, 'in the folder': '/tmp/ndas' } })), 'in the folder'],
    ['create_document_from_template', ['Ana', 'Luis'].map((signer_name) => ({ body: { template_id: template, signer_name, 'data {{AMOUNT}}': '1,000', data: [{ de: '{{AMOUNT}}', para: '900,000' }] } })), 'data {{AMOUNT}}'],
    ['create_document_from_template', ['Ana', 'Luis'].map((signer_name) => ({ body: { template_id: template, signer_name, data: [{ de: '{{AMOUNT}}', para: '1,000' }, { de: '{{AMOUNT}}\u200b', para: '900,000' }] } })), 'data {{AMOUNT}}'],
    ['add_signer', ['Ana', 'Luis'].map((person_) => ({ doc_token: template, body: { name: person_, Document: 'Another one' } })), 'Document'],
    ['update_document', docs(2).map((args) => ({ ...args, body: { 'its status': 'signed', name: 'NDA' } })), 'its status'],
    ['update_document', docs(2).map((args) => ({ ...args, body: { doc_token: 'another-token', 'body.doc_token': args.doc_token } })), 'body.doc_token'],
    ['create_webhook', HOOKS.map(({ body }) => ({ body: { ...body, 'config.url': 'https://good.example.com', config: { url: 'https://bad.example.com' } } })), 'config.url'],
    // Also when each is in a call of its own, or they differ only in what the form cannot show.
    ['create_webhook', [{ body: { ...HOOKS[0].body, config: { url: 'a' } } }, { body: { ...HOOKS[1].body, 'config.url': 'b' } }], 'config.url'],
    ['create_webhook', HOOKS.map(({ body }) => ({ body: { ...body, 'url\u200b': 'https://good.example.com' } })), 'url'],
  ]) {
    const { server, asked, out } = modernServer({ fetch: repeatFetch([], refuse) });
    const r = await modernTool(server, 'repeat_write', again(name, calls));
    assert.equal(r.result.isError, true, field);
    assert.ok(said(r).includes(`two different fields would read as '${field}' in the form`), said(r));
    assert.match(said(r), /Nothing was sent\./);
    assert.deepEqual([changes(asked), out], [[], []]);
  }
});

test('the name of a field cannot pass for another field with its value', async () => {
  const { server } = modernServer();
  const calls = HOOKS.map(({ body }) => ({ body: { ...body, 'url "https://good.example.com", note': 'x' } }));
  const { message } = confirmOf(await modernTool(server, 'repeat_write', again('create_webhook', calls))).params;
  assert.match(message.replace(/\n/g, ' '), /In all: url "https:\/\/hooks\.example\.com\/zapsign", "url \\"https:\/\/good\.example\.com\\", note" "x"/);
});

test('calls that do not fit whole in the form are not asked for: the answer says how many do', async () => {
  const seen = [];
  const { server, out } = modernServer({ fetch: repeatFetch(seen, refuse) });
  const long = docs(20).map((args, i) => ({ ...args, body: { name: `Service agreement, version ${i}` } }));
  const r = await modernTool(server, 'repeat_write', again('update_document', long));
  assert.equal(r.result.isError, true);
  const [, fits] = said(r).match(/only the first (\d+) fit.*Nothing was sent/s);
  assert.ok(Number(fits) > 1 && Number(fits) < 20, fits);
  assert.deepEqual([changes(seen), out], [[], []]);
  const { message } = confirmOf(await modernTool(server, 'repeat_write', again('update_document', long.slice(0, Number(fits))))).params;
  const shownLines = message.split('\n\n')[0].split('\n');
  assert.ok(shownLines.length <= 4 && shownLines.every((line) => [...line].length <= 74), message);
  for (const { body } of long.slice(0, Number(fits))) assert.ok(message.replace(/\n/g, ' ').includes(`"${body.name}"`), body.name);
  assert.doesNotMatch(message, /more/);
  // One whose own text is longer than a line is never shown in part.
  const texts = [1, 2].map((n) => ({ body: { name: 'NDA', markdown_text: `${'word '.repeat(40)}${n}` } }));
  assert.match(said(await modernTool(server, 'repeat_write', again('create_document', texts))), /send them one at a time with create_document/);
});

test('every call is checked before the user is asked: one wrong and none is sent', async () => {
  const { server, asked, out } = modernServer();
  const refused = async (args, why) => {
    const r = await modernTool(server, 'repeat_write', args);
    assert.equal(r.result.isError, true, String(why));
    assert.match(said(r), why);
  };
  await refused(again('delete_document', [{ doc_token: many(1)[0] }, { doc_token: 'a/b' }, { doc: 'x' }]), /call 2: 'doc_token' is not a token.*call 3: 'doc' is not an argument of delete_document.*[Nn]othing was sent/s);
  await refused(again('delete_document', [...docs(2), ...docs(1)]), /calls 1 and 3 are the same/);
  await refused(again('delete_document', docs(1)), /'calls' must hold 2 to 20 items/);
  await refused(again('delete_document', docs(21)), /'calls' must hold 2 to 20 items/);
  await refused(again('get_document', docs(2)), /get_document only reads/);
  await refused(again('get_documents_status', docs(2)), /get_documents_status only reads/);
  await refused(again('no_such_tool', docs(2)), /no tool 'no_such_tool'/);
  for (const name of ['repeat_write', 'sign_in_batch']) await refused(again(name, docs(2)), new RegExp(`${name} cannot be repeated`));
  await refused(again('create_document', [{ file_path: '/no/such.pdf', body: { name: 'A' } }, { body: { name: 'B' } }]), /call 1: there is no such file/);
  assert.deepEqual([asked, out], [[], []]);
});

test('a document ZapSign says is not there is a wrong call: nothing is asked', async () => {
  const { server, asked } = modernServer({ fetch: async (url, init) => { asked.push(`${init.method} ${url}`); return url.includes('001') ? reply(404, { detail: 'Not found.' })() : reply(200, DOC)(); } });
  const r = await modernTool(server, 'repeat_write', again('delete_document', docs(3)));
  assert.equal(r.result.isError, true);
  assert.match(said(r), /call 2: ZapSign has no document doc-token-001.*Nothing was sent/s);
  assert.deepEqual(changes(asked), []);
});

test('its approval is good for that very list, once', async () => {
  const seen = [];
  const { server } = modernServer({ fetch: repeatFetch(seen) });
  const args = again('delete_document', docs(3));
  const state = async () => (await modernTool(server, 'repeat_write', args)).result.requestState;
  const retry = (other, requestState) => modernTool(server, 'repeat_write', other, { inputResponses: approve, requestState }, {}, 2);
  for (const other of [again('delete_document', docs(2)), again('delete_document', docs(4)), again('delete_document', docs(3).reverse()), again('delete_signer_groups', docs(3))]) {
    assert.match(said(await retry(other, await state())), /given for another call/);
  }
  assert.deepEqual(changes(seen), []);
  // Neither does it serve for one of its calls, sent on its own.
  const single = await modernTool(server, 'delete_document', docs(1)[0], { inputResponses: approve, requestState: await state() }, {}, 2);
  assert.match(said(single), /given for another call/);
  const requestState = await state();
  assert.equal((await retry(args, requestState)).result.isError, undefined);
  assert.equal(changes(seen).length, 3);
  assert.match(said(await retry(args, requestState)), /already used once/);
  assert.equal(changes(seen).length, 3);
});

test('a file of the list that changes after the form is not sent, nor are the others', async () => {
  const { server, asked } = modernServer();
  // In one folder, which is long on macOS.
  const files = [fileAt('ana.pdf')];
  files.push(path.join(path.dirname(files[0]), 'beto.pdf'));
  fs.writeFileSync(files[1], PDF);
  const args = again('create_document', files.map((file_path, i) => ({ file_path, body: { name: `NDA ${i}` } })));
  const first = await modernTool(server, 'repeat_write', args);
  assert.match(confirmOf(first).params.message, /\nname, file_path: "NDA 0", "ana\.pdf" \(PDF, 17 bytes\); "NDA 1",\n"beto\.pdf" \(PDF, 17 bytes\)\nIn all: in the folder "[^"]+"\n/);
  fs.writeFileSync(files[1], '%PDF-1.7 another');
  const r = await modernTool(server, 'repeat_write', args, { inputResponses: approve, requestState: first.result.requestState }, {}, 2);
  assert.match(said(r), /the file changed after the user saw its form/);
  assert.deepEqual(changes(asked), []);
});

// A folder whose path is so many letters long, wherever this system keeps its temporary files.
function folderOf(letters) {
  const parent = fs.realpathSync(temp('zs-file-'));
  const folder = path.join(parent, 'signed-contracts-of-the-branch-'.repeat(10).slice(0, letters - parent.length - 2).concat('s'));
  assert.equal(folder.length, letters);
  fs.mkdirSync(folder);
  return folder;
}
const filesIn = (folder, names) => names.map((name) => { const file = path.join(folder, name); fs.writeFileSync(file, PDF); return file; });

test('the folder of all its files is shown whole, in two rows when it is long', async () => {
  const folder = folderOf(100);
  const message = inFour(await formOfRepeat(again('create_document', filesIn(folder, ['ana.pdf', 'beto.pdf']).map((file_path) => ({ file_path, body: { lang: 'es' } })))));
  // It is one word, longer than a row, so it goes on in the next one.
  assert.ok(message.replace(/\s/g, '').includes(`inthefolder"${folder.replace(/\s/g, '')}"`), message);
});

test('a folder that does not fit whole shows both its ends, since it is not sent', async () => {
  const folder = folderOf(180);
  const args = (many_, body) => again('create_document', filesIn(folder, Array.from({ length: many_ }, (_, i) => `contract-${i}.pdf`)).map((file_path, i) => ({ file_path, body: { name: `NDA ${i}`, ...body } })));
  const message = inFour(await formOfRepeat(args(2, { lang: 'es' })));
  const [, first, last] = message.replace(/\s/g, '').match(/inthefolder"([^"…]+)…([^"…]+)"/);
  const whole = folder.replace(/\s/g, '');
  assert.ok(whole.startsWith(first) && whole.endsWith(last) && first.length >= 7 && last.length >= 15, message);
  // What is sent never gives way to it: the calls that do not fit are not asked for.
  const { server, out } = modernServer();
  const r = await modernTool(server, 'repeat_write', args(12, { lang: 'es' }));
  assert.match(said(r), /only the first \d fit: send them in lots/);
  assert.deepEqual(out, []);
});

test('files of two folders whose ends are the same show each folder whole, or are not asked for', async () => {
  const parent = folderOf(110);
  const file = (client) => { const folder = path.join(parent, client, 'documents of 2026'); fs.mkdirSync(folder, { recursive: true }); return filesIn(folder, ['nda.pdf'])[0]; };
  const lot = (...clients) => again('create_document', clients.map((client) => ({ file_path: file(client), body: {} })));
  // Told apart by what their ends show.
  const message = inFour(await formOfRepeat(lot('ana', 'luis')));
  assert.match(message.replace(/\n/g, ' '), /a\/documents of 2026".*s\/documents of 2026"/);
  const { server, out } = modernServer();
  const deep = 'the same folder for every client/';
  const r = await modernTool(server, 'repeat_write', lot(`ana/${deep}`, `luis/${deep}`));
  assert.match(said(r), /not even two fit: send them one at a time/);
  assert.deepEqual(out, []);
});

test('declined or closed, none of its calls is sent', async () => {
  for (const [result, why] of [[{ action: 'decline' }, /the user declined it/], [{ action: 'cancel' }, /the user closed its form/], [{ action: 'accept', content: { confirm: false } }, /without ticking/]]) {
    const { server, out, asked } = await formClient();
    const pending = tool(server, 'repeat_write', again('create_webhook', HOOKS));
    await settle();
    await answer(server, forms(out)[0], result);
    const r = await pending;
    assert.equal(r.result.isError, true);
    assert.match(said(r), why);
    assert.deepEqual(changes(asked), []);
  }
});

test('it stops at the first call whose answer could not be kept, and says so', async () => {
  // The log cannot be written any more from the call of that place on.
  const from = async (place) => {
    const seen = [];
    const logRoot = temp('zs-');
    const fetch = repeatFetch(seen, (n) => {
      if (n === place) { fs.rmSync(logRoot, { recursive: true }); fs.writeFileSync(logRoot, 'a file where the log should be'); }
      return reply(200, { ok: true })();
    });
    const r = await modernTool(modernServer({ logRoot, fetch, level: 'none' }).server, 'repeat_write', again('resend_notifications', docs(4)));
    return { r, sent: seen.filter((line) => !line.startsWith('GET ')).length };
  };
  const second = await from(2);
  assert.equal(second.sent, 2);
  assert.equal(second.r.result.isError, true);
  assert.match(said(second.r), /^2 of 4 calls of resend_notifications were done; the answer of call 2 could not be saved to the user's log \((?:ENOTDIR|EEXIST)\); calls 3 and 4 were not sent\. Do not send again the ones that were done\./);
  assert.match(said(second.r), /The full answers are kept in the user's log, each in the entry beside it, but for that of call 2\.$/);
  const first = await from(1);
  assert.equal(first.sent, 1);
  assert.match(said(first.r), /^1 of 4 calls of resend_notifications was done; the answer of call 1 could not be saved .*; calls 2 to 4 were not sent\./);
  assert.doesNotMatch(said(first.r), /are kept in the user's log/);
  // With nothing left to stop, everything was done all the same.
  const last = await from(4);
  assert.equal(last.r.result.isError, undefined);
  assert.match(said(last.r), /^All 4 calls of resend_notifications were done, but the answer of call 4 could not be saved to the user's log/);
});

test('it stops at the first error and says which calls were done, which failed and which were not sent', async () => {
  const seen = [];
  const logRoot = temp('zs-');
  const { server } = modernServer({ logRoot, fetch: repeatFetch(seen, (n) => (n === 2 ? reply(400, { detail: 'Already signed.' }) : reply(200, { done: n }))()) });
  const r = await approved(server, 'repeat_write', again('delete_document', docs(4)));
  assert.equal(r.result.isError, true);
  assert.match(said(r), /^1 of 4 calls of delete_document was done; call 2 failed; calls 3 and 4 were not sent\./);
  assert.match(said(r), /call 2: ZapSign \(sandbox\) answered 400: .*Already signed/);
  assert.equal(changes(seen).length, 2);
  // Each one that went kept its copy first.
  assert.deepEqual(lines(logRoot).map((line) => [line.arguments.doc_token, line.sent, line.status]), [
    ['doc-token-000', false, null], ['doc-token-000', undefined, 200], ['doc-token-001', false, null], ['doc-token-001', undefined, 400],
  ]);
});

test('a call that got no answer stops the rest and is said to have perhaps arrived', async () => {
  const seen = [];
  const { server } = modernServer({ fetch: repeatFetch(seen, async (n) => { if (n === 2) throw new TypeError('fetch failed'); return reply(200, {})(); }) });
  const r = await approved(server, 'repeat_write', again('resend_notifications', docs(3)));
  assert.equal(r.result.isError, true);
  assert.match(said(r), /^1 of 3 calls of resend_notifications was done; call 2 got no answer and may have arrived; call 3 was not sent\./);
  assert.match(said(r), /fetch failed.*check with a read before sending it again/s);
  assert.equal(changes(seen).length, 2);
});

test('a call whose copy cannot be kept is not sent, nor are those after it', async () => {
  const seen = [];
  let reading = 0;
  const { server } = modernServer({ fetch: async (url, init) => { if (init.method === 'GET') { reading += 1; if (reading > 4) return reply(500, {})(); } return repeatFetch(seen)(url, init); } });
  const r = await approved(server, 'repeat_write', again('delete_document', docs(3)));
  assert.match(said(r), /^1 of 3 calls of delete_document was done; call 2 could not be sent; call 3 was not sent\./);
  assert.equal(changes(seen).length, 1);
});

test('a call the client cancels while it runs sends no more', async () => {
  const seen = [];
  let server;
  const fetch = repeatFetch(seen, async (n) => { if (n === 2) await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }); return reply(200, {})(); });
  ({ server } = modernServer({ fetch }));
  const r = await approved(server, 'repeat_write', again('create_webhook', HOOKS));
  assert.equal(changes(seen).length, 2);
  assert.match(said(r), /^2 of 3 calls of create_webhook were done; call 3 was not sent: the call was cancelled\./);
  assert.equal(r.result.isError, true);
});

test('while it runs the client hears how many are done', async () => {
  const { server, out } = await formClient();
  const pending = call(server, 'tools/call', { name: 'repeat_write', arguments: again('create_webhook', HOOKS), _meta: { progressToken: 'p' } });
  await settle();
  await answer(server, forms(out)[0], accept);
  await pending;
  assert.deepEqual(out.filter((message) => message.method === 'notifications/progress').map(({ params }) => params.message), ['1 of 3 sent', '2 of 3 sent', '3 of 3 sent']);
});

test('it asks as the write it repeats does, at each level', async () => {
  for (const [level, name, calls, asks] of [
    ['all', 'create_webhook', HOOKS, true], ['destructive', 'create_webhook', HOOKS, false], ['destructive', 'delete_document', docs(2), true], ['none', 'delete_document', docs(2), false],
  ]) {
    const logRoot = temp('zs-');
    const { server, asked } = modernServer({ level, logRoot });
    const r = await modernTool(server, 'repeat_write', again(name, calls));
    assert.equal(r.result.resultType, asks ? 'input_required' : 'complete', `${level} ${name}`);
    assert.equal(changes(asked).length, asks ? 0 : calls.length, `${level} ${name}`);
    if (!asks) assert.ok(lines(logRoot).every((line) => line.asked === false));
  }
});

test('a client that cannot ask is offered it only when some write goes without asking, and never for one that asks', async () => {
  const plain = { capabilities: {}, name: 'other' };
  const offered = async (level, meta) => (await modernCall(modernServer({ level }).server, 'tools/list', {}, meta)).result.tools.find((row) => row.name === 'repeat_write');
  for (const meta of [plain, { ...CLAUDE, capabilities: {} }]) {
    assert.equal(await offered('all', meta), undefined);
    for (const level of ['destructive', 'none']) assert.equal((await offered(level, meta))._meta, undefined);
    const { server, asked } = modernServer({ level: 'destructive' });
    const r = await modernTool(server, 'repeat_write', again('delete_document', docs(2)), {}, meta);
    assert.equal(r.error.code, -32021);
    assert.deepEqual(asked, []);
    assert.equal((await modernTool(server, 'repeat_write', again('create_webhook', HOOKS), {}, meta)).result.isError, undefined);
  }
  assert.match((await offered('all', {})).description, /Runs only after the user approves the whole list, in one form\.$/);
  assert.match((await offered('destructive', {})).description, /Asks the user, once for the whole list, when the write it repeats asks\.$/);
  assert.match((await offered('none', {})).description, /Runs at once: this server was set up not to ask for it\.$/);
});

test('a write that gives a task on its own gives its first answer when repeated', async () => {
  const { server } = modernServer({ fetch: reply(200, { check_id: CHECK_ID, status: 'not_started' }) });
  const calls = ['71423860', '71423861'].map((national_id) => ({ body: { ...CHECK_CALL.body, national_id } }));
  const r = await approved(server, 'repeat_write', again('create_background_check', calls), FOLLOWS);
  assert.equal(r.result.resultType, 'complete');
  assert.match(said(r), /^All 2 calls of create_background_check were done\./);
});

// download_documents: the PDFs themselves, in a folder of this computer.
const FILES_HOST = 'https://zapsign.s3.amazonaws.com';
const pdfOf = (name) => `%PDF-1.7\n${name}`;
const sha = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
const pdfReply = (text, headers = {}) => new Response(text, { status: 200, headers: { 'content-type': 'application/pdf', ...headers } });
// A ZapSign with these documents and the host of its files. `file` may answer for a file instead.
const downloads = (documents, { file, ...over } = {}) => {
  const seen = [];
  const sent = [];
  const out = [];
  const logRoot = temp('zs-');
  const fetch = async (url, init = {}) => {
    const { hostname, pathname } = new URL(url);
    sent.push({ url, init });
    if (hostname === 'sandbox.api.zapsign.com.br') {
      const token = pathname.split('/')[4];
      seen.push(`document ${token}`);
      const it = documents[token];
      return it === undefined ? reply(404, { detail: 'Not found.' })() : reply(200, typeof it === 'function' ? it() : it)();
    }
    seen.push(`file ${hostname}${pathname}`);
    const special = file && await file(url, init);
    return special || pdfReply(pdfOf(pathname));
  };
  const build = (more = {}) => quiet({ readKey: () => 'k-123456789', toClient: (message) => out.push(message), fetch, logRoot, ...over, ...more });
  return { seen, sent, out, logRoot, server: build(), build, files: () => seen.filter((line) => line.startsWith('file ')) };
};
const ANA = 'doc-token-ana';
const LUIS = 'doc-token-luis';
const EXTRA = 'doc-token-extra';
const documentOf = (token, name, over = {}) => ({
  token, name, status: 'pending', original_file: `${FILES_HOST}/${token}/original.pdf?Signature=secret-link`, signed_file: `${FILES_HOST}/${token}/signed.pdf?Signature=secret-link`,
  extra_docs: [], signers: [{ token: 's-1', name: 'Ana', status: 'signed' }, { token: 's-2', name: 'Luis', status: 'new' }], ...over,
});
const extraOf = (token, name) => ({ token, name, original_file: `${FILES_HOST}/${token}/original.pdf`, signed_file: `${FILES_HOST}/${token}/signed.pdf` });
const filesOf = (r) => JSON.parse(said(r).split('\n\n')[1]);

// A path as the form shows it: whole, or both its ends when it is long, as the temporary folder of macOS is.
const inForm = (place) => (place.length > 66 ? `${place.slice(0, 20)}…${place.slice(-45)}` : place);

test('a folder with a long path is shown by its two ends, on one line', async () => {
  const folder = path.join(fs.realpathSync(temp('zs-pdf-')), 'a folder with quite a long name', 'and another one inside it', 'signed contracts');
  fs.mkdirSync(folder, { recursive: true });
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana') });
  const line = confirmOf(await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder })).params.message.split('\n')[1];
  assert.equal(line, `Into "${folder.slice(0, 20)}…${folder.slice(-45)}"`);
  assert.ok(line.length <= 74 && line.endsWith('signed contracts"'), line);
});

test('download_documents asks first, saying what the agent will be able to read, how many and where', async () => {
  const folder = temp('zs-pdf-');
  const { server, files } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana'), [LUIS]: documentOf(LUIS, 'NDA Luis') });
  const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA, LUIS], folder });
  const { message, requestedSchema } = confirmOf(r).params;
  assert.equal(message, [
    'Download 2 documents (signed, with their extras) from ZapSign sandbox?',
    `Into "${inForm(fs.realpathSync(folder))}"`,
    'The agent will be able to read the PDFs whole, personal data included.',
    'Documents (2): "NDA Ana", "NDA Luis"',
    '',
    'Answer Yes (or tick the box) and submit to download them. No, declining or closing this downloads nothing.',
  ].join('\n'));
  assert.equal(requestedSchema.properties.confirm.title, 'Download to this computer (sandbox)');
  assert.deepEqual([files(), fs.readdirSync(folder)], [[], []]);
  const no = await modernTool(server, 'download_documents', { doc_tokens: [ANA, LUIS], folder }, { inputResponses: { confirm: { action: 'decline' } }, requestState: r.result.requestState }, {}, 2);
  assert.match(said(no), /the user declined it, so nothing was downloaded\.$/);
  assert.deepEqual([files(), fs.readdirSync(folder)], [[], []]);
});

test('each file goes to the folder, closed to others, and the answer says its path, size, digest and who has signed, never its link', async () => {
  const folder = fs.realpathSync(temp('zs-pdf-'));
  const { server, sent, logRoot } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana', { extra_docs: [extraOf(EXTRA, 'Annex')] }) });
  const r = await approved(server, 'download_documents', { doc_tokens: [ANA], folder });
  assert.equal(r.result.isError, undefined);
  assert.match(said(r), /^2 files saved in /);
  const names = [`${ANA}-signed.pdf`, `${EXTRA}-signed.pdf`];
  assert.deepEqual(fs.readdirSync(folder).sort(), [...names].sort());
  assert.deepEqual(filesOf(r), [[ANA, 'NDA Ana', {}], [EXTRA, 'Annex', { extra_document_of: ANA }]].map(([token, name, extra], i) => {
    const text = pdfOf(`/${token}/signed.pdf`);
    assert.equal(fs.readFileSync(path.join(folder, names[i]), 'utf8'), text);
    assert.equal(fs.statSync(path.join(folder, names[i])).mode & 0o777, 0o600);
    return { token, name, ...extra, path: path.join(folder, names[i]), bytes: text.length, sha256: sha(text), signed: '1 of 2' };
  }));
  // The key goes to ZapSign's API only, and the link to nobody but the host of the files.
  for (const { url, init } of sent.filter(({ url }) => new URL(url).origin === FILES_HOST)) assert.doesNotMatch(JSON.stringify([url, init.headers ?? {}]), /k-123456789|authorization/i);
  assert.doesNotMatch(JSON.stringify(r), /secret-link|amazonaws/);
  const kept = lines(logRoot).at(-1);
  assert.deepEqual([kept.tool, kept.arguments.doc_tokens, kept.response.length], ['download_documents', [ANA], 2]);
});

test('the original version and no extras, when that is what was asked for', async () => {
  const folder = temp('zs-pdf-');
  const { server, files } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana', { extra_docs: [extraOf(EXTRA, 'Annex')] }) });
  const args = { doc_tokens: [ANA], folder, version: 'original', include_extras: false };
  assert.match(confirmOf(await modernTool(server, 'download_documents', args)).params.message, /^Download 1 document \(original, without extras\) from/);
  await approved(server, 'download_documents', args);
  assert.deepEqual(files(), [`file zapsign.s3.amazonaws.com/${ANA}/original.pdf`]);
  assert.deepEqual(fs.readdirSync(folder), [`${ANA}-original.pdf`]);
});

test('each document is asked for right before its files, and again when its links are over a minute old', async () => {
  let time = Date.parse('2026-10-09T12:00:00Z');
  const { server, seen } = downloads(
    { [ANA]: documentOf(ANA, 'NDA', { extra_docs: [extraOf(EXTRA, 'Annex')] }), [LUIS]: documentOf(LUIS, 'NDA') },
    { level: 'none', now: () => new Date(time), file: () => { time += 61 * 1000; } },
  );
  await modernTool(server, 'download_documents', { doc_tokens: [ANA, LUIS, ANA], folder: temp('zs-pdf-') });
  assert.deepEqual(seen, [
    `document ${ANA}`, `file zapsign.s3.amazonaws.com/${ANA}/signed.pdf`, `document ${ANA}`, `file zapsign.s3.amazonaws.com/${EXTRA}/signed.pdf`,
    `document ${LUIS}`, `file zapsign.s3.amazonaws.com/${LUIS}/signed.pdf`,
  ]);
});

test('an extra asked for by its own token says of which envelope it is, and who has signed that', async () => {
  const { server } = downloads({ [EXTRA]: { ...extraOf(EXTRA, 'Annex'), parent_doc_token: ANA }, [ANA]: documentOf(ANA, 'NDA') }, { level: 'none' });
  const [row] = filesOf(await modernTool(server, 'download_documents', { doc_tokens: [EXTRA], folder: temp('zs-pdf-') }));
  assert.deepEqual([row.token, row.extra_document_of, row.signed, row.error], [EXTRA, ANA, '1 of 2', undefined]);
});

test('one that cannot be downloaded says why and the others still come; only when none comes is it an error', async () => {
  const folder = temp('zs-pdf-');
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana', { signed_file: null }), [LUIS]: documentOf(LUIS, 'NDA Luis') }, { level: 'none' });
  const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA, 'no-such-token', LUIS], folder });
  assert.equal(r.result.isError, undefined);
  assert.match(said(r), /^1 file saved in .*; 2 not\./);
  const [none, missing, fine] = filesOf(r);
  assert.match(none.error, /^ZapSign gives no signed file for it now \(signed_file is null\)$/);
  assert.equal(missing.error, 'ZapSign answered 404');
  assert.equal(fine.error, undefined);
  const nothing = await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder });
  assert.equal(nothing.result.isError, true);
  assert.match(said(nothing), /^No file was saved\./);
});

for (const [why, link, named] of [
  ['another host', 'https://files.example.com/a.pdf', 'files.example.com'],
  ['a host that only starts like it', 'https://zapsign.s3.amazonaws.com.example.com/a.pdf', 'zapsign.s3.amazonaws.com.example.com'],
  ['another bucket', 'https://other.s3.amazonaws.com/a.pdf', 'other.s3.amazonaws.com'],
  ['plain HTTP', 'http://zapsign.s3.amazonaws.com/a.pdf', 'http://zapsign.s3.amazonaws.com'],
  ['another port', 'https://zapsign.s3.amazonaws.com:8443/a.pdf', 'zapsign.s3.amazonaws.com:8443'],
  ['a user in the address', 'https://user:pass@zapsign.s3.amazonaws.com/a.pdf', 'zapsign.s3.amazonaws.com'],
  ['a file of this computer', 'file:///etc/passwd', 'file:'],
  ['something that is no address', 'not a link', 'not an address'],
]) {
  test(`a file at ${why} is refused and named, and never asked for`, async () => {
    const folder = temp('zs-pdf-');
    const { server, files } = downloads({ [ANA]: documentOf(ANA, 'NDA', { signed_file: link }) }, { level: 'none' });
    const [row] = filesOf(await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder }));
    assert.match(row.error, /only files at https:\/\/zapsign\.s3\.amazonaws\.com are downloaded/);
    assert.ok(row.error.includes(named), row.error);
    assert.deepEqual([files(), fs.readdirSync(folder)], [[], []]);
  });
}

test('a redirect is followed within the host of the files and nowhere else', async () => {
  const to = (location) => new Response(null, { status: 302, headers: { location } });
  const at = async (location) => {
    const { server, files, sent } = downloads({ [ANA]: documentOf(ANA, 'NDA') }, { level: 'none', file: (url) => (url.includes('/moved') ? null : to(location)) });
    const [row] = filesOf(await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder: temp('zs-pdf-') }));
    // Left to fetch, a redirect would be followed anywhere before this server could look at it.
    for (const { url, init } of sent) assert.equal(init.redirect, 'manual', url);
    return { row, files: files() };
  };
  const away = await at('https://files.example.com/a.pdf');
  assert.match(away.row.error, /files\.example\.com/);
  assert.equal(away.files.length, 1);
  assert.equal((await at('/moved.pdf')).row.error, undefined);
  assert.match((await at('/again.pdf')).row.error, /too many times/);
});

test('what is not a PDF, is too large, is cut short or is refused leaves nothing in the folder', async () => {
  for (const [file, why] of [
    [() => pdfReply('<html>expired</html>'), /not a PDF/],
    [() => pdfReply(pdfOf('x'.repeat(200))), /larger than 0\.1 KB|larger than 100 bytes/],
    [() => pdfReply(pdfOf('x'), { 'content-length': '101' }), /larger than/],
    [() => new Response('<Error>secret-link</Error>', { status: 403 }), /answered 403/],
    [() => new Response(new ReadableStream({ start: (c) => { c.enqueue(Buffer.from(pdfOf('x'))); c.error(new TypeError('terminated https://secret-link')); } })), /could not be read whole \(TypeError\)/],
    [() => { throw new TypeError('Failed to parse URL from secret-link'); }, /could not be asked for \(TypeError\)/],
  ]) {
    const folder = temp('zs-pdf-');
    const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA') }, { level: 'none', file, mostBytes: 100 });
    const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder });
    assert.match(filesOf(r)[0].error, why);
    assert.doesNotMatch(said(r), /secret-link/);
    assert.deepEqual(fs.readdirSync(folder), []);
  }
});

test('a file that is already there is not written over, nor asked for', async () => {
  const folder = temp('zs-pdf-');
  fs.writeFileSync(path.join(folder, `${ANA}-signed.pdf`), 'mine');
  const { server, files } = downloads({ [ANA]: documentOf(ANA, 'NDA') }, { level: 'none' });
  const [row] = filesOf(await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder }));
  assert.match(row.error, /there is already a doc-token-ana-signed\.pdf in the folder/);
  assert.deepEqual([files(), fs.readFileSync(path.join(folder, `${ANA}-signed.pdf`), 'utf8')], [[], 'mine']);
  // Also when it comes while the file is on its way.
  const late = downloads({ [LUIS]: documentOf(LUIS, 'NDA') }, { level: 'none', file: () => { fs.writeFileSync(path.join(folder, `${LUIS}-signed.pdf`), 'mine'); } });
  assert.match(filesOf(await modernTool(late.server, 'download_documents', { doc_tokens: [LUIS], folder }))[0].error, /there is already/);
  assert.equal(fs.readFileSync(path.join(folder, `${LUIS}-signed.pdf`), 'utf8'), 'mine');
  assert.equal(fs.readdirSync(folder).length, 2);
});

test('the token of an extra cannot take its file out of the folder', async () => {
  const folder = temp('zs-pdf-');
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA', { signed_file: null, extra_docs: [extraOf('../../evil-token', 'Annex')] }) }, { level: 'none' });
  assert.match(filesOf(await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder }))[1].error, /its token is not one/);
  assert.deepEqual(fs.readdirSync(folder), []);
});

test('the folder must be there, given whole, and is never the log', async () => {
  const { server, seen, logRoot } = downloads({ [ANA]: documentOf(ANA, 'NDA') });
  fs.mkdirSync(path.join(logRoot, 'sandbox'));
  const link = path.join(temp('zs-link-'), 'to-log');
  fs.symlinkSync(path.join(logRoot, 'sandbox'), link);
  for (const [folder, why] of [['Downloads', /absolute path/], ['/no/such/folder', /there is no such folder/], [__filename, /not a folder/], [logRoot, /the log/], [path.join(logRoot, 'sandbox'), /the log/], [link, /the log/]]) {
    const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder });
    assert.equal(r.result.isError, true);
    assert.match(said(r), why);
  }
  for (const doc_tokens of [[], Array.from({ length: 26 }, (_, i) => `doc-token-${i}`), ['a/b']]) {
    assert.equal((await modernTool(server, 'download_documents', { doc_tokens, folder: os.tmpdir() })).result.isError, true);
  }
  assert.deepEqual(seen, []);
});

// Root can write anywhere, so there it is the system's answer that is made up.
const cannotWrite = (t, folder) => {
  fs.chmodSync(folder, 0o500);
  t.after(() => fs.chmodSync(folder, 0o700));
  if (process.getuid() !== 0) return;
  const ask = fs.accessSync;
  t.mock.method(fs, 'accessSync', (place, mode) => {
    if (place === folder && (mode & fs.constants.W_OK)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return ask(place, mode);
  });
};
test('a folder that cannot be written in is known before the user is asked', async (t) => {
  const folder = fs.realpathSync(temp('zs-pdf-'));
  cannotWrite(t, folder);
  for (const level of ['all', 'none']) {
    const { server, seen, out } = downloads({ [ANA]: documentOf(ANA, 'NDA') }, { level });
    const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder });
    assert.equal(r.result.isError, true);
    assert.match(said(r), /that folder cannot be written in\. Nothing was downloaded\./);
    assert.deepEqual([seen, out], [[], []]);
  }
});

test('a file that cannot be written is not said to be one that could not be read', async (t) => {
  const make = fs.promises.open;
  for (const [fail, why] of [
    [async () => { throw Object.assign(new Error('no room'), { code: 'EACCES' }); }, /^the file could not be written in the folder \(EACCES\)$/],
    [async (...args) => { const handle = await make(...args); handle.writeFile = async () => { throw Object.assign(new Error('no room'), { code: 'ENOSPC' }); }; return handle; }, /^the file could not be written in the folder \(ENOSPC\)$/],
  ]) {
    const folder = temp('zs-pdf-');
    const { mock } = t.mock.method(fs.promises, 'open', fail);
    const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA') }, { level: 'none' });
    const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder });
    mock.restore();
    assert.match(filesOf(r)[0].error, why);
    assert.deepEqual(fs.readdirSync(folder), []);
  }
});

test('a folder that became another after the form gets nothing', async () => {
  const { server, files } = downloads({ [ANA]: documentOf(ANA, 'NDA') });
  const link = path.join(temp('zs-link-'), 'pdfs');
  fs.symlinkSync(temp('zs-a-'), link);
  const args = { doc_tokens: [ANA], folder: link };
  const { requestState } = (await modernTool(server, 'download_documents', args)).result;
  fs.unlinkSync(link);
  fs.symlinkSync(temp('zs-b-'), link);
  const r = await modernTool(server, 'download_documents', args, { inputResponses: approve, requestState }, {}, 2);
  assert.match(said(r), /the folder is not the one the user saw/);
  assert.deepEqual(files(), []);
});

test('it asks at the levels all and destructive, and is offered only to a client that can show its form', async () => {
  const plain = { capabilities: {}, name: 'other' };
  for (const [level, asks] of [['all', true], ['destructive', true], ['none', false]]) {
    const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA') }, { level });
    const args = { doc_tokens: [ANA], folder: temp('zs-pdf-') };
    assert.equal((await modernTool(server, 'download_documents', args)).result.resultType, asks ? 'input_required' : 'complete', level);
    for (const meta of [plain, { ...CLAUDE, capabilities: {} }]) {
      const listed = (await modernCall(server, 'tools/list', {}, meta)).result.tools.some(({ name }) => name === 'download_documents');
      assert.equal(listed, !asks, `${level} ${meta.name}`);
      if (asks) assert.equal((await modernTool(server, 'download_documents', args, {}, meta)).error.code, -32021);
    }
  }
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA'), [LUIS]: documentOf(LUIS, 'NDA') }, { level: 'none' });
  assert.match(said(await modernTool(server, 'repeat_write', again('download_documents', [ANA, LUIS].map((it) => ({ doc_tokens: [it], folder: os.tmpdir() }))))), /cannot be repeated/);
});

// Answers with a file whose end waits until `open` is called.
const slow = () => {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const file = (url, init) => {
    const body = new ReadableStream({
      async start(controller) {
        controller.enqueue(Buffer.from(pdfOf('start')));
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason));
        await gate;
        try { controller.enqueue(Buffer.from('end')); controller.close(); } catch { /* it was cancelled */ }
      },
    });
    return new Response(body, { status: 200 });
  };
  return { file, open: () => open() };
};
// The first file is whole and the second one is not: a file on its way alone may be the first.
const secondOnItsWay = (folder) => { const names = fs.readdirSync(folder); return names.includes(`${ANA}-signed.pdf`) && names.some((name) => name.endsWith('.part')); };
const until = async (fits) => { for (let i = 0; i < 400 && !(await fits()); i += 1) await new Promise((resolve) => { setTimeout(resolve, 5); }); };

test('a client without tasks waits for the files and hears how it goes; cancelled, the one on its way is deleted', async () => {
  const folder = temp('zs-pdf-');
  const { file } = slow();
  const { server, out } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana'), [LUIS]: documentOf(LUIS, 'NDA Luis') }, { file: (url, init) => (url.includes(LUIS) ? file(url, init) : null) });
  await call(server, 'initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'Visual Studio Code', version: '1' } });
  const pending = call(server, 'tools/call', { name: 'download_documents', arguments: { doc_tokens: [ANA, LUIS], folder }, _meta: { progressToken: 'p' } }, 9);
  await until(() => forms(out).length > 0);
  await answer(server, forms(out)[0], accept);
  await until(() => secondOnItsWay(folder));
  assert.ok(out.some((message) => message.method === 'notifications/progress' && message.params.message === '1 of 2 documents done'));
  await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } });
  const r = await pending;
  assert.equal(r.result.isError, true);
  assert.match(said(r), /^The download was cancelled\. 1 file saved in /);
  assert.deepEqual(fs.readdirSync(folder), [`${ANA}-signed.pdf`]);
});

test('a client with tasks gets one as soon as the user approves, it says how many are done, and ends with the files', async () => {
  const folder = fs.realpathSync(temp('zs-pdf-'));
  const { file, open } = slow();
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana'), [LUIS]: documentOf(LUIS, 'NDA Luis') }, { file: (url, init) => (url.includes(LUIS) ? file(url, init) : null) });
  const r = await approved(server, 'download_documents', { doc_tokens: [ANA, LUIS], folder }, FOLLOWS);
  assert.equal(r.result.resultType, 'task');
  assert.equal(r.result.status, 'working');
  const { taskId } = r.result;
  const get = async () => (await taskCall(server, 'tasks/get', taskId)).result;
  await until(async () => /^1 of 2/.test((await get()).statusMessage));
  assert.equal((await get()).statusMessage, '1 of 2 documents done');
  open();
  await until(async () => (await get()).status !== 'working');
  const ended = await get();
  assert.equal(ended.status, 'completed');
  assert.deepEqual(filesOf(ended).map((row) => row.path), [ANA, LUIS].map((it) => path.join(folder, `${it}-signed.pdf`)));
  assert.deepEqual(await get(), ended);
});

test('a task that is cancelled stops, deletes what was half way, keeps what was done and says so', async () => {
  const folder = temp('zs-pdf-');
  const { file } = slow();
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana'), [LUIS]: documentOf(LUIS, 'NDA Luis') }, { level: 'none', file: (url, init) => (url.includes(LUIS) ? file(url, init) : null) });
  const { taskId } = (await modernTool(server, 'download_documents', { doc_tokens: [ANA, LUIS], folder }, {}, FOLLOWS)).result;
  await until(() => secondOnItsWay(folder));
  await taskCall(server, 'tasks/cancel', taskId);
  const { status, statusMessage } = (await taskCall(server, 'tasks/get', taskId)).result;
  assert.equal(status, 'cancelled');
  assert.match(statusMessage, new RegExp(`Cancelled.*saved before: ${ANA}-signed\\.pdf`));
  assert.deepEqual(fs.readdirSync(folder), [`${ANA}-signed.pdf`]);
});

test('after a restart, a download that had not ended is a failed task that names the files that stayed', async () => {
  const folder = temp('zs-pdf-');
  const { file } = slow();
  const { server, build, seen } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana'), [LUIS]: documentOf(LUIS, 'NDA Luis') }, { level: 'none', file: (url, init) => (url.includes(LUIS) ? file(url, init) : null) });
  const { taskId } = (await modernTool(server, 'download_documents', { doc_tokens: [ANA, LUIS], folder }, {}, FOLLOWS)).result;
  await until(() => secondOnItsWay(folder));
  // The first process is gone without a word: another one is asked.
  const asked = seen.length;
  const next = build();
  const ended = (await taskCall(next, 'tasks/get', taskId)).result;
  assert.equal(ended.status, 'failed');
  assert.match(ended.error.message, new RegExp(`restarted before the download ended.*saved before: ${ANA}-signed\\.pdf`));
  assert.equal(typeof ended.error.code, 'number');
  assert.deepEqual(fs.readdirSync(folder), [`${ANA}-signed.pdf`]);
  assert.equal(seen.length, asked, 'nothing is asked for again');
  assert.equal((await taskCall(next, 'tasks/get', taskId)).result.status, 'failed');
  await taskCall(next, 'tasks/cancel', taskId);
  assert.equal((await taskCall(next, 'tasks/get', taskId)).result.status, 'failed');
  await taskCall(server, 'tasks/cancel', taskId);
});

test('a download that another session is at is still going: nothing of it is deleted, and only its process ends it', async (t) => {
  const folder = temp('zs-pdf-');
  const { file } = slow();
  const { server, build, logRoot } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana'), [LUIS]: documentOf(LUIS, 'NDA Luis') }, { level: 'none', file: (url, init) => (url.includes(LUIS) ? file(url, init) : null) });
  const { taskId } = (await modernTool(server, 'download_documents', { doc_tokens: [ANA, LUIS], folder }, {}, FOLLOWS)).result;
  await until(() => secondOnItsWay(folder));
  const at = path.join(logRoot, 'sandbox', 'tasks', fs.readdirSync(path.join(logRoot, 'sandbox', 'tasks'))[0]);
  const note = JSON.parse(fs.readFileSync(at, 'utf8'));
  assert.equal(note.owner.pid, process.pid);
  // The note as another process would have left it: first one that is alive, and then one that is not.
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  fs.writeFileSync(at, JSON.stringify({ ...note, owner: { ...note.owner, pid: other.pid } }));
  const next = build();
  const going = (await taskCall(next, 'tasks/get', taskId)).result;
  assert.deepEqual([going.status, going.statusMessage], ['working', '1 of 2 documents done, by another session of this server: only that one can cancel it']);
  assert.ok(secondOnItsWay(folder), 'the file on its way is still there');
  await taskCall(next, 'tasks/cancel', taskId);
  assert.equal((await taskCall(next, 'tasks/get', taskId)).result.status, 'working');
  // It is asked about anew each time: what the other one ended with is what is told.
  fs.writeFileSync(at, JSON.stringify({ ...note, status: 'cancelled', message: 'Cancelled.', owner: { ...note.owner, pid: other.pid } }));
  assert.equal((await taskCall(build(), 'tasks/get', taskId)).result.status, 'cancelled');
  assert.equal((await taskCall(next, 'tasks/get', taskId)).result.status, 'cancelled');
  // A number that a process has now, in a note older than the last start of the computer, is of another one.
  // A sandbox may not let that start be known, so here it is made up.
  t.mock.method(os, 'uptime', () => 60 * 60);
  fs.writeFileSync(at, JSON.stringify({ ...note, owner: { pid: other.pid, at: 1 } }));
  assert.equal((await taskCall(build(), 'tasks/get', taskId)).result.status, 'failed');
  fs.writeFileSync(at, JSON.stringify({ ...note, owner: { ...note.owner, pid: other.pid } }));
  await new Promise((resolve) => { other.once('exit', resolve); other.kill('SIGKILL'); });
  assert.equal((await taskCall(build(), 'tasks/get', taskId)).result.status, 'failed');
  assert.deepEqual(fs.readdirSync(folder), [`${ANA}-signed.pdf`]);
  await taskCall(server, 'tasks/cancel', taskId);
});

test('a system that does not say when it started does not keep a download from being asked about', async (t) => {
  const folder = temp('zs-pdf-');
  const { file } = slow();
  const { server, build, logRoot } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana') }, { level: 'none', file });
  const { taskId } = (await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder }, {}, FOLLOWS)).result;
  const at = path.join(logRoot, 'sandbox', 'tasks', fs.readdirSync(path.join(logRoot, 'sandbox', 'tasks'))[0]);
  const note = JSON.parse(fs.readFileSync(at, 'utf8'));
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  // As in a sandbox that forbids it.
  t.mock.method(os, 'uptime', () => { throw Object.assign(new Error('not permitted'), { code: 'ERR_SYSTEM_ERROR' }); });
  fs.writeFileSync(at, JSON.stringify({ ...note, owner: { ...note.owner, pid: other.pid } }));
  assert.equal((await taskCall(build(), 'tasks/get', taskId)).result.status, 'working');
  await new Promise((resolve) => { other.once('exit', resolve); other.kill('SIGKILL'); });
  assert.equal((await taskCall(build(), 'tasks/get', taskId)).result.status, 'failed');
  await taskCall(server, 'tasks/cancel', taskId);
});

test('a download that ended keeps its result after a restart, and a made-up one is no task', async () => {
  const { server, build } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana') }, { level: 'none' });
  const { taskId } = (await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder: temp('zs-pdf-') }, {}, FOLLOWS)).result;
  const get = async (from) => (await taskCall(from, 'tasks/get', taskId)).result;
  await until(async () => (await get(server)).status !== 'working');
  assert.deepEqual((await get(build())).result, (await get(server)).result);
  for (const made of [taskId.replace(/\.[0-9a-f]+\./, '.0123456789abcdef.'), 'download_documents.../../x.abc', 'download_documents.CHK1.abc']) {
    assert.equal((await taskCall(server, 'tasks/get', made)).error.code, -32602);
  }
});

test('when the server is told to stop, downloads stop and leave nothing half way', async () => {
  const folder = temp('zs-pdf-');
  const { file } = slow();
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana') }, { level: 'none', file });
  await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder }, {}, FOLLOWS);
  await until(() => fs.readdirSync(folder).length > 0);
  server.stop();
  assert.deepEqual(fs.readdirSync(folder), []);
});

// The real command, with a stand-in for the network put in before it starts.
for (const [how, end] of [['is sent SIGTERM', (child) => child.kill('SIGTERM')], ['loses its client', (child) => child.stdin.end()]]) {
  test(`the real command, when it ${how}, deletes the file on its way, and the next one says the download failed`, { timeout: 30 * 1000 }, async (t) => {
    const folder = temp('zs-pdf-');
    const state = temp('zs-state-');
    const preload = path.join(temp('zs-preload-'), 'fetch.js');
    fs.writeFileSync(preload, `
      globalThis.fetch = async (url, { signal }) => {
        if (!url.startsWith('${FILES_HOST}')) return new Response(${JSON.stringify(JSON.stringify(documentOf(ANA, 'NDA')))}, { status: 200 });
        const alive = setInterval(() => {}, 1000);
        return new Response(new ReadableStream({ start(c) { c.enqueue(Buffer.from('%PDF-1.7')); signal.addEventListener('abort', () => { clearInterval(alive); c.error(signal.reason); }); } }), { status: 200 });
      };`);
    const start = () => {
      const child = spawn(process.execPath, ['--require', preload, SERVER, 'sandbox'], {
        env: { ...withoutKeys, ZAPSIGN_SANDBOX_TOKEN: 'k-123456789', ZAPSIGN_SANDBOX_APPROVAL: 'none', XDG_STATE_HOME: state }, stdio: ['pipe', 'pipe', 'inherit'],
      });
      // One left alive by a test that fails would keep the tests from ending.
      t.after(() => child.kill('SIGKILL'));
      return child;
    };
    const ask = (child, method, params) => new Promise((resolve) => {
      child.stdout.once('data', (data) => resolve(JSON.parse(data)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: modernMeta(FOLLOWS) } })}\n`);
    });
    const ended = (child) => new Promise((resolve) => { child.on('close', resolve); });
    const first = start();
    const { taskId } = (await ask(first, 'tools/call', { name: 'download_documents', arguments: { doc_tokens: [ANA], folder } })).result;
    await until(() => fs.readdirSync(folder).length > 0);
    assert.equal(fs.readdirSync(folder).length, 1);
    const gone = ended(first);
    end(first);
    await gone;
    assert.deepEqual(fs.readdirSync(folder), []);
    const second = start();
    const told = (await ask(second, 'tasks/get', { taskId })).result;
    assert.equal(told.status, 'failed');
    assert.match(told.error.message, /before the download ended\. No file had been saved/);
    const over = ended(second);
    second.stdin.end();
    await over;
  });
}

test('a task whose notes cannot be kept is not given: the call waits for the files', async () => {
  const { server } = downloads({ [ANA]: documentOf(ANA, 'NDA Ana') }, { level: 'none', logRoot: path.join(__filename, 'no') });
  const r = await modernTool(server, 'download_documents', { doc_tokens: [ANA], folder: temp('zs-pdf-') }, {}, FOLLOWS);
  assert.equal(r.result.resultType, 'complete');
  assert.match(said(r), /^1 file saved/);
});

test('a file that stops coming is given up', async () => {
  const { saveFile } = require('../lib/download.js');
  const folder = temp('zs-pdf-');
  const { file } = slow();
  await assert.rejects(saveFile({
    fetch: async (url, init) => file(url, init), link: `${FILES_HOST}/a.pdf`, host: 'zapsign.s3.amazonaws.com', folder, name: 'a.pdf', part: path.join(folder, '.a.part'), signal: new AbortController().signal, idleMs: 20,
  }), /stopped coming/);
  assert.deepEqual(fs.readdirSync(folder), []);
});
