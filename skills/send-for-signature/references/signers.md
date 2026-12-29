# Options of a signer

Each item of `signers` in `create_document`, and the body of `add_signer` and `update_signer`.

## How they prove who they are: `auth_mode`

| Value | The signer |
| --- | --- |
| `assinaturaTela` | draws their signature |
| `tokenEmail` | types a code sent to their email |
| `tokenSms` | types a code sent by SMS |
| `tokenWhatsapp` | types a code sent by WhatsApp |
| `assinaturaTela-tokenEmail` | draws, and types the code from their email |
| `assinaturaTela-tokenSms` | draws, and types the code from an SMS |
| `assinaturaTela-tokenWhatsapp` | draws, and types the code from WhatsApp |
| `certificadoDigital` | signs with a digital certificate |

A mode with an email code needs `email`; one with SMS or WhatsApp needs `phone_country` (digits only: `52`, `55`, `57`) and `phone_number`.

More proof, when the user asks for it:

- `require_selfie_photo` and `require_document_photo`: the signer takes a photo of themselves, or of their identity document.
- `selfie_validation_type`: ZapSign checks who they are, and charges for it by the account's plan.
  - `liveness-NXCD`: a short video proves they are a live person.
  - `liveness-document-match`: the same, and their face is compared with their identity document.
  - `identity-verification-global`: the identity document is also checked to be authentic. Any country.
  - `face-match-and-datavalid`: checked against Brazil's government data. Brazil only, and it needs the signer's `cpf`.

## How they hear about it

All of these are off unless set to true:

- `send_automatic_email`: ZapSign emails the request.
- `send_automatic_whatsapp`: ZapSign sends it by WhatsApp, which is charged.
- `send_automatic_whatsapp_signed_file`: ZapSign sends the signed file by WhatsApp, which is charged.
- `custom_message`: a text for the request. For WhatsApp it must be a single line.

`disable_signer_emails: true` in the document's body turns off the emails to its signers.

## Order and groups

- One after another: `signature_order_active: true` in the document's body, and `order_group` 1, 2, 3… on the signers. Those with the same number sign at the same time.
- "Any two of these three": `signature_groups` in the document's body, each `{ "order_group": 1, "title": "Board", "minimum_signatures_required": 2 }`. Every signer must be in a group and the numbers must run without gaps.

## Their name, email and phone

`lock_name`, `lock_email` and `lock_phone` keep the signer from changing what you filled in. `blank_email` and `blank_phone` do not ask them for it. `hide_email` and `hide_phone` leave it out of the signatures report.
