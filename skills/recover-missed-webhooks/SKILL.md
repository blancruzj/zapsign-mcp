---
name: recover-missed-webhooks
description: Recover documents that ZapSign shows as signed and the system that receives its webhooks still shows as pending. Use it when a notice never arrived, a receiver was down, or both sides do not agree.
---

# Recover missed webhooks

ZapSign tells another system that a document changed by calling a webhook. When that call is lost, the document is signed at ZapSign and pending in the other system. ZapSign can send the notice again. Nobody has to sign again.

## 1. Make sure that it was missed

1. `get_documents_status` with the tokens in question. Go on only with the ones ZapSign says are `signed`. An extra document of an envelope goes by the status of its envelope.
2. Compare the date of the last `signed_at` with the present. A notice can come late: if the signature is from a few minutes ago, wait and look again.
3. Check that the receiver works now, with the user or in its own log: is it up, does it answer 2xx, which address does it have? Sending a notice again to a receiver that is down loses it again.
4. `list_created_webhooks` shows whether a webhook for that event was created with this server. If it is not there, ask the user to look in ZapSign's panel. ZapSign may have disabled it after many failures (see `manage-webhooks`).

## 2. When sending it again does not help

- The receiver ignores documents it has already closed, or does not process the same event twice. Ask before you send.
- What is missing was never in the envelope, such as a file or a field. The notice carries what the document has and nothing else.

In both cases the fix is in the other system: say so and stop.

**Never create the document again** to make the notice go out. It would be another document, and everybody would have to sign it again.

## 3. One first

Send one, and only one:

```json
{ "doc_token": "…", "body": { "send_webhook": true, "resign_doc": false } }
```

with `reprocess_document`. Both fields are needed as they are: `resign_doc: true` would make the signed PDF again, and an empty body does nothing. It runs in the background, so the answer only says that it was asked for.

Then look at the receiver, not at ZapSign: did the notice arrive, and did the document change there? Give it a few minutes. If it did not, find out why before you send any other.

## 4. Then the others

Use `repeat_write` with `reprocess_document` and the rest of the tokens, in lots that fit in its form. The user approves each lot once. Check the receiver after each lot.

End with a table: document, state at ZapSign, state at the receiver before and after. Name the ones that are still pending and what you know of each.
