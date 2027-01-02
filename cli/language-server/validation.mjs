/**
 * The validation lane, one thread whose only work is diagnostics. ADR-0090.
 *
 * A template check is one synchronous compiler call, which would stop the protocol thread.
 * Overlays arrive as messages and are applied in order, and a check answers with the
 * diagnostics for one document or says it was cancelled.
 *
 * A message is only read between checks, so cancellation is a shared integer. It holds the
 * highest check the parent has abandoned, and the compiler's own token reads it.
 *
 * `analysis.mjs` decides when to check and owns this thread's lifetime.
 */

import { parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';

import { SrlLanguageService } from './service.mjs';

if (parentPort === null) {
  throw new Error('validation.mjs runs as a worker thread, not as a program');
}
/** @type {import('node:worker_threads').MessagePort} */
const port = parentPort;

/** The highest check id the parent has abandoned. */
const abandoned = new Int32Array(workerData.cancellation);

const service = new SrlLanguageService();

/**
 * Messages are handled in arrival order, and the first of them is the project read.
 *
 * An overlay that arrives while a check runs is applied after it rather than
 * interleaved with it, because the check's answer describes the text it started
 * from.
 *
 * @type {Promise<void>}
 */
let running = reload();

port.on('message', (message) => {
  running = running.then(() => handle(message)).catch((cause) => {
    port.postMessage({ report: `srl validation lane failed: ${describe(cause)}` });
  });
});

/** @param {any} message */
async function handle(message) {
  switch (message.kind) {
    case 'open':
      service.open(message.uri, message.languageId, message.version, message.text);
      return;
    case 'change':
      service.change(message.uri, message.version, message.text);
      return;
    case 'close':
      service.close(message.uri);
      return;
    case 'reload':
      await reload();
      return;
    case 'check':
      await check(message.id, message.uri);
      return;
    default:
      return;
  }
}

async function reload() {
  try {
    await service.reload();
  } catch (cause) {
    port.postMessage({ report: `srl project refresh failed: ${describe(cause)}` });
  }
}

/** @param {number} id @param {string} uri */
async function check(id, uri) {
  const cancellation = token(id);
  try {
    const diagnostics = await service.diagnostics(uri, { cancellation });
    // Asked again after the check, because a token the compiler stopped polling
    // before the end still means the answer is about text nobody is looking at.
    if (cancellation.isCancellationRequested()) port.postMessage({ id, cancelled: true });
    else port.postMessage({ id, diagnostics });
  } catch (cause) {
    if (cause instanceof ts.OperationCanceledException) port.postMessage({ id, cancelled: true });
    else port.postMessage({ id, error: describe(cause) });
  }
}

/** @param {number} id @returns {ts.CancellationToken & { isCancellationRequested: () => boolean }} */
function token(id) {
  return {
    isCancellationRequested: () => Atomics.load(abandoned, 0) >= id,
    throwIfCancellationRequested() {
      // Not an Error, and it has to not be, because the compiler recognises its own
      // cancellation by this type and anything else travels as a template finding.
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      if (this.isCancellationRequested()) throw new ts.OperationCanceledException();
    },
  };
}

/** @param {unknown} cause */
function describe(cause) {
  return cause instanceof Error ? cause.message : String(cause);
}
