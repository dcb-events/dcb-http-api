// The examples in the README and the walkthrough do what they say. Those of one
// document run in order against one server with the sample events. The block
// after each command is its output.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { memoryServer } from '../src/memory-server.js';
import { sampleEvents } from '../src/sample-events.js';

const withoutTimes = (text) => text.replace(/"recordedAt":\s*"[^"]*"/g, '"recordedAt":""');
const shell = (command) =>
  new Promise((resolve, reject) =>
    execFile('bash', ['-c', command], (error, stdout, stderr) => {
      // 28: curl ended a stream that would stay open
      if (error && error.code !== 28) reject(new Error(`${command}\n${stderr}`));
      else resolve(stdout);
    }),
  );

for (const document of ['README.md', 'docs/walkthrough.md']) {
  test(`the examples in ${document} are correct`, async () => {
    const text = readFileSync(new URL(`../../${document}`, import.meta.url), 'utf8');
    const examples = [...text.matchAll(/```bash\n(curl [\s\S]*?)```\s+(?:<details>\s+<summary>.*<\/summary>\s+)?```(json|text)\n([\s\S]*?)```/g)];
    assert.equal(examples.length, text.match(/^curl /gm).length, 'every curl command is followed by its output');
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
}
