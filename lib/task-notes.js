'use strict';
// task-notes — what is kept on disk of a task whose work this server does itself.
//
// A task of the API's own work needs nothing kept: its id is enough to ask how it goes (tasks.js).
// Work done by this process ends with it, and whoever asks afterwards must hear that it did not
// end and what it left. So each such task has a small file, written before the client is given the
// task, that says how far it went, and at the end how it ended.
const fs = require('node:fs');
const path = require('node:path');

function taskNotes(dir, days) {
  const fileOf = (id) => path.join(dir, `${id}.json`);
  return {
    // Keeps how a task stands. Throws when it cannot.
    save(id, state) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const next = `${fileOf(id)}.next`;
      fs.writeFileSync(next, JSON.stringify(state), { mode: 0o600 });
      fs.renameSync(next, fileOf(id));
    },
    // How a task stood when it was last kept, or null.
    load(id) {
      try {
        return JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
      } catch {
        return null;
      }
    },
    // Forgets the tasks nobody has touched in so many days.
    prune(now) {
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (now.getTime() - fs.statSync(file).mtimeMs > days * 24 * 60 * 60 * 1000) fs.rmSync(file, { force: true });
      }
    },
  };
}

module.exports = { taskNotes };
