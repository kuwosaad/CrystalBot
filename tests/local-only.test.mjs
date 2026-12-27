import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('local plugin has no Cloud integration and uses built entries', () => {
  const manifest = JSON.parse(readFileSync('package.json'));
  assert.equal(manifest.bb.server, './dist/server.js');
  assert.equal(manifest.bb.app, './dist/app.js');
  assert.equal(manifest.private, true);
  assert.equal(existsSync('src/cloud'), false);
  for (const file of ['server.ts', 'app.tsx']) assert.doesNotMatch(readFileSync(file, 'utf8'), /registerCloud|CloudSidebar|cloud\/cloud/);
  const visit = dir => readdirSync(dir, {withFileTypes:true}).flatMap(e => e.isDirectory() ? visit(join(dir,e.name)) : [join(dir,e.name)]);
  for (const file of visit('src').filter(x => /\.(ts|tsx)$/.test(x))) {
    assert.doesNotMatch(readFileSync(file,'utf8'), /from ["'][^"']*\/cloud\//, file);
  }
});

test('privacy scanner rejects a seeded personal marker', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crystalbot-scan-test-'));
  try {
    writeFileSync(join(dir, 'fixture.txt'), 'private marker example');
    const result = spawnSync('python3', ['scripts/scan_artifact.py', dir, '--personal-term', 'private marker example']);
    assert.notEqual(result.status, 0);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
