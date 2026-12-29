---
name: send-for-signature
description: Send a PDF, a DOCX or a text for signature with ZapSign. Use it when the user wants someone to sign a contract or any document that is not a ZapSign template yet.
---

# Send a document for signature

You end with a document in ZapSign, its signers, and one signing request per signer. The tools are those of the ZapSign server that gave you this skill.

## 1. Know which account you are on

A server named `zapsign-sandbox` is for tests: its documents have no legal value. `zapsign-prod` is the real account: people receive real messages and each document uses credit. If both are connected and the user did not say which, ask.

## 2. Settle these before you call anything

- **The document.** One of: a file on this computer, a public link, or a text you write in Markdown.
- **Who signs.** For each person, a name, and an email or a phone. Never make up a contact.
- **How each one hears about it.** By default nobody is notified. Set `send_automatic_email` or `send_automatic_whatsapp` per signer, or tell the user they will have to share the links themselves.
- **The language** of the signing page: `pt-br` is the default, so set `lang` to `es` or `en` when that is what the signers read.

Ask only for what is missing. Choose sensible values for the rest and say which you chose.

## 3. Create it

Call `create_document` once.

- File on this computer: pass its absolute path in `file_path` (PDF or DOCX, up to 10 MB). Do not read it and do not convert it to base64.
- Link: `url_pdf` or `url_docx` in the body.
- Text: `markdown_text` in the body.

```json
{
  "file_path": "/Users/ana/Contracts/services.pdf",
  "body": {
    "name": "Services agreement 2026",
    "lang": "es",
    "date_limit_to_sign": "2026-12-31",
    "reminder_every_n_days": 3,
    "signers": [
      { "name": "Ana López", "email": "ana@example.com", "auth_mode": "assinaturaTela-tokenEmail", "send_automatic_email": true },
      { "name": "Luis Gómez", "phone_country": "52", "phone_number": "9991234567", "auth_mode": "assinaturaTela-tokenWhatsapp", "send_automatic_whatsapp": true }
    ]
  }
}
```

For how strictly each person proves who they are, signing order, groups and required selfies, read [references/signers.md](references/signers.md).

If the document must be signed in a set place, read [references/placement.md](references/placement.md) before creating it: anchors have to be in the file.

A large file can go through `create_document_async`, which takes the same arguments and answers before ZapSign has finished.

## 4. Check what was made

Read it back with `get_document`, using the `token` in the answer, and compare: the name, the number of signers, the email of each and the deadline. Tell the user the document's name, who was notified and by what means, and its token.

Signing links are hidden from you on purpose. If the user needs one, they will find it in ZapSign or in the server's log.

## If something is wrong

- A signer's email or phone: `update_signer`, as long as they have not signed.
- Somebody missing: `add_signer`.
- The document itself: it cannot be replaced. `delete_document`, or `reject_document` to leave it on record as cancelled, and create it again.
- No answer to `create_document`: it may have arrived. Look in `list_documents` before you send it again, or the signers will get two.
