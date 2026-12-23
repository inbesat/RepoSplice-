import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = process.argv[2];
if (entry === undefined) throw new Error('Usage: node ansi-strip.oracle.mjs <base-entry>');

const { default: ansiRegex, stripAnsi } = await import(pathToFileURL(resolve(entry)).href);
const styled = '\u001B[31mError\u001B[0m';
const link = '\u001B]8;;https://example.com\u0007Docs\u001B]8;;\u0007';

assert.equal(typeof ansiRegex, 'function', 'Preserve the default regex factory');
assert.deepEqual(styled.match(ansiRegex()), ['\u001B[31m', '\u001B[0m']);
assert.equal(ansiRegex({ onlyFirst: true }).global, false);
assert.equal(typeof stripAnsi, 'function', 'Expose the donor feature as a named stripAnsi export');
assert.equal(stripAnsi(`${styled}: ${link}`), 'Error: Docs');
assert.equal(stripAnsi('Plain text'), 'Plain text');
assert.equal(stripAnsi(styled), 'Error');
assert.throws(() => stripAnsi(17), TypeError);
console.log('PASS preserves the regex API and strips ANSI styles and hyperlink controls');
