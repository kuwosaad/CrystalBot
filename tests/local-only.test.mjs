import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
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

const heroes = ['./screenshots/kyoto.jpg', './screenshots/reading.jpg', './screenshots/window-guide.jpg'];

test('Marketplace gallery uses the approved README images in order', () => {
  assert.deepEqual(JSON.parse(readFileSync('package.json')).bbMarketplace.screenshots, heroes);
  const result = spawnSync(process.execPath, ['scripts/privacy-gate.mjs', '--visual-only'], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
});

test('prepack blocks gallery regressions before packaging', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gallery-'));
  const run = screenshots => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({bbMarketplace:{screenshots}}));
    return spawnSync(process.execPath, [join(process.cwd(), 'scripts/privacy-gate.mjs')], {cwd:dir, encoding:'utf8'});
  };
  try {
    for (const list of [undefined, [], heroes.slice(1), [...heroes, './screenshots/threads.jpg'], [...heroes].reverse()]) {
      assert.match(run(list).stderr, /Expected Marketplace screenshots/);
    }
    const readme = readFileSync('README.md', 'utf8');
    writeFileSync(join(dir, 'README.md'), readme.replaceAll('reading.jpg', 'other.jpg'));
    assert.match(run(heroes).stderr, /README image missing.*reading.jpg/);
    writeFileSync(join(dir, 'README.md'), readme);
    mkdirSync(join(dir, 'screenshots'));
    for (const hero of heroes.slice(0, 2)) writeFileSync(join(dir, hero), 'fixture');
    assert.match(run(heroes).stderr, /Missing screenshot.*window-guide.jpg/);
    writeFileSync(join(dir, heroes[2]), Buffer.alloc(2 ** 21 + 1));
    assert.match(run(heroes).stderr, /exceeds 2 MiB/);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
