import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scanner = fileURLToPath(new URL('../scripts/scan-secrets.js', import.meta.url));

function scan(t, arrange) {
  const dir = mkdtempSync(join(tmpdir(), 'biq-scan-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = mkdtempSync(join(dir, 'input-'));
  arrange(cwd);
  // Capture outside the scan root, including in sandboxes that block child stdio pipes.
  const log = join(dir, 'stderr');
  const stderr = openSync(log, 'w');
  try {
    const run = spawnSync(process.execPath, [scanner], { cwd, env: {}, stdio: ['ignore', 'ignore', stderr], timeout: 5000 });
    assert.ifError(run.error);
    return { status: run.status, stderr: readFileSync(log, 'utf8') };
  } finally {
    closeSync(stderr);
  }
}

test('the scanner flags a file symlink even when its target looks harmless', t => {
  const run = scan(t, dir => {
    writeFileSync(join(dir, 'public.txt'), 'public fixture');
    symlinkSync('public.txt', join(dir, 'linked.txt'));
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /linked\.txt.*symbolic link/);
});

test('only the recorded public receipt is exempt from the key-shaped string check', t => {
  const marker = '0'.repeat(64);
  const run = scan(t, dir => {
    writeFileSync(join(dir, 'receipt.md'), 'https://basescan.org/tx/0x410cc25080d96700d74328989ac5d20dc0a58180aba0c2ad7d9baaf9840005ac');
    writeFileSync(join(dir, 'unverified.md'), 'https://basescan.org/tx/0x' + marker);
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unverified\.md.*32-byte/);
  assert.ok(!run.stderr.includes('receipt.md'));
  assert.ok(!run.stderr.includes(marker));
});

test('credential files are flagged by filename even when they contain only a placeholder', t => {
  const run = scan(t, dir => writeFileSync(join(dir, 'wallet.json'), 'placeholder'));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /wallet\.json.*credential file/);
});
