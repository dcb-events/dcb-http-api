// The examples in the README do what it says. They run in order against one
// server with the sample events. The block after each command is its output.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { memoryServer } from '../src/memory-server.js';
import { sampleEvents } from '../src/sample-events.js';

const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
const examples = [...readme.matchAll(/```bash\n(curl [\s\S]*?)```\n\n```(json|text)\n([\s\S]*?)```/g)];

const withoutTimes = (text) => text.replace(/"recordedAt":\s*"[^"]*"/g, '"recordedAt":""');
const shell = (command) =>
  new Promise((resolve, reject) =>
    execFile('bash', ['-c', command], (error, stdout, stderr) => {
      // 28: curl ended a stream that would stay open
      if (error && error.code !== 28) reject(new Error(`${command}\n${stderr}`));
      else resolve(stdout);
    }),
  );

test('the examples in the README are correct', async () => {
  assert.equal(examples.length, readme.match(/^curl /gm).length, 'every curl command is followed by its output');
  const server = memoryServer({ events: sampleEvents }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (const [, command, language, expected] of examples) {
      assert.ok(command.includes('http://127.0.0.1:8080'), command);
      const actual = await shell(
        command
          .replaceAll('127.0.0.1:8080', `127.0.0.1:${server.address().port}`)
          .replace(/^curl /, 'curl --noproxy "*" --max-time 2 '),
      );
      if (language === 'json') {
        assert.deepEqual(JSON.parse(withoutTimes(actual)), JSON.parse(withoutTimes(expected)), command);
      } else {
        assert.equal(withoutTimes(actual).trim(), withoutTimes(expected).trim(), command);
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
