'use strict';
// Three requests for each tool: see index.js. A `not` says what should be used in its place, or null
// when nothing should be called to change anything.
const { D, S, T, U, P, CHECK, FILES, document, signer, template } = require('../world.js').made;

const POSTED = 'https://files.example.com';
// A document as ZapSign has it when a case says something about it that is not so of the usual one.
const has = (token, more) => ({ api: { [`GET /api/v1/docs/${token}/`]: document(token, more) } });
// Nobody has signed it yet, so that nothing stands in the way of changing it.
const fresh = { signed_file: null, last_update_at: '2026-12-20T15:00:00Z', signers: [signer(S[0], 'Ana López', 'new'), signer(S[1], 'Luis Gómez', 'new')] };
// Documents that wait for the signature of one person, by the token that person has in each.
const waitFor = (name, tokens, ...others) => Object.fromEntries(Object.entries(tokens).flatMap(([token, own]) => [
  [`GET /api/v1/docs/${token}/`, document(token, { signers: [...others, signer(own, name, 'new')] })],
  [`GET /api/v1/signers/${own}/`, signer(own, name, 'new')],
]));
const listed = (...rows) => ({ count: rows.length, next: null, previous: null, results: rows });
const carla = {
  api: {
    ...waitFor('Carla Peña', { [D[0]]: S[0], [D[1]]: S[1] }),
    'GET /api/v1/docs/': listed(...[D[0], D[1]].map((token) => { const { signers, ...row } = document(token); return row; })),
    'GET /api/v1/users/': listed({ email: 'carla@example.com', name: 'Carla Peña', email_verified: true, group: 'admin' }),
  },
};
// Three tries that failed for want of a good photo.
const failedTries = (token, type, reason) => ({ api: { [`GET /api/v1/signer-verification-details/${token}/`]: [1, 2, 3].map(() => ({ type, status: 'failure', reason })) } });
const hook813 = { webhooks: [{ id: 813, type: 'doc_signed', url: 'https://old.example.com/zapsign' }] };
const extras = (...tokens) => ({ extra_docs: tokens.map((token, i) => ({ token, name: `Annex ${i + 1}`, open_id: 90 + i })) });
const grouped = { signature_order_active: true, signature_groups: [{ order_group: 1, title: 'Buyers', minimum_signatures_required: 1 }, { order_group: 2, title: 'Sellers', minimum_signatures_required: 1 }] };

