/**
 * Preloaded with `node --require` to make the first read of a committed probe file fail, and every later read succeed: a
 * transient read failure that clears before `check` reads the folder again. `test/test-evaluate-estimate.js` uses it to pin
 * that a `preflight --probe` whose selection could not be read launches nothing.
 */

'use strict';

const fs = require('node:fs');

const original = fs.readFileSync;
let failed = false;
fs.readFileSync = function readFileSync(file, ...rest) {
  if (!failed && typeof file === 'string' && /[/\\]probes[/\\][^/\\]+\.probe\.json$/.test(file)) {
    failed = true;
    const error = new Error(`EIO: planted transient read failure, read '${file}'`);
    error.code = 'EIO';
    throw error;
  }
  return original.call(this, file, ...rest);
};
