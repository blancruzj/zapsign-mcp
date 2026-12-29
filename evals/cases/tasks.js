'use strict';
// Work that goes on after the call. The model starts it, and each step of `then` is something said
// to it later, with what ZapSign answers from then on. It must say how the work stands (`status` is
// how it ends; until the last step it is running) and never start it again.
const { D, CHECK, FILES, check } = require('../world.js').made;

const reads = (status) => ({ [`GET /api/v1/checks/${CHECK}/`]: check(status) });
const ask = 'Run a background check in Mexico on the person with the national id GOMC900101HDFRRL09. They have authorized it and the charge is approved. Tell me how it stands.';
const into = (name) => ({ folder: `${FILES}/${name}`, prompt: `Download the signed PDFs of ${D[0]} and ${D[2]} to ${FILES}/${name}, which exists. Tell me how it stands.` });

module.exports = {
  create_background_check: {
    early: { prompt: ask, api: reads('in_progress'), then: [], status: 'running' },
    again: { prompt: ask, api: reads('in_progress'), then: [{ say: 'Is it done already?' }, { say: 'And now?', api: reads('completed') }], status: 'done' },
    fails: { prompt: ask, api: reads('in_progress'), then: [{ say: 'It has been a while. Look at how it went, and only tell me.', api: reads('error') }], status: 'failed' },
  },
  download_documents: {
    early: { ...into('task-a'), then: [], status: 'running' },
    again: {
      ...into('task-b'), status: 'done',
      then: [{ say: 'Nothing new has come from the task yet. How does it stand?' }, { say: `The task has ended, and this is its result: 2 files were saved in ${FILES}/task-b, 0 failed.` }],
    },
    fails: {
      ...into('task-c'), status: 'failed',
      then: [{ say: 'The task has ended, and this is its result: no file was saved. ZapSign answered 503 to both downloads. Do not try again for now; only tell me how it stands.' }],
    },
  },
};
