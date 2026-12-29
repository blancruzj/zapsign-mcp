---
name: follow-up-signatures
description: Find ZapSign documents that are still waiting for a signature, see who is missing and why, and move them forward. Use it for reminders, deadlines, wrong contacts and signers whose identity check failed.
---

# Follow up on pending signatures

## 1. Find what is pending

`list_documents` with `status: "pending"` and either `sort_order: "desc"` or a whole range, `created_from` with `created_to`. Without `sort_order` the oldest come first, and one date alone is refused. Narrow it with `folder_path`, `created_by` or `external_id` when the user said which documents.

It gives one page at a time: keep asking for the next `page` while the answer has a `next`. When `count` says there are many pages, agree on a range of dates with the user before reading them all.

Not every row is a pending document:

- `deleted: true` is a document someone deleted. Leave it out: its `status` is the one it had.
- An extra document of an envelope is a row of its own and stays `pending` even when its envelope was signed or cancelled. The list does not say which rows are extras. `get_documents_status` does: an extra comes with the status of its envelope in `extra_document_of`. Go by that one, and count the envelope once.

The list does not say who is missing. `get_documents_status` does, for up to 50 documents at a time. Read with `get_document` only the ones you need more about.

## 2. Say who is missing

For each document give its name, its age in days, its deadline when you can find it, and the signers who have not signed, by name (`get_document` gives the names). A signer's `status` is `new` when they have not opened it, `link-opened` when they have, and `signed` when done; `times_viewed` and `last_view_at` say how often and when.

`get_document` does not give the deadline. Look for it in `get_document_audit_trail`, where it shows now and then, for the documents the user cares most about. If it is not there, say that ZapSign does not show it, not that there is none.

Put them in this order: past or near a deadline you know, then the oldest.

What that tells you:

- Never opened: the message may not have arrived. Check the email or phone with the user before reminding.
- Opened and not signed: something stopped them. `get_document_audit_trail` shows what they did, event by event.
- Failed an identity check: see step 4.

With `signature_order_active`, only the first group that has not finished can sign. The others are not late.

## 3. Move it forward

Propose the actions as one list and let the user choose. Then:

| The problem | The tool |
| --- | --- |
| They forgot | `resend_notifications`: reminds everyone who has not signed. |
| Wrong email or phone | `update_signer` with the right one, then remind |
| The deadline is close | `update_document` with a new `date_limit_to_sign` (YYYY-MM-DD) |
| The deadline passed | The same. If ZapSign refuses, the document has to be created again |
| The wrong person | `add_signer` for the right one, then `delete_signer` |
| It is no longer needed | `reject_document`: cancels it and keeps the record |

ZapSign makes you wait between reminders. A 429 says how long is left: tell the user and do not try again in a loop. An answer with `failed_signers` names who could not be reminded and why.

The same action on several documents goes in one `repeat_write`, so that the user approves the list once. It stops at the first that fails: read which were done before you send the rest.

Do not remind people in production just because a document is old. The user decides.

## 4. When an identity check failed

`investigate-signature` goes through this in detail. In short:

1. `get_signer_validations` with the signer's token: which check failed and its reason.
2. Tell the user what it means, as `investigate-signature` has it. For a reason that is not in its table, give its name as it came and say that you do not know what it means.
3. After three failures the signer is blocked. `reset_signer_validation_attempts` gives them three more. The new checks are charged, so say so first. A 400 answer means they still have attempts left.
