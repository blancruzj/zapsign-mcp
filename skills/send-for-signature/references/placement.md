# Where a signature goes

Set it only when the user cares where the signatures go, for example on the line of a contract. There are two ways.

## Anchors: when you can edit the file

Write a text in the file where the signature goes, in white so that it does not show, one per signer: `<<signer1>>`, `<<signer2>>`. Then give each signer that text:

- `signature_placement`: the signature with its details.
- `rubrica_placement`: the bare signature, for initials on each page.

```json
{ "name": "Ana López", "email": "ana@example.com", "signature_placement": "<<signer1>>", "rubrica_placement": "<<initials1>>" }
```

An anchor that appears several times is signed in every place.

## Coordinates: when the file is what it is

Create the document first, take each signer's `token` from the answer, then call `place_signatures`:

```json
{
  "doc_token": "…",
  "body": {
    "rubricas": [
      { "signer_token": "…", "type": "signature", "page": 0, "relative_position_left": 60, "relative_position_bottom": 12, "relative_size_x": 20, "relative_size_y": 9 }
    ]
  }
}
```

- `page` counts from 0.
- The rest are percentages of the page, from its bottom left corner. Position plus size may not pass 100 in either direction.
- `type` is `signature`, or `visto` for initials.
- Each call replaces every placement made before, so send all of them together. An empty list removes them.

To see the page, `download_documents` with `version: "original"` brings the file to a folder, if the user approves it, and the PDF tools of this computer make an image of it. Without that you cannot see it: say where you put each signature and ask the user to look at it in ZapSign before it is signed.
