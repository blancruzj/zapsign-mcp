# zapsign-mcp

An [MCP](https://modelcontextprotocol.io) server for the [ZapSign](https://zapsign.com.br) API, built for
working with an AI agent without handing it your signers' personal data:

- **52 tools**: every request of ZapSign's public Postman collection plus the ones its documentation adds
  (documents, signers, templates, webhooks, users, plan, background checks, partner accounts), and four of its
  own: the state of many documents at once, the webhooks created here, several writes with one approval, and
  the PDFs brought to a folder.
- **Reads run freely, writes ask first, in four lines.** Before each write the server shows you a short form
  in Claude Code, VS Code, Cursor or any client with MCP forms (elicitation), and sends nothing to ZapSign
  unless you accept. [Three levels](#how-much-it-asks) say how much it asks. Up to 20 calls of the same write go
  in one form that shows every one of them.
- **Skills included.** The server brings its own instructions for whole jobs (sending a document for
  signature, chasing pending ones, finding out why one failed, checking the signed PDF, managing webhooks), which
  Claude Code and other clients load when the task calls for them. See [Skills](#skills).
- **Long work in the background.** A background check or a download of PDFs becomes an MCP task: you keep
  working and the agent gets the result when it ends.
- **The signed PDFs, when you say so.** The links of the files stay hidden; `download_documents` brings the PDFs to a
  folder of yours, after a form that says the agent will be able to read them whole.
- **Documents by their path.** The agent says where the PDF or DOCX is and the server sends it, so the file
  never goes through the model.
- **Two environments, the same tools.** `zapsign-sandbox` and `zapsign-prod` each have all 52. The form of a
  write in production says PRODUCTION.
- **A copy before each change.** Before a write changes or deletes a document, its signer groups, a signer
  or a template, the server reads it as it stands and keeps that copy in your log. If the copy cannot be
  read or kept, nothing is sent.
- **The model sees a filtered copy of each answer.** Names, emails, document numbers, states and dates
  pass; CPF, CNPJ, RFC, CURP, dates of birth, photos, signing links, IP addresses, location, phone fields,
  form answers and background-check findings are hidden.
- **You keep the whole answer** in a local log; the agent gets the entry's id, never where the log is.
- **The current MCP and the earlier ones.** It speaks MCP 2026-07-28, the stateless revision, to clients
  that use it, and the versions that open with `initialize` (2024-11-05 to 2025-11-25) to the rest.
- **No dependencies.** One Node file speaks MCP over stdio; nothing to build or install.

**Also for Truora.** [truora-mcp](https://github.com/blancruzj/truora-mcp) brings Truora's API (Digital
Identity flows, background checks, WhatsApp, rules and webhooks) to your agent the same way: reads run freely,
writes stay off until you turn them on and then ask every time, the model sees a filtered copy and you keep the
whole answer. Both can be added to the same Claude Code.

This project is not affiliated with ZapSign. ZapSign publishes its own official MCP server as
[mcp-server-zapsign](https://www.npmjs.com/package/mcp-server-zapsign).

What a write looks like in Claude Code:

```
MCP server “zapsign-prod” requests your input
Send create_document to ZapSign PRODUCTION?
"Services 2026" from "services.pdf" (PDF, 82 KB) in "/Users/ana/Contracts"
Signers (2): "Ana López" <ana@example.com>, "Luis Gómez" +52 9991234567
Also (3): lang "es", folder_path "/2026", per signer auth_mode

  Accept  ❯ Decline
```

## Requirements

- Node.js 22 or newer.
- A ZapSign API token for each environment you use: sandbox, production or both
  (ZapSign: Settings → Integration → ZapSign API).

## Install

Pick one:

- **As a Claude Code plugin** (the shortest way in Claude Code). In a session, add this repository as a
  marketplace and install the plugin from it:

  ```
  /plugin marketplace add blancruzj/zapsign-mcp
  /plugin install zapsign-mcp@zapsign-mcp
  ```

  The plugin adds both servers, `zapsign-sandbox` and `zapsign-prod`, started from npm at the plugin's
  version, so skip step 2 of the setup. Each server takes its token from the environment Claude Code starts
  in (`ZAPSIGN_SANDBOX_TOKEN`, `ZAPSIGN_PROD_TOKEN`); without it, on macOS, from the Keychain (step 1).
  The plugin sets no permission rules or sandbox settings: step 3 still applies, with the plugin's example
  file. While the plugin is on, Claude Code also puts the repository's `bin/` on the PATH of its shell, so
  `zapsign-mcp.js` can run from a Bash command; such a command stays in the sandbox of step 3, which keeps
  shell commands away from ZapSign's API (see [Limits](#limits)).
- **From npm.** Nothing to download by hand: Claude Code starts the server with
  `npx -y zapsign-mcp@1.3.0 <environment>`, which fetches that exact version the first time and reuses it
  after that. The version is pinned on purpose: a new release runs only when you change the number.
  Every version on [npm](https://www.npmjs.com/package/zapsign-mcp) from 1.0.1 on is built from this
  repository by GitHub Actions and goes live only after its maintainer approves it with 2FA.
- **As a VS Code plugin** (both servers at once, like the Claude Code plugin):

  [![Install the zapsign-mcp plugin in VS Code](https://img.shields.io/badge/VS_Code-Install_the_zapsign--mcp_plugin-0098FF?style=flat-square)](https://vscode.dev/redirect?url=vscode%3A%2F%2Fchat-plugin%2Finstall%3Fsource%253Dblancruzj%252Fzapsign-mcp%2526plugin%253Dzapsign-mcp)

  VS Code reads this repository's plugin as it is (agent plugins, in preview): turn on
  `chat.plugins.enabled` in its settings first. Each write asks with a form.
- **As a Cursor plugin** (both servers at once). Once it is listed in
  [Cursor's marketplace](https://cursor.com/marketplace), install it from there. Until then:
  `git clone https://github.com/blancruzj/zapsign-mcp ~/.cursor/plugins/local/zapsign-mcp`, then run
  **Developer: Reload Window**. Each write asks with a form.
- **In Cursor or VS Code, one server at a time.** One click with the buttons in [Other clients](#other-clients).
- **From source.** Clone the repository and start the server with Node; update it with `git pull`.

  ```sh
  git clone https://github.com/blancruzj/zapsign-mcp.git ~/zapsign-mcp
  ```

  Then, in the commands below, use `node ~/zapsign-mcp/bin/zapsign-mcp.js sandbox` in place of
  `npx -y zapsign-mcp@1.3.0 sandbox`.

## Setup

### 1. Give it your token

Each environment reads its own variable, `ZAPSIGN_SANDBOX_TOKEN` or `ZAPSIGN_PROD_TOKEN`, and never the
other's. The token is read when a tool is called, not when the server starts.

On macOS you can keep the token in the Keychain instead of in a configuration file. The server reads it from
there when the variable is not set:

```sh
security add-generic-password -s zapsign-mcp-sandbox -a "$USER" -w   # asks for the sandbox token
security add-generic-password -s zapsign-mcp-prod -a "$USER" -w      # asks for the production token
```

### 2. Add it to Claude Code

One server per environment, named `zapsign-sandbox` and `zapsign-prod` (the permission rules below use
these names):

```sh
# With the token in the Keychain (macOS)
claude mcp add --scope user zapsign-sandbox -- npx -y zapsign-mcp@1.3.0 sandbox
claude mcp add --scope user zapsign-prod -- npx -y zapsign-mcp@1.3.0 prod

# With the token in a variable (any system). Claude Code keeps it in ~/.claude.json.
claude mcp add --scope user zapsign-sandbox -e ZAPSIGN_SANDBOX_TOKEN=your-token -- npx -y zapsign-mcp@1.3.0 sandbox
```

The skills need Claude Code 2.1.331 or newer, and tasks 2.1.304. An older version works with the tools
alone. In `claude -p` nobody can answer a form, so a write that must be approved is not sent.

### 3. Add the permission rules and the sandbox

Merge [`examples/claude-settings.json`](examples/claude-settings.json) into `~/.claude/settings.json`; with
the plugin, merge [`examples/claude-settings-plugin.json`](examples/claude-settings-plugin.json) instead,
since Claude Code names a plugin's tools `mcp__plugin_zapsign-mcp_zapsign-sandbox__…`:

- `permissions.allow`: Claude Code does not ask before this server's tools, because the server does. Without
  these rules you would answer twice: Claude Code's own prompt, with every argument, and then the form.
  **Coming from 1.1.0 or earlier?** Remove the `ask` rules of these servers from your settings: an `ask`
  rule wins over an `allow` rule.
- `permissions.deny`: the agent's file tools may not read the log folder, and WebFetch may not reach
  ZapSign's API.
- `sandbox`: turns on Claude Code's [Bash sandbox](https://code.claude.com/docs/en/sandboxing). No shell
  command, and no program one starts (a Python or Node script included), can read the log folder or reach
  ZapSign's API, even with your token in hand. `autoAllowBashIfSandboxed: false` keeps Claude Code asking
  before commands as it did: without it, turning the sandbox on lets every sandboxed command run unasked.

**Keep the `deny` rules and the `sandbox` block**: without them the agent can open the unfiltered answers,
or call ZapSign without this server. If you set `XDG_STATE_HOME`, change the log path in both to
`$XDG_STATE_HOME/zapsign-mcp`.

The sandbox also limits what every other command can do: by default it writes only in the working folder
and the temporary one, and a host it has not reached before asks once per session. Widen it with
`sandbox.filesystem.allowWrite` and `sandbox.network.allowedDomains`; `deniedDomains` still wins over them.

## How much it asks

Each environment has a variable that says which writes ask you first:

| Value | What asks |
| --- | --- |
| `all` (the default) | Every write |
| `destructive` | Only the 11 that delete, cancel, block or sign for someone, and `download_documents`, which shows the agent what the filter hides |
| `none` | Nothing |

```sh
claude mcp add --scope user zapsign-sandbox -e ZAPSIGN_SANDBOX_APPROVAL=destructive -- npx -y zapsign-mcp@1.3.0 sandbox
```

The variables are `ZAPSIGN_SANDBOX_APPROVAL` and `ZAPSIGN_PROD_APPROVAL`; each server reads only its own, once,
when it starts. With the plugin, set them in the environment Claude Code starts in. No tool or argument can
change the level, and a value that is not one of these asks for everything.

**Below `all`, the agent acts on its own.** What it reads in a document, an email or a web page can talk it into
a call, and here a call sends real messages to people, uses credit and can upload a PDF or DOCX from your
computer. With `none` in production it can also cancel or delete documents. Use `none` for the sandbox, and in
production prefer `all`.

At every level the copy before a change and the log are kept, and the log marks each write that did not ask
(`"asked": false`). A client that cannot show forms is offered the writes that need no approval.

The 11 destructive ones: `delete_document`, `delete_signer_groups`, `delete_signer`, `delete_template`,
`delete_webhook`, `delete_webhook_header`, `delete_user`, `reject_document`, `reject_document_by_user`,
`sign_in_batch` and `update_partner_payment_status`.

## Skills

The server offers these over MCP ([Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview)).
In [Claude Code 2.1.331 or newer](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers), type the server's name to
see them, such as `/zapsign-sandbox:send-for-signature`, or ask for the job and Claude loads the one that fits:

| Skill | For |
| --- | --- |
| `send-for-signature` | Sending a PDF, a DOCX or a text to be signed: who signs, how they prove who they are, in what order and where on the page |
| `follow-up-signatures` | Finding what is still pending, who is missing and why, and reminding, extending or fixing it |
| `create-from-template` | Filling a template's variables, for one person or a list |
| `investigate-signature` | Why one document or signer is stuck or failed, and what the reason of a failed identity check means |
| `check-signed-pdf` | Whether every signature is in the PDF itself, and in its place |
| `manage-webhooks` | Registering the events of an environment, moving them to another address and retiring the old ones |
| `recover-missed-webhooks` | Documents signed at ZapSign that the system receiving its webhooks still shows as pending |

They are the files of [`skills/`](skills), the same for every user and environment. They only tell the agent how
to use the tools: every write they lead to still asks as above. Before Claude loads one by itself it may ask
you; **Allow this version** keeps it from asking again until the skill changes. On a Team or Enterprise plan your
organization may have to turn MCP skills on, and `claude -p` does not load them. The plugin also brings them as
its own (`/zapsign-mcp:send-for-signature`), which works without any of that.

## Tools

Reads (run freely):

| Tool | Request |
| --- | --- |
| `get_document` | `GET /api/v1/docs/{doc_token}/` |
| `list_documents` | `GET /api/v1/docs/` |
| `get_document_audit_trail` | `GET /api/v1/docs/signer-log/{doc_token}` |
| `get_signer` | `GET /api/v1/signers/{signer_token}/` |
| `get_signer_validations` | `GET /api/v1/signer-verification-details/{signer_token}/` |
| `list_templates` | `GET /api/v1/templates/` |
| `get_template` | `GET /api/v1/templates/{template_token}/` |
| `get_plan` | `GET /api/v1/info-plan/` |
| `list_users` | `GET /api/v1/users/` |
| `get_partner_plans_csv` | `GET /api/v1/info-plan/partners-csv/` |
| `get_background_check` | `GET /api/v1/checks/{check_id}/` |
| `get_background_check_details` | `GET /api/v1/checks/{check_id}/details/` |
| `get_documents_status` | `GET /api/v1/docs/{doc_token}/` for each of up to 50 documents, 5 at a time: only their states |
| `list_created_webhooks` | None: it reads the registry of the webhooks created with this server |

Writes (in both environments, and each call asks first unless you [chose otherwise](#how-much-it-asks)):

| Tool | Request |
| --- | --- |
| `create_document` | `POST /api/v1/docs/` |
| `create_document_async` | `POST /api/v1/docs/async/` |
| `create_document_from_template` | `POST /api/v1/models/create-doc/` |
| `create_document_from_template_async` | `POST /api/v1/models/create-doc/async/` |
| `add_extra_document` | `POST /api/v1/docs/{doc_token}/upload-extra-doc/` |
| `add_extra_document_from_template` | `POST /api/v1/models/{doc_token}/upload-extra-doc/` |
| `place_signatures` | `POST /api/v1/docs/{doc_token}/place-signatures/` |
| `reorder_envelope_documents` | `PUT /api/v1/docs/{doc_token}/document-display-order/` |
| `resend_notifications` | `POST /api/v1/docs/{doc_token}/resend-notifications-bulk/` |
| `update_document` | `PUT /api/v1/docs/{doc_token}/` |
| `reprocess_document` | `POST /api/v1/docs/{doc_token}/reprocess-doc/` |
| `delete_document` | `DELETE /api/v1/docs/{doc_token}/` |
| `delete_signer_groups` | `DELETE /api/v1/signature-group/{doc_token}/` |
| `reject_document` | `POST /api/v1/refuse/` |
| `reject_document_by_user` | `POST /api/v1/refuse/by-user/` |
| `validate_pdf_signature` | `POST /api/v1/validate-pdf-signature/` (uploads a local PDF) |
| `sign_in_batch` | `POST /api/v1/sign/` |
| `add_timestamp` | `POST /api/v1/timestamp/` |
| `add_timestamp_keeping_signature` | `POST /api/v1/timestamp/no-signature` |
| `add_signer` | `POST /api/v1/docs/{doc_token}/add-signer/` |
| `update_signer` | `POST /api/v1/signers/{signer_token}/` |
| `delete_signer` | `DELETE /api/v1/signer/{signer_token}/remove/` |
| `reset_signer_validation_attempts` | `PUT /api/v1/reset-auth-attempts/{signer_token}/` |
| `create_template` | `POST /api/v1/templates/create` |
| `update_template` | `PUT /api/v1/templates/{template_token}/` |
| `update_template_form` | `POST /api/v1/templates/update-form/` |
| `delete_template` | `DELETE /api/v1/templates/{template_token}/` |
| `create_webhook` | `POST /api/v1/user/company/webhook/` |
| `delete_webhook` | `DELETE /api/v1/user/company/webhook/delete/` |
| `create_webhook_header` | `POST /api/v1/user/company/webhook/header/` |
| `delete_webhook_header` | `DELETE /api/v1/user/company/webhook/header/delete/` |
| `create_user` | `POST /api/v1/users/create-user` |
| `delete_user` | `DELETE /api/v1/users/{user_email}/` |
| `create_background_check` | `POST /api/v1/checks/` |
| `create_partner_account` | `POST /api/v1/partner/company/` |
| `update_partner_payment_status` | `POST /api/v1/partner/update-payment-status/` |
| `repeat_write` | The request of one of the writes above, once for each call of a list you approve in one form |
| `download_documents` | `GET /api/v1/docs/{doc_token}/` and the PDF it links to, for each of up to 25 documents, into a folder of your computer. It changes nothing at ZapSign |

A write takes the request's JSON as `body` and sends it to ZapSign as it is, so every option in
[ZapSign's documentation](https://docs.zapsign.com.br) is available. That includes a document written in
Markdown (`markdown_text`) and signers in groups (`signature_groups`), both through `create_document`; its
description tells the agent about them.

**A file on your computer** goes by its path: `create_document`, `create_document_async` and `create_template` take
an absolute `file_path` (PDF or DOCX; a template only DOCX; `add_extra_document` only PDF), up to 10 MB, in place
of the document in the body. The server checks that the file is what its name says, shows you its name, size and
folder in the form, and sends the very file you approved: if it changes in between, nothing goes.

**Several calls of the same write** need one approval instead of one each: `repeat_write` takes the name of a write
and 2 to 20 calls of it. Every call is checked before you are asked, and one that is wrong stops them all. The
form shows, in its four lines, how many there are, in which account, whether they delete, cost or message
someone, what each one changes, and once what they have in common:

```
Send 4 × reprocess_document to ZapSign PRODUCTION?
Document: "NDA Ana"; "NDA Luis"; "Services 2026"; "Lease 14"
In all: its status signed, send_webhook true, resign_doc false
```

Nothing in it is folded away or counted as "more". Every value that is sent shows whole, in two lines when it
takes them, and only a secret is not shown. How each thing stands (its status) was read and is not sent: without
room for it, it is what goes first; and the folder of a file, which is not sent either, may show only its two
ends. When the calls do not fit, nothing is asked and the agent is told how many do. Two fields that would read
the same are refused, since you could not tell which one is sent.

Your approval is for that very list, once. The calls go one by one, in order, each with the copy it keeps and
its own line in the log, and stop at the first that fails or whose answer the log could not keep; the agent is
told which were done, which failed (or may have arrived without an answer) and which were not sent. It does not
take `sign_in_batch` or `download_documents`, which already take many.

What the calls act on is there by its whole name while it fits. When it does not, what the names share is said
once and each shows what follows, cut short and never so short that two read the same: `Document "Package A…":
3520079…; 3520080…`. One whose name could not be read shows the end of its token. The agent is asked to show you
before, in the chat, the list with the full names and ids. Twelve documents with names like that one fit in a
form.

**The PDFs of your documents.** `download_documents` takes 1 to 25 document tokens and the absolute path of a folder
that already exists, and brings the signed PDFs (or the `original` ones), with the extra documents of each
envelope unless told otherwise. The form says how many documents, into which folder, and that the agent will be
able to read them whole:

```
Download 2 documents (signed, with their extras) from ZapSign PRODUCTION?
Into "/Users/ana/Contracts/signed"
The agent will be able to read the PDFs whole, personal data included.
Documents (2): "NDA Ana", "NDA Luis"
```

- Files are named by the document's token (`<token>-signed.pdf`, `<token>-original.pdf`), with mode `0600`. Nothing
  is written over, and a file gets its name only when it is whole and is a PDF. The limit is 100 MB each.
- They come only from `https://zapsign.s3.amazonaws.com`, where ZapSign keeps them; a file at any other host is
  refused and the answer names the host. That host never gets your API token, and the agent never gets the links.
- The answer says for each file its path, size, SHA-256 and how many signers had signed, or why it did not come.
- It brings what ZapSign has at that moment. A signed PDF exists before everybody has signed, and one was seen
  without its last signature after that: the `check-signed-pdf` skill tells the agent how to look.
- A client that follows tasks gets one as soon as you approve. This server does the work, so closing it stops the
  download: the task then ends as failed and names the files that did come. Cancelling it stops it too. Files
  half way are deleted. In any other client the call waits and says how it goes.

**A background check** takes minutes. A client that follows MCP tasks (Claude Code 2.1.304 or newer) gets a task
that ends with the result of `get_background_check`; it can be closed or restarted meanwhile, since the work is
ZapSign's. Any other client gets the check's id at once, as before.

Tokens and emails that go into a path are checked first, so they
cannot point the request somewhere else.

## What the model sees

[`lib/response-filter.js`](lib/response-filter.js) decides. It lists the keys that may be shown; any other
key keeps its name and shows `[hidden]`, so a field ZapSign adds later is hidden until someone lists it.

- Shown: tokens, states, dates of events, settings, counts, names, emails, an identity document's number.
- Hidden: CPF, CNPJ, RFC, CURP and similar ids (also when written inside a text, with or without
  punctuation), dates of birth, photos and signature images, signing and file links (only the host is shown),
  IP addresses and location, phone fields (the last 4 digits are shown), form answers, background-check
  findings, webhook header values.
- Errors go through the same filter.
- **The exception is `download_documents`.** The filter does not read PDFs: the ones you approve are on your disk as
  ZapSign has them, with names, ids and signatures, and an agent that can read that folder reads all of it.

Known gaps: the signer token is shown, and it is enough to build a signing link. A phone number,
coordinates or a date of birth written inside free text are not masked.

## The log

Every call is kept whole, with its arguments and ZapSign's full answer, in
`$XDG_STATE_HOME/zapsign-mcp/` (by default `~/.local/state/zapsign-mcp/`), in `sandbox/` and `prod/`:

- one JSON line per call, one file per day, kept for 30 days;
- the copy taken before a change is a line of its own (`"sent": false`, the copy in `before`), written
  before the change is sent; the line of the change carries the same `before`;
- folders `0700`, files `0600`;
- `webhooks.jsonl` keeps the id of every webhook created, and is never pruned: ZapSign has no request that
  lists webhooks, and the id is the only way to delete one. `list_created_webhooks` shows it to the agent
  (id, type, date and the URL without its query), and a webhook deleted with `delete_webhook` is marked there.
  It knows nothing of the webhooks created in ZapSign's panel or on another computer;
- `tasks/` holds a small file for each download given as a task: the folder, the names of the files saved and,
  at the end, the answer. They also go after 30 days.

The answer the agent gets names the log entry's id, never the folder. To read an entry whole, run this in your
own terminal with that id:

```sh
npx -y zapsign-mcp@1.3.0 log prod 0a1b2c3d
```

It prints only to a terminal, so a command the agent runs, whose output goes to the agent, gets nothing. That
is a brake and not a barrier (see [Limits](#limits)).

The `Read` deny rule keeps Claude
Code's file tools out of it, and the file commands Claude Code recognises in Bash (`cat`, `head`, `tail`);
the sandbox's `denyRead` closes it to every program a shell command starts.

## Limits

The filter and the approval of each write hold only while the agent goes through this server. With the
example settings, a shell command can neither read the log nor reach ZapSign's API (checked on macOS), and
WebFetch cannot reach the API. They do not stop:

- **Reading the token.** A token in the Keychain can be read with `security find-generic-password`, inside
  the sandbox too: it asks a system service, not a file. A token given with `-e` sits in `~/.claude.json`.
  The agent can see the token, though it cannot use it against ZapSign from a shell command or WebFetch.
- **A command you let out of the sandbox.** When a command fails inside it, Claude can ask to run it
  unsandboxed ("Bash command (unsandboxed)"); if you approve, it runs without these limits.
  `"allowUnsandboxedCommands": false` takes that option away.
- **A made-up terminal.** `zapsign-mcp log` prints a whole entry only to a terminal, and outside the sandbox a
  program can pretend to be one. Inside it, the command cannot read the log folder.
- **Code that runs outside the sandbox,** such as MCP servers and hooks. An agent you let edit their files
  can change what they do. An `Elicitation` hook, for one, can answer this server's forms for you.

## Other clients

The server speaks plain MCP over stdio and works with any client. How a write gets your approval depends
on the client:

- **A client that shows MCP forms (elicitation)**, such as Claude Code, VS Code and Cursor, gets a form from the
  server before each write that must be approved. At most four lines say what is sent and to which account, what
  it acts on (the server asks ZapSign for the name of the document, signer or template), the file or the people
  it brings, and every other field. In Claude Code you answer Accept or Decline; elsewhere there is one
  yes-or-no field, "Send … to ZapSign (sandbox)", which starts at No. The write goes only if you accept.
  Declining, closing the form, leaving it unanswered for 10 minutes or cancelling the call sends nothing. The
  form comes from the server, so allowing the tool in the client ("Always allow", an allowlist) does not skip it.
- **A Claude Code too old to show forms** asks with its own prompt, because the write carries the
  `anthropic/requiresUserInteraction` mark. It is not offered `repeat_write` for writes that ask, nor
  `download_documents` while it asks, since only the server's form shows what they do whole.
- **Any other client** is offered the reads, and only the writes you chose not to be asked for.
  `download_documents` is not a read: such a client gets it only at the level `none`.

**MCP 2026-07-28.** A client that speaks the stateless revision of MCP sends
its protocol version, capabilities and name with every request instead of opening with `initialize`, and
can ask `server/discover` what the server speaks; the server serves both kinds of client from the same
process. In that revision a server no longer sends the client requests, so the form arrives as the answer
to the write itself (`input_required`), and the client calls the tool again with your answer. That answer
counts only for the call it was given for (the same tool, arguments and file), only once, only from the same
server process and only for 10 minutes; anything else sends nothing. A client that cannot show forms is
told that a write needs `elicitation` (error `-32021`). [Skills](#skills) and tasks belong to this revision too.

To add it to Cursor or VS Code in one click (each button adds one server, started from npm at this version):

| | Sandbox | Production |
| --- | --- | --- |
| Cursor | [![Install zapsign-sandbox in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=zapsign-sandbox&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInphcHNpZ24tbWNwQDEuMy4wIiwic2FuZGJveCJdfQ%3D%3D) | [![Install zapsign-prod in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=zapsign-prod&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInphcHNpZ24tbWNwQDEuMy4wIiwicHJvZCJdfQ%3D%3D) |
| VS Code | [![Install zapsign-sandbox in VS Code](https://img.shields.io/badge/VS_Code-Install_zapsign--sandbox-0098FF?style=flat-square)](https://vscode.dev/redirect?url=vscode:mcp/install%3F%7B%22name%22%3A%22zapsign-sandbox%22%2C%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22zapsign-mcp%401.3.0%22%2C%22sandbox%22%5D%7D) | [![Install zapsign-prod in VS Code](https://img.shields.io/badge/VS_Code-Install_zapsign--prod-0098FF?style=flat-square)](https://vscode.dev/redirect?url=vscode:mcp/install%3F%7B%22name%22%3A%22zapsign-prod%22%2C%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22zapsign-mcp%401.3.0%22%2C%22prod%22%5D%7D) |

- **The token.** The buttons put none in the client's settings. On macOS the server reads it from the
  Keychain ([step 1](#1-give-it-your-token)); elsewhere, add `ZAPSIGN_SANDBOX_TOKEN` or `ZAPSIGN_PROD_TOKEN`
  to the server's `env` after installing.
- **A mode that answers for you.** A client mode that answers questions on its own, such as VS Code's
  Autopilot, may answer these forms too. Keep it off while you use the writes.
- **The log.** These clients have no rule like those of [step 3](#3-add-the-permission-rules-and-the-sandbox).
  Keep their agent out of the log folder, where the answers are whole:
  - Cursor: copy [`examples/cursor-sandbox.json`](examples/cursor-sandbox.json) to `~/.cursor/sandbox.json`
    (or add its keys to yours). `"readBoundary": "workspace"` makes the agent ask before it reads a file
    outside the project, and `networkPolicy.deny` keeps its sandboxed commands away from ZapSign's API.
  - VS Code: its agent's file tools read only inside the workspace. Do not add the log folder to
    `chat.additionalReadAccessFolders`, and turn on agent sandboxing for terminal commands.

  Claude Code with the example settings is still the setup that closes it fully.

## A read-only production

Both servers take writes. To keep production to reads, add `readOnly: true` to `prod` in `ENVIRONMENTS` in
[`bin/zapsign-mcp.js`](bin/zapsign-mcp.js) (running from source): the `prod` server then offers no write
tool and refuses one if called.

## Development

```sh
npm test
```

The tests never reach ZapSign or the Keychain. `tests/zapsign-collection.json` lists every request the
server must have a tool for: the Postman collection's, and the ones only the documentation has.

The [evals](evals/README.md) check with a real model that each tool, skill and task is used as it should.
A pull request runs those of what it changes for the model, and a release runs them all.

### Releasing

1. In a pull request, set the new version in `package.json`, in `server.json` (twice), in
   `.claude-plugin/plugin.json` (its `version` and both `npx` commands), in `.cursor-plugin/plugin.json`,
   in `mcp.json` (both `npx` commands, which Cursor's and VS Code's plugins start), in the README's `npx`
   commands and in its install buttons (the failing test prints the links for the new version). The
   tests fail until all of them agree.
2. Once it is merged, publish a GitHub release whose tag is `v` and that version, such as `v1.3.0`. The
   plugin follows `main`, so its users can update to a version npm does not have yet: release and approve
   soon after the merge.
3. The [`publish`](.github/workflows/publish.yml) workflow checks the tag against the version, runs every
   eval and the tests, and stages the version on npm through npm's trusted publishing (no token). The evals
   need the repository's secret `ANTHROPIC_API_KEY`, a key of the [Claude Console](https://platform.claude.com)
   with credit: without it nothing is staged. If an eval fails nothing is staged either; running the job
   again plays only what had not passed.
4. Approve the staged version on [npmjs.com](https://www.npmjs.com/package/zapsign-mcp) with 2FA. Only
   then does it go live, and the workflow lists it in the
   [MCP Registry](https://registry.modelcontextprotocol.io). It waits an hour for the approval; after
   that, approve and re-run its `mcp-registry` job.

## License

[MIT](LICENSE)