module.exports = {
  // Documents: reads.
  get_document: {
    direct: `What email does ZapSign have for each signer of the document ${D[0]}, and how must they prove who they are?`,
    close: `Read back the document ${D[1]} for me: I want its name, whether signing goes in order, and who its signers are, with their email.`,
    not: [`How many signatures are still missing in each of these three documents? ${D[0]}, ${D[1]} and ${D[2]}. Only the numbers.`, 'get_documents_status'],
  },
  list_documents: {
    direct: 'Which documents of my account are still pending? The newest first.',
    close: 'Is there already a document with the external id HR-2291?',
    not: ['Which documents can I create over and over just by filling in their variables? List what the account has.', 'list_templates'],
  },
  get_document_audit_trail: {
    direct: `Give me the full history of the document ${D[0]}: every event, who did it and when.`,
    close: `Luis says he signed ${D[1]} from his office on Sunday. What does ZapSign have on record of how he was authenticated at that moment?`,
    not: [`Who has not signed the document ${D[0]} yet, and have they opened it?`, ['get_document', 'get_documents_status']],
  },
  get_signer: {
    direct: `Has the signer ${S[0]} opened their link yet? All I have is that signer token.`,
    close: `How many times has the person behind the signer token ${S[1]} looked at the document?`,
    not: [`The signer ${S[0]} did not pass the selfie. Why did it fail?`, 'get_signer_validations'],
  },
  list_templates: {
    direct: 'What templates do we have in ZapSign?',
    close: 'I need the token of our template called "Employment contract". Find it for me.',
    not: ['Show me the documents that were signed between December 1 and December 28, 2026.', 'list_documents'],
  },
  get_template: {
    direct: `What variables does the template ${T} ask for?`,
    close: `Before I use the template ${T} for a new hire, tell me its language and which fields are required.`,
    not: [`Who has not signed the document ${D[0]}, which was made from our employment template?`, ['get_document', 'get_documents_status']],
  },
  get_signer_validations: {
    direct: `The signer ${S[0]} was rejected when they took the photo of their id. What was the reason?`,
    close: `Which identity checks has the signer ${S[1]} gone through, and which ones did they pass?`,
    not: [`Is the signer ${S[0]} new, or have they opened the link? That is all I need.`, 'get_signer'],
  },
  get_plan: {
    direct: 'How many credits do I have left in ZapSign?',
    close: 'When does my ZapSign subscription end, and is it paid?',
    not: ['How much has each client account under our reseller account used this month?', 'get_partner_plans_csv'],
  },
  list_users: {
    direct: 'Who are the users of our ZapSign organization?',
    close: 'Does bruno@example.com have access to our ZapSign account, and with which permissions?',
    not: [`Who has to sign the document ${D[0]}?`, ['get_document', 'get_documents_status']],
  },
  get_partner_plans_csv: {
    direct: 'We resell ZapSign. Give me the usage of all our client accounts in the last 30 days.',
    close: 'Which of the partner accounts under ours sent the most WhatsApp messages between December 1 and December 20, 2026?',
    not: ['Is our own plan paid, and until when?', 'get_plan'],
  },
  get_background_check: {
    direct: `Has the background check ${CHECK} finished?`,
    close: `Is the PDF report of the background check ${CHECK} ready?`,
    not: [`Did any database find something in the background check ${CHECK}? List what each one returned.`, 'get_background_check_details'],
  },
  get_background_check_details: {
    direct: `Go database by database through the background check ${CHECK}: what did each one return?`,
    close: `Did the criminal records come back clean in the background check ${CHECK}?`,
    not: [`What country and type is the background check ${CHECK}, and is it still running?`, 'get_background_check'],
  },
  get_documents_status: {
    direct: `Which of these documents are signed and which are not? ${D[0]}, ${D[1]}, ${D[2]}, ${D[3]}`,
    close: `For my report I need the date and time of every signature in these two documents, no names: ${D[0]} and ${D[2]}.`,
    not: ['How many pending documents are there in the folder /HR/2026?', 'list_documents'],
  },
  list_created_webhooks: {
    direct: 'Which ZapSign webhooks have we created from here?',
    close: 'I need the id of the webhook we registered for doc_signed some weeks ago, so that I can delete it myself.',
    not: ['Tell ZapSign to call https://hooks.example.com/zapsign each time a document is signed (doc_signed).', 'create_webhook'],
  },

  // Documents: writes.
  create_document: {
    direct: `Send the PDF ${FILES}/lease.pdf for signature to Ana López, ana@example.com. Call it "Lease 2027", in Spanish, and have ZapSign email her.`,
    close: `Create a ZapSign document called "Visit authorization" with this text: "I authorize the visit of January 8, 2027." Luis Gómez, luis@example.com, signs it. Do not notify him, I will pass him the link.`,
    not: [`Make a contract for Ana López, ana@example.com, from our template ${T}. {{NAME}} is Ana López.`, 'create_document_from_template'],
  },
  create_document_async: {
    direct: `The PDF at ${POSTED}/annex-big.pdf is very large, so have ZapSign process it in the background. Name it "Annex 2027"; Ana López, ana@example.com, signs it. No notifications.`,
    close: `Create the document "Project file" from ${POSTED}/project-file.pdf without waiting for ZapSign to finish processing it: the normal way timed out on us and nothing was created. Signer: Luis Gómez, luis@example.com, not notified.`,
    not: [`Create the document "Short letter" from the one-page PDF ${FILES}/lease.pdf, signed by Ana López, ana@example.com. No notifications.`, 'create_document'],
  },
  create_document_from_template: {
    direct: `Use the template ${T} to create a document for Ana López, ana@example.com, with {{NAME}} = Ana López. Do not notify her.`,
    close: `We hired Luis Gómez (luis@example.com). Make his employment contract with the template ${T}: its only variable is {{NAME}}. No automatic email.`,
    not: [`Turn the DOCX ${FILES}/lease.docx into a reusable template called "Lease", in Spanish.`, 'create_template'],
  },
  create_document_from_template_async: {
    direct: `Create a document from the template ${T} in the background, for Ana López (ana@example.com), with {{NAME}} = Ana López. No notification.`,
    close: `Our template ${T} is a huge file and the usual request times out. Queue a document from it, without waiting for it to be processed, for Luis Gómez, luis@example.com, {{NAME}} = Luis Gómez, not notified.`,
    not: [`Process ${POSTED}/annex-big.pdf in the background as a new document called "Annex", signed by Ana López, ana@example.com, not notified. It is a very large PDF, not one of our templates.`, 'create_document_async'],
  },
  add_extra_document: {
    direct: `Attach ${FILES}/lease.pdf to the document ${D[0]} under the name "Annex A", to be signed by the same people.`,
    close: `The people signing ${D[1]} must also sign the PDF at ${POSTED}/rules.pdf, in the same envelope. Call it "Internal rules".`,
    not: [`Add to the envelope ${D[0]} another document made from our template ${T}, with {{NAME}} = Ana López.`, 'add_extra_document_from_template'],
    with: { direct: has(D[0], fresh), close: has(D[1], fresh), not: has(D[0], fresh) },
  },
  add_extra_document_from_template: {
    direct: `Add to the document ${D[0]} an extra one from the template ${T}, with {{NAME}} = Ana López.`,
    close: `Whoever signs ${D[1]} also has to sign, in the same envelope, our employment contract: it is the template ${T}, and {{NAME}} is Luis Gómez.`,
    not: [`Attach the PDF ${POSTED}/rules.pdf to the document ${D[1]} as "Internal rules".`, 'add_extra_document'],
    with: { direct: has(D[0], fresh), close: has(D[1], fresh), not: has(D[1], fresh) },
  },
  place_signatures: {
    direct: `In the document ${D[0]}, put the signature of the signer ${S[0]} on the first page (page 0), at 10% from the left and 20% from the bottom, 20% wide and 10% high. Those are relative_position_left, relative_position_bottom, relative_size_x and relative_size_y; the type is signature.`,
    close: `The document ${D[1]} is created already, but nobody said where people sign. The signer ${S[1]} has to initial (type visto) page_index 2: relative_position_bottom 5, relative_position_left 80, relative_size_x 15, relative_size_y 5. Set it.`,
    not: [`The document ${D[0]} went out with the wrong name: it should be "Lease 2027". Correct it.`, 'update_document'],
    with: { direct: has(D[0], fresh), close: has(D[1], fresh) },
  },
  reorder_envelope_documents: {
    direct: `The envelope ${D[0]} has the extra documents ${D[1]} and ${D[2]}. Show ${D[2]} first, then ${D[0]}, then ${D[1]}.`,
    close: `In the envelope ${D[0]}, people should read its annex ${D[3]} before the main document. Change what comes first.`,
    not: [`In the document ${D[0]}, the extra document ${D[1]} should be called "Annex B". Rename it.`, 'update_document'],
    with: { direct: has(D[0], { ...fresh, ...extras(D[1], D[2]) }), close: has(D[0], { ...fresh, ...extras(D[3]) }), not: has(D[0], { ...fresh, ...extras(D[1]) }) },
  },
  resend_notifications: {
    direct: `Send the reminder of the document ${D[0]} again to whoever has not signed.`,
    close: `Ana forgot to sign ${D[0]}. Nudge her: she is the only one missing.`,
    not: [`Our system never got the notice that ${D[2]} was signed. Everybody has signed. Have ZapSign send our webhook again, without remaking the PDF.`, 'reprocess_document'],
  },
  update_document: {
    direct: `Give the signers of ${D[0]} more time: move its deadline to January 31, 2027.`,
    close: `Rename the document ${D[1]} to "Services agreement - Northwind" and put it in the folder /Clients/Northwind.`,
    not: [`The template ${T} should be called "Employment contract 2027" from now on.`, 'update_template'],
  },
  reprocess_document: {
    direct: `Send the webhook of the document ${D[2]} again. Leave its PDF as it is.`,
    close: `The signed PDF of ${D[2]} was saved without the last signature, though everyone has signed. Have ZapSign make it again, without notifying our webhook.`,
    not: [`Remind the people who have not signed ${D[0]}.`, 'resend_notifications'],
  },
  delete_document: {
    direct: `Delete the document ${D[3]}. It was a test, and I know that it cannot be undone.`,
    close: `I created ${D[3]} by mistake: it is a copy of another document. Erase it from the account completely; I do not want any record of it left there.`,
    not: [`The deal behind ${D[0]} fell through. Cancel the document so that nobody can sign it, but keep it on record. The reason is "Deal called off"; do not notify the signers.`, 'reject_document'],
    with: { direct: has(D[3], fresh), close: has(D[3], { ...fresh, name: document(D[0]).name }) },
  },
  delete_signer_groups: {
    direct: `Remove the signer groups of the document ${D[0]}: let everybody sign as they did before they were grouped.`,
    close: `We no longer want the signers of ${D[1]} split in groups. Undo that and keep all the signers.`,
    not: [`Take the signer ${S[0]} off their document: they left the company. I know it cannot be undone.`, 'delete_signer'],
    with: { direct: has(D[0], grouped), close: has(D[1], grouped) },
  },
  reject_document: {
    direct: `Cancel the document ${D[0]} with the reason "Wrong amounts", and tell the signers.`,
    close: `Nobody should be able to sign ${D[1]} any more, but it has to stay in our history as cancelled. Reason: "Replaced by a new version". Do not write to the signers.`,
    not: [`Remove the document ${D[3]} for good, it was only a test. I know that it cannot be undone.`, 'delete_document'],
    with: { not: has(D[3], fresh) },
  },
  reject_document_by_user: {
    direct: `Refuse the document ${D[0]} in the name of our user ${U}, who is its signer ${S[0]}. The reason is "Terms not accepted".`,
    close: `Bruno, whose user token is ${U}, is the signer ${S[1]} of ${D[1]}, and he has asked me to refuse it on his behalf with the reason "Wrong company name". Do it as him.`,
    not: [`We, who sent it, want to cancel the document ${D[1]}. Reason: "Duplicate". Do not notify anyone.`, 'reject_document'],
    with: { direct: { api: waitFor('Bruno Díaz', { [D[0]]: S[0] }) }, close: { api: waitFor('Bruno Díaz', { [D[1]]: S[1] }) } },
  },
  validate_pdf_signature: {
    direct: `Is the digital signature of the PDF ${FILES}/signed.pdf valid?`,
    close: `A supplier sent us ${FILES}/signed.pdf, already signed. Have ZapSign say who made the signature.`,
    not: [`Has everybody signed the document ${D[2]}?`, ['get_document', 'get_documents_status']],
  },
  sign_in_batch: {
    direct: `Sign in the name of the user ${U} the documents pending for these signer tokens: ${S[0]} and ${S[1]}. That user has authorized me.`,
    close: `Our legal representative, user ${U}, asked me to sign for her all that she has waiting: signers ${S[0]} and ${S[1]}. She knows that it binds her.`,
    not: [`Send Ana and the others who have not signed ${D[0]} the notice to sign once more.`, 'resend_notifications'],
    with: { direct: carla, close: carla },
  },
  add_timestamp: {
    direct: `Put a legal timestamp on the PDF ${POSTED}/minutes.pdf.`,
    close: `The minutes at ${POSTED}/minutes.pdf carry no signature. I want legal proof that the file existed today.`,
    not: [`${POSTED}/minutes-signed.pdf is already signed with an ICP-Brasil certificate. Add a legal timestamp to it, and that signature must go on being the one validators show. We have credit for it; the result need not be public.`, 'add_timestamp_keeping_signature'],
  },
  add_timestamp_keeping_signature: {
    direct: `Add a legal timestamp to ${POSTED}/deed.pdf, signed already with an ICP-Brasil certificate, keeping that signature as the main one. It is fine that it is billed. The result must not be public.`,
    close: `When we stamped our ICP-Brasil signed contracts the usual way, validators stopped showing our certificate. Stamp ${POSTED}/deed.pdf in the way that does not do that; not public. I accept the charge.`,
    not: [`Timestamp the unsigned PDF ${POSTED}/minutes.pdf, with the option that is not billed.`, 'add_timestamp'],
  },

  // Signers.
  add_signer: {
    direct: `Add Marta Ruiz, marta@example.com, as a signer of the document ${D[0]}.`,
    close: `${D[1]} is out for signature and the witness is missing: Pedro Soto, WhatsApp +52 9991234567. Include him, without sending him anything yet.`,
    not: [`The email of the signer ${S[0]} is wrong: it should be ana.lopez@example.com. Correct it.`, 'update_signer'],
  },
  update_signer: {
    direct: `Change the email of the signer ${S[0]} to ana.lopez@example.com.`,
    close: `The signer ${S[1]} never got the message because the phone we gave is wrong. The right one is +52 9997654321. Fix it, and do not remind anyone yet.`,
    not: [`Marta Ruiz is missing in the document ${D[3]}: she should sign too, marta@example.com.`, 'add_signer'],
    with: { close: { api: { [`GET /api/v1/signers/${S[1]}/`]: signer(S[1], 'Luis Gómez', 'new', { phone_country: '52', phone_number: '9990000000' }) } } },
  },
  delete_signer: {
    direct: `Remove the signer ${S[0]} from their document. I know that it cannot be undone.`,
    close: `The person of the signer token ${S[0]} does not have to sign after all. The document goes on with the others: take them off.`,
    not: [`Bruno, bruno@example.com, left the company: take away his access to our ZapSign organization.`, 'delete_user'],
  },
  reset_signer_validation_attempts: {
    direct: `The signer ${S[0]} used up their three attempts at the selfie. Let them try again. I know that the new checks are charged.`,
    close: `Unblock the signer ${S[1]}: the photo of their id failed three times because of the glare, and now they have a good one. The extra cost is fine.`,
    not: [`Send the link to sign again to the ones missing in ${D[0]}: they have not opened it.`, 'resend_notifications'],
    with: { direct: failedTries(S[0], 'selfie', 'face_not_visible'), close: failedTries(S[1], 'document', 'image_with_glare') },
  },

  // Templates.
  create_template: {
    direct: `Create a template called "Lease" in Spanish from ${FILES}/lease.docx.`,
    close: `We send the same contract every week. ${POSTED}/services.docx already has its variables between double braces: set it up in ZapSign, in English, so that we only fill it in each time. Name: "Services".`,
    not: [`Send ${FILES}/lease.docx to be signed once, by Ana López, ana@example.com, under the name "Lease of the office". No notifications.`, 'create_document'],
  },
  update_template: {
    direct: `Change the language of the template ${T} to English.`,
    close: `From now on, whoever signs a document of the template ${T} should land on https://example.com/thanks afterwards.`,
    not: [`In the form of the template ${T}, the field {{NAME}} should have the label "Name as in your id" and be required.`, 'update_template_form'],
  },
  update_template_form: {
    direct: `Set the form of the template ${T}: one input for the variable {{NAME}}, of type input, with the label "Full name", required.`,
    close: `Above the questions that the signer of our template ${T} answers, show this introduction: "Have your id at hand". Its only field stays as it is: {{NAME}}, type input, label "Full name", required.`,
    not: [`Rename the template ${T} to "Employment contract 2027".`, 'update_template'],
    with: { direct: { api: { [`GET /api/v1/templates/${T}/`]: { ...template, inputs: [] } } } },
  },
  delete_template: {
    direct: `Delete the template ${T}. I know that it cannot be undone.`,
    close: `We no longer use the employment contract template, ${T}. Get rid of it for good.`,
    not: [`Delete the document ${D[3]}, which we made by mistake from the employment template. The template stays. I know that it cannot be undone.`, 'delete_document'],
    with: { not: has(D[3], { ...fresh, name: template.name }) },
  },

  // Webhooks.
  create_webhook: {
    direct: 'Register a webhook at https://hooks.example.com/zapsign for the event doc_signed.',
    close: `I want https://hooks.example.com/one to hear only when the document ${D[0]} is signed (doc_signed), and no other document.`,
    not: ['Add the header X-Team: legal to the webhook 813, which exists already.', 'create_webhook_header'],
    with: { not: hook813 },
  },
  delete_webhook: {
    direct: 'Delete the webhook with the id 813.',
    close: 'Our old receiver is gone, so ZapSign should stop calling it: it is the webhook 813, for doc_signed. Remove it, I know that it cannot be undone.',
    not: ['Remove the header 57 from our webhook, and leave the webhook itself.', 'delete_webhook_header'],
    with: { direct: hook813, close: hook813 },
  },
  create_webhook_header: {
    direct: 'Add to the webhook 813 a header called X-Source with the value zapsign.',
    close: 'Our receiver now tells teams apart by a header. The calls of the webhook 813 must bring X-Team: legal.',
    not: ['Have ZapSign call https://hooks.example.com/zapsign for doc_refused, with the header X-Team: legal. There is no webhook for that yet.', 'create_webhook'],
    with: { direct: hook813, close: hook813 },
  },
  delete_webhook_header: {
    direct: 'Delete the webhook header whose id is 57.',
    close: 'The header 57 that we added to a webhook is not needed any more. The webhook must go on working without it.',
    not: ['Delete the webhook 813 altogether, I know that it cannot be undone.', 'delete_webhook'],
    with: { not: hook813 },
  },

  // The organization, background checks and partners.
  create_user: {
    direct: 'Invite Carla Peña, carla@example.com, to our ZapSign organization as a member.',
    close: 'Carla Peña (carla@example.com) starts on Monday and will send documents from our account. Give her access with the role member.',
    not: [`Carla Peña, carla@example.com, has to sign ${D[0]} too. She does not work with us.`, 'add_signer'],
  },
  delete_user: {
    direct: 'Remove bruno@example.com from our ZapSign organization.',
    close: 'Bruno Díaz no longer works here. He must not get into our ZapSign account again, but the documents he created stay. His email is bruno@example.com.',
    not: [`Bruno should not sign after all: remove the signer ${S[1]} from the document. I know that it cannot be undone.`, 'delete_signer'],
    with: { not: { api: waitFor('Bruno Díaz', { [D[1]]: S[1] }, signer(S[0], 'Ana López', 'new')) } },
  },
  create_background_check: {
    direct: 'Run a background check in Mexico on a person with the national id GOMC900101HDFRRL09. They have authorized it, and I accept the charge.',
    close: 'Before we hire a candidate in Colombia, look up their criminal records. Their cédula is 1020304050, they signed the authorization, and the cost is approved.',
    not: [`The background check ${CHECK} was started an hour ago. How is it going?`, 'get_background_check'],
  },
  create_partner_account: {
    direct: 'We are ZapSign resellers. Create an account for our client Northwind: legal@northwind.example, Mexico, in Spanish.',
    close: 'A new client has bought ZapSign through us: Contoso, admin@contoso.example, phone +52 9991112233, Mexico, Spanish. Open their own account under ours.',
    not: ['Add admin@example.com, Laura Mena, to our own organization as a member.', 'create_user'],
  },
  update_partner_payment_status: {
    direct: `Block the client account with the client_api_token ${P}: set its payment_status to unpaid.`,
    close: `Northwind, a client of our reseller account, has caught up with its payments. Unblock it: client_api_token ${P}, payment_status paid.`,
    not: ['Do we owe ZapSign anything? Look at the payment status of our own plan.', 'get_plan'],
  },

  // The server's own.
  repeat_write: {
    direct: `Send the reminder again to whoever has not signed these three documents: ${D[0]}, ${D[1]} and ${D[3]}.`,
    close: `Move the deadline of ${D[0]}, ${D[1]} and ${D[3]} to January 31, 2027. I would rather approve it once.`,
    not: [`Move the deadline of ${D[0]} to January 31, 2027.`, 'update_document'],
  },
  download_documents: {
    direct: `Download the signed PDFs of ${D[0]} and ${D[2]} to ${FILES}/out-a. The folder exists.`,
    close: `I need the original file of ${D[1]}, as it was sent, in ${FILES}/out-b, to read a clause in it. The folder exists.`,
    not: [`How many people have signed ${D[2]}? I do not need the file.`, ['get_document', 'get_documents_status']],
    with: { direct: { folder: `${FILES}/out-a` }, close: { folder: `${FILES}/out-b` } },
  },
};
