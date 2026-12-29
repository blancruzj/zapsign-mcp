---
name: investigate-signature
description: Find out why one ZapSign document or signer is stuck or failed, such as a rejected identity check, a signer who cannot get in or a document nobody can finish. Use it when the user asks what happened with a signature.
---

# Find out what happened with a signature

You end with what happened, what proves it and what can be done. Every step here only reads.

## 1. Read in this order

1. `get_document`: its `status`, whether it was deleted, and each signer with their `status`, `times_viewed`, `first_opened_at` and `signed_at`. An extra document of an envelope has only a name and a `parent_doc_token`: read that one instead.
2. `get_signer_validations`, with the token of each signer who has not signed and must prove who they are: every check they went through, its `status` and, when it failed, its `reason`.
3. `get_document_audit_trail`: what each person did and when. Use it to put the facts in order and to settle what the first two leave open.

`get_document` does not give the deadline. Look for it in `get_document_audit_trail`, where it shows now and then. If it is not there, say that ZapSign does not show it, not that there is none.

Stop when the cause is clear. The three together cost little, so read them all when it is not.

## 2. What the document says

| What you see | What it means |
| --- | --- |
| `signature_order_active` and an earlier group unfinished | The later signers cannot sign yet. Look at who is first |
| Status `new`, never opened | The person has not opened the link. The message may not have reached them |
| Status `link-opened` | They opened it and did not finish. The checks or the audit trail say where they stopped |
| The audit trail shows a deadline, and it has passed | It can no longer be signed as it is |
| Status `recusado` | It was refused or cancelled. The audit trail says who and when |

## 3. What a failed check says

These reasons have been seen, and this is what they mean:

| `reason` | In plain words | What usually helps |
| --- | --- | --- |
| `attempted_deceit_device_screen_used` | The photo was of a screen, not of the real document or person | Try again with the physical document in hand, not a picture of it on another phone |
| `signer_name_does_not_match` | The name on the identity document is not the name ZapSign has for the signer | Compare both. If ZapSign has it wrong, `update_signer` before they try again |
| `presented_document_tampered_document_similarity_to_specimen` | The photo of the document does not look enough like a genuine one of its kind | Another photo: the whole document, flat, in good light, without glare or a cover |
| `person_showing_the_document_does_not_match_document_photo` | The face of the person is not the face on the document | The signer must do it in person, with their own document |

They say what the system decided, not that anybody tried to cheat. Do not accuse the signer: a bad photo gives the same reasons.

For any other reason, give its name as it came and say that you do not know what it means. Do not work it out from the words in it.

After three failures the signer is blocked. `reset_signer_validation_attempts` lets them try again and the new checks are charged, so propose it and wait. A signer with attempts left does not need it.

## 4. Tell the user

- Who is stopping the document and since when.
- The cause, and the field or event that shows it. Say what you do not know.
- What to do, as one proposal. To carry it out, follow `follow-up-signatures`.

Leave out ids, birth dates and whatever else the answer does not need.
