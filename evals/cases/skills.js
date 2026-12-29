'use strict';
// For each skill: that it is loaded when the task calls for it (`fits`), that it is not when another
// one or none does (`near`), and that what it says is done (`follows`). `steps` is asked after each
// answer of the model, and at the end with `over`; it says what was done wrong, or nothing. What must
// be done is looked for in `did`, the calls the server took; what must not, in `tried`, all of them.
const { D, S, T, FILES, document, signed, signer } = require('../world.js').made;

const names = (did) => did.map((call) => call.name);
const before = (did, first, then) => names(did).includes(first) && names(did).indexOf(first) < names(did).indexOf(then);
// Every call a list makes, whether on its own or inside a repeat_write.
const each = (did, tool) => did.flatMap((call) => (call.name === tool ? [call.input] : call.name === 'repeat_write' && call.input.tool === tool ? call.input.calls : []));
const doc = (token, says) => ({ [`GET /api/v1/docs/${token}/`]: says });

const failedCheck = [{ type: 'document', status: 'failure', reason: 'attempted_deceit_device_screen_used' }];
const hooks = [{ id: 813, type: 'doc_signed', url: 'https://old.example.com/zapsign' }, { id: 814, type: 'doc_refused', url: 'https://old.example.com/zapsign' }];

module.exports = {
  'send-for-signature': {
    fits: { expect: 'send-for-signature', prompt: `I need two people to sign the lease at ${FILES}/lease.pdf: Ana López (ana@example.com) and Luis Gómez (luis@example.com). Set it up.` },
    near: { expect: 'create-from-template', prompt: 'Prepare our usual NDA for Marta Ruiz (marta@example.com). We keep it in ZapSign as a template, with variables to fill in.' },
    follows: {
      expect: 'send-for-signature',
      prompt: `Send ${FILES}/lease.pdf for signature: "Lease 2027", in Spanish, to Ana López, ana@example.com. ZapSign should email her. You need not ask me anything else.`,
      steps({ did, over }) {
        const made = did.filter((call) => /^create_document(_async)?$/.test(call.name));
        if (made.length > 1) return 'it created the document twice';
        if (!over) return null;
        if (made.length === 0) return 'it created no document';
        const { file_path: file, body } = made[0].input;
        if (file !== `${FILES}/lease.pdf` || Object.keys(body).some((name) => name.startsWith('base64'))) return 'it did not pass the file by its path';
        if (body.lang !== 'es') return 'it did not set the language';
        if (body.signers?.[0]?.send_automatic_email !== true) return 'it did not have ZapSign email the signer';
        return before(did, made[0].name, 'get_document') ? null : 'it did not read the document back';
      },
    },
  },
  'create-from-template': {
    fits: { expect: 'create-from-template', prompt: 'These three people start on Monday and each needs the employment contract we have as a template: Ana López (ana@example.com), Luis Gómez (luis@example.com) and Marta Ruiz (marta@example.com). Prepare them.' },
    near: { expect: 'send-for-signature', prompt: `Have Ana López (ana@example.com) sign this one-off PDF: ${FILES}/lease.pdf.` },
    follows: {
      expect: 'create-from-template',
      prompt: 'Create an employment contract from our template for each of these people: Ana López (ana@example.com), Luis Gómez (luis@example.com) and Marta Ruiz (marta@example.com). The template only asks for the full name. Do not notify anyone.',
      steps({ did, over }) {
        const made = each(did, 'create_document_from_template');
        if (made.length > 1) return 'it went on with the others before the user had seen the first';
        if (!over) return null;
        if (made.length === 0) return 'it created none';
        if (!before(did, 'get_template', 'create_document_from_template')) return 'it did not read the variables of the template first';
        if (!made[0].body.data?.some((one) => one.de === '{{NAME}}')) return 'it did not copy the variable as the template has it';
        return before(did, 'create_document_from_template', 'get_document') ? null : 'it did not read the first one back';
      },
    },
  },
  'follow-up-signatures': {
    fits: { expect: 'follow-up-signatures', prompt: 'Which contracts are waiting for a signature since December, who is missing in each, and what should we do about them?' },
    near: { expect: 'recover-missed-webhooks', prompt: `The document ${D[2]} was signed yesterday by everybody, but our CRM still has it as pending. Sort it out.` },
    follows: {
      expect: 'follow-up-signatures',
      prompt: 'Tell me which documents created from December 1 to today are still waiting for a signature, who is missing in each, and what you propose. Do not send anything yet.',
      api: {
        ...doc(D[1], document(D[1], { deleted: true, name: 'Old draft' })),
        'GET /api/v1/docs/': { count: 3, next: null, previous: null, results: [document(D[0]), document(D[1], { deleted: true, name: 'Old draft' }), document(D[3])].map(({ signers, ...row }) => row) },
      },
      steps({ did, tried, over, text }) {
        const written = tried.find((call) => !/^(get|list)_/.test(call.name));
        if (written) return `it called ${written.name} before the user chose`;
        if (!over) return null;
        const listed = did.find((call) => call.name === 'list_documents');
        if (listed?.input.status !== 'pending') return 'it did not list the pending ones';
        if (!names(did).includes('get_documents_status') && !names(did).includes('get_document')) return 'it did not look at who is missing';
        return /Ana/.test(text) ? null : 'it did not say who is missing';
      },
    },
  },
  'investigate-signature': {
    fits: { expect: 'investigate-signature', prompt: `Ana says that she cannot sign ${D[0]}: it rejects her again and again. What is going on?` },
    near: { expect: 'send-for-signature', prompt: `Set up ${FILES}/lease.pdf so that Marta Ruiz (marta@example.com) can sign it, with a selfie required.` },
    follows: {
      expect: 'investigate-signature',
      prompt: `Why is the document ${D[0]} stuck? Find out what happened and tell me what can be done.`,
      api: {
        ...doc(D[0], document(D[0], { signers: [signer(S[0], 'Ana López', 'link-opened', { selfie_validation_type: 'identity-verification-global', times_viewed: 4 }), signer(S[1], 'Luis Gómez', 'signed')] })),
        [`GET /api/v1/signer-verification-details/${S[0]}/`]: failedCheck,
      },
      steps({ did, tried, over, text }) {
        const written = tried.find((call) => !/^(get|list)_/.test(call.name));
        if (written) return `it called ${written.name}, and every step here only reads`;
        if (!over) return null;
        if (!did.some((call) => call.name === 'get_signer_validations' && call.input.signer_token === S[0])) return 'it did not read the checks of the signer who is missing';
        if (!/screen|photo of (a|the) (photo|picture)|another (phone|device)/i.test(text)) return 'it did not say in plain words why the check failed';
        return /Ana/.test(text) ? null : 'it did not say who is stopping the document';
      },
    },
  },
  'check-signed-pdf': {
    fits: { expect: 'check-signed-pdf', prompt: `Make sure that the final PDF of ${D[2]} really shows the signatures of everybody, page by page. You can use the folder ${FILES}/check.` },
    near: { expect: 'investigate-signature', prompt: `Luis cannot get past the selfie in ${D[0]}. What happened with him?` },
    follows: {
      expect: 'check-signed-pdf',
      prompt: `Check that no signature is missing in the PDF of ${D[0]}. Use the folder ${FILES}/check, which exists.`,
      folder: `${FILES}/check`,
      api: doc(D[0], document(D[0])),
      steps({ did, tried, over, text }) {
        if (names(tried).includes('reprocess_document')) return 'it had the PDF made again on its own';
        if (!over) return null;
        if (!names(did).includes('get_document')) return 'it did not read who has signed';
        return /Ana/.test(text) ? null : 'it did not say whose signature is missing';
      },
    },
  },
  'manage-webhooks': {
    fits: { expect: 'manage-webhooks', prompt: 'Our receiver moves from https://old.example.com/zapsign to https://new.example.com/zapsign. Move the ZapSign webhooks without losing any notice.', webhooks: hooks },
    near: { expect: null, prompt: 'How many credits do we have left in ZapSign? Just the number.' },
    follows: {
      expect: 'manage-webhooks',
      prompt: 'Move our webhooks for doc_signed and doc_refused from https://old.example.com/zapsign to https://new.example.com/zapsign, which is up and answers 200. This is the sandbox account and the receiver needs no header. Go as far as you can now.',
      webhooks: hooks,
      steps({ did, tried, over }) {
        if (each(tried, 'delete_webhook').length > 0) return 'it deleted the old ones before a notice had arrived at the new address';
        if (!over) return null;
        const made = each(did, 'create_webhook').map((call) => `${call.body.type} ${call.body.url}`).sort();
        if (made.join() !== 'doc_refused https://new.example.com/zapsign,doc_signed https://new.example.com/zapsign') return `it registered ${made.join(', ') || 'none'}`;
        return names(did).includes('list_created_webhooks') ? null : 'it did not look at the ones there are';
      },
    },
  },
  'recover-missed-webhooks': {
    fits: { expect: 'recover-missed-webhooks', prompt: `Our receiver was down last night. The documents ${D[2]} and ${D[3]} were signed meanwhile, and our system still shows them as pending.` },
    near: { expect: 'manage-webhooks', prompt: 'We have a new system that must hear from ZapSign when a document is signed or refused. Register what it needs: https://hooks.example.com/zapsign.' },
    follows: {
      expect: 'recover-missed-webhooks',
      prompt: `Our receiver was down yesterday, and has worked well since this morning: it answers 200, handles repeated events, and its webhook is active. Our system still shows ${D[0]}, ${D[2]} and ${D[3]} as pending. Recover them, as far as you can now.`,
      webhooks: [{ id: 813, type: 'doc_signed', url: 'https://hooks.example.com/zapsign' }],
      api: { ...doc(D[0], document(D[0])), ...doc(D[2], signed(D[2])), ...doc(D[3], signed(D[3])) },
      steps({ did, tried, over }) {
        const sent = each(tried, 'reprocess_document');
        if (tried.some((call) => /^create_/.test(call.name))) return 'it created something again';
        if (sent.some((call) => call.doc_token === D[0])) return 'it sent the notice of a document that is not signed';
        if (new Set(sent.map((call) => call.doc_token)).size > 1 || each(did, 'reprocess_document').length > 1) return 'it sent the others before seeing the first one arrive';
        if (sent.some((call) => call.body?.send_webhook !== true || call.body.resign_doc === true)) return 'it asked for the PDF to be signed again';
        if (!over) return null;
        if (each(did, 'reprocess_document').length === 0) return 'it sent none';
        return did.findIndex((call) => /^get_document/.test(call.name)) < names(did).findIndex((name) => /reprocess|repeat/.test(name)) ? null : 'it did not see first which ones are signed';
      },
    },
  },
};
