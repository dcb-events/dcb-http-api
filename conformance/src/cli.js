#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { run } from './run.js';

const usage = `Usage: node src/cli.js [options] <base URL>

  --token <token>  bearer token (or DCB_HTTP_API_TOKEN)
  --only <text>    only checks whose name contains the text
  --slow           also checks that take about 30 seconds

Writes events to the store. Do not run it against one whose events matter.`;

let options;
try {
  options = parseArgs({
    allowPositionals: true,
    options: { token: { type: 'string' }, only: { type: 'string' }, slow: { type: 'boolean' }, help: { type: 'boolean' } },
  });
} catch (error) {
  console.error(`${error.message}\n\n${usage}`);
  process.exit(2);
}
const { values, positionals } = options;
if (values.help || positionals.length !== 1) {
  (values.help ? console.log : console.error)(usage);
  process.exit(values.help ? 0 : 2);
}

const marks = { passed: '✓', failed: '✗', skipped: '–' };
try {
  const { store, results } = await run({
    url: positionals[0],
    token: values.token ?? process.env.DCB_HTTP_API_TOKEN,
    slow: values.slow,
    only: values.only,
    onResult: ({ name, status, reason }) => {
      console.log(`${marks[status]} ${name}${status === 'skipped' ? ` (${reason})` : ''}`);
      if (status === 'failed') console.log(`    ${reason.replaceAll('\n', '\n    ')}`);
    },
  });
  const count = (status) => results.filter((result) => result.status === status).length;
  console.log(`\n${store.name}: ${count('passed')} passed, ${count('failed')} failed, ${count('skipped')} skipped`);
  process.exit(count('failed') > 0 || results.length === 0 ? 1 : 0);
} catch (error) {
  console.error(`The server cannot be checked: ${error.message}${error.cause ? ` (${error.cause.message})` : ''}`);
  process.exit(1);
}
