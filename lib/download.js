'use strict';
// download — brings one PDF from the host of the files to a folder of this computer.
//
// The link is a secret: whoever has it has the file. So it is never part of what an error says, and
// it is asked for only at the host it is expected to be at, over HTTPS, without the API's key. The
// file is written under a name of its own, `part`, and takes the final one only when it is whole
// and known to be a PDF, so nobody ever finds half a file, and nothing that was there is lost.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { cut, plain } = require('./form.js');

const MOST_BYTES = 100 * 1024 * 1024;
// How long to wait for the answer, and then for each next piece of the file.
const IDLE_MS = 30 * 1000;
const MOST_REDIRECTS = 3;

// Why a file was not saved, in words that can be shown. Any other error is told by its kind alone,
// since its message may hold the link.
class NotSaved extends Error {}
const kindOf = (error) => (error && ((error.cause && error.cause.code) || error.code || error.name)) || 'error';

// The address, if it is at the host of the files.
function checked(link, host, base) {
  let url;
  try {
    url = new URL(link, base);
  } catch {
    throw new NotSaved(`the file is at something that is not an address: only files at https://${host} are downloaded`);
  }
  if (url.protocol === 'https:' && url.host === host && url.username === '' && url.password === '') return url;
  const where = url.protocol === 'https:' ? `${url.host}${url.username || url.password ? ', with a user in the address' : ''}` : `${url.protocol}//${url.host}`;
  throw new NotSaved(`the file is at ${cut(plain(where), 100)}: only files at https://${host} are downloaded`);
}

const taken = (name) => new NotSaved(`there is already a ${name} in the folder, and nothing is written over`);

// Saves the file of a link as `name` in `folder`. `part` is the path it is written at meanwhile.
// Gives its path, size and SHA-256, or throws a NotSaved, or what `signal` was aborted with.
async function saveFile({ fetch, link, host, folder, name, part, signal, mostBytes = MOST_BYTES, idleMs = IDLE_MS }) {
  const target = path.join(folder, name);
  let url = checked(link, host);
  if (fs.existsSync(target)) throw taken(name);

  const idle = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(new NotSaved('the file stopped coming')), idleMs); };
  const either = AbortSignal.any([signal, idle.signal]);
  // What went wrong, unless it was that somebody stopped it.
  const because = (error, why) => {
    if (signal.aborted) return signal.reason;
    if (idle.signal.aborted) return idle.signal.reason;
    return error instanceof NotSaved ? error : new NotSaved(`${why} (${kindOf(error)})`);
  };
  const large = () => new NotSaved(`the file is larger than ${mostBytes < 1024 * 1024 ? `${mostBytes} bytes` : `${mostBytes / 1024 / 1024} MB`}`);

  let handle;
  let written = false;
  try {
    alive();
    let response;
    for (let hops = 0; ; hops += 1) {
      try {
        response = await fetch(url.href, { method: 'GET', redirect: 'manual', signal: either });
      } catch (error) {
        throw because(error, 'the file could not be asked for');
      }
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) break;
      if (hops === MOST_REDIRECTS) throw new NotSaved('the file was moved too many times');
      url = checked(location, host, url);
    }
    if (response.status !== 200 || !response.body) throw new NotSaved(`the host of the files answered ${response.status}`);
    if (Number(response.headers.get('content-length')) > mostBytes) throw large();

    const digest = crypto.createHash('sha256');
    let bytes = 0;
    let start = Buffer.alloc(0);
    // What the folder does not take is told apart from what does not come.
    const inFolder = async (writing) => {
      try {
        return await writing;
      } catch (error) {
        throw because(error, 'the file could not be written in the folder');
      }
    };
    try {
      handle = await inFolder(fs.promises.open(part, 'wx', 0o600));
      written = true;
      for await (const piece of response.body) {
        alive();
        const data = Buffer.from(piece);
        bytes += data.length;
        if (bytes > mostBytes) throw large();
        if (start.length < 1024) start = Buffer.concat([start, data.subarray(0, 1024 - start.length)]);
        digest.update(data);
        await inFolder(handle.writeFile(data));
      }
      await inFolder(handle.close());
      handle = undefined;
    } catch (error) {
      throw because(error, 'the file could not be read whole');
    }
    if (signal.aborted) throw signal.reason;
    if (!start.includes('%PDF-')) throw new NotSaved('what came is not a PDF');
    // The final name is taken first by an empty file that cannot be written over another one.
    try {
      fs.closeSync(fs.openSync(target, 'wx', 0o600));
    } catch (error) {
      throw error.code === 'EEXIST' ? taken(name) : because(error, 'the file could not be given its name');
    }
    try {
      fs.renameSync(part, target);
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw because(error, 'the file could not be given its name');
    }
    return { path: target, bytes, sha256: digest.digest('hex') };
  } finally {
    clearTimeout(timer);
    idle.abort();
    if (handle) await handle.close().catch(() => {});
    if (written) fs.rmSync(part, { force: true });
  }
}

module.exports = { saveFile, NotSaved, MOST_BYTES };
