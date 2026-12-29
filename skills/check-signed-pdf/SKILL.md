---
name: check-signed-pdf
description: Check in the PDF itself whether every signature of a ZapSign document is there and in its place. Use it when the user wants to be sure that a signed file is complete, or doubts where the signatures went.
---

# Check a signed PDF

ZapSign says who signed. This is about whether the file shows it.

## 1. Bring the file

1. `get_document`: how many signers there are, how many have `signed`, and the anchor of each in `signature_anchor_text` and `rubrica_anchor_text` when they were used.
2. `download_documents` with the token and a folder the user agreed to. The user approves it knowing that you will read the PDF whole. Keep the `sha256` and the `signed` count of each file.

If signers are missing, the file is not final. Say so and stop there, unless the user wants to see how it goes.

## 2. Look at the pages

Use the PDF tools of this computer. See which there are, with `command -v pdftotext pdftoppm` for example. If there are none, say so and give the user the path of the file: do not write a PDF reader of your own, it will miss some of the text.

- `pdftotext -bbox file.pdf out.html` gives each word with its page and position. Look there for the anchors.
- `pdftoppm -r 100 -png -f 3 -l 3 file.pdf page` makes an image of page 3. Look at it.

What to take from each:

- **The anchor's text stays in the PDF after signing**, usually in white. Finding it does not mean that the signature is missing. It tells you the page and the place to look at.
- Only the image of the page tells whether there is a signature in that place. Look at every place where there should be one: an anchor that appears three times is signed three times.
- **The digital signature of the file does not prove that the visible ones are all there.** It says that the file has not changed since it was sealed, whatever it lacked then.

## 3. When one is missing

A PDF has been seen that was saved before it had the last signature, although ZapSign said that everybody had signed.

1. Compare: who is `signed` in `get_document`, and whose signature you see in the pages.
2. Wait a few minutes and download it again into another folder, since nothing is written over. Compare the `sha256`. If it changed, check the new file.
3. If it is the same and the signature is still missing, tell the user which one and on which page. `reprocess_document` with `{ "resign_doc": true, "send_webhook": false }` makes the signed PDF again. Propose it; do not send it on your own. Then download it once more.

## 4. Answer

For each document: complete or not, how many signatures you saw of how many there should be, and page by page what is missing. Say what you could not check.

Do not copy what the PDF holds about people into your answer: no ids, addresses, birth dates or amounts. Name a signer only to say whose signature is missing. Ask the user whether to keep or delete the files when you finish.
