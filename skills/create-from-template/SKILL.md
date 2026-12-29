---
name: create-from-template
description: Create documents from a ZapSign template and fill in its variables, one or many at a time. Use it for a document the user sends often, such as an NDA or an offer letter, or for a list of people.
---

# Create documents from a template

## 1. Find the template

`list_templates`, then `get_template` with its token. That gives its name, its language and its `inputs`: the variables to fill, each with its `variable` (such as `{{NAME}}`), its label and whether it is required.

If there is no template that fits, `create_template` makes one from a DOCX on this computer: pass its path in `file_path`, and write the variables in the DOCX between double braces.

## 2. Match the data to the variables

Make a table with each variable and the value you will use, and show it to the user when anything was guessed. Copy each variable exactly as the template has it, braces included. A label can differ from its variable, so go by the variable.

Leave nothing required empty. If the signer should fill in the rest, set `signer_has_incomplete_fields: true` and ZapSign shows them the form.

## 3. Create it

```json
{
  "body": {
    "template_id": "…",
    "signer_name": "Ana López",
    "signer_email": "ana@example.com",
    "send_automatic_email": true,
    "data": [
      { "de": "{{NAME}}", "para": "Ana López" },
      { "de": "{{DATE}}", "para": "January 5, 2027" }
    ]
  }
}
```

- `answers` in the result lists the variables ZapSign filled. If one is missing there, its name did not match. The values are hidden from you: the user sees them in the document.
- It takes one signer. Add the others afterwards with `add_signer`, using the `token` of the new document.
- The document gets the template's name. To give it its own, such as "NDA - Ana López", use `update_document`.

## 4. Many at once

- Create the first one alone, read it back with `get_document`, and have the user look at it in ZapSign. Go on only when they say it is right.
- Then the rest with `repeat_write`: one call per person, and the user approves the list in one form. It shows every call whole, so it takes fewer when each one brings many variables of its own: when it says how many fit, send them in lots of that many. Put something that identifies the row in `external_id`, so that a run that stops half way can go on: `list_documents` with that `external_id` says whether it exists already.
- If a call gets no answer, look for its `external_id` before you send it again.
- End with a table: person, document token, created or not, and why not.
