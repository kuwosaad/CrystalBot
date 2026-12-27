import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const path = new URL('../package.json', import.meta.url);
const original = readFileSync(path, 'utf8');
const manifest = JSON.parse(original);
manifest.bb.server = './server.ts';
manifest.bb.app = './app.tsx';
try {
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
  rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true });
  const result = spawnSync('bb', ['plugin', 'build', '.'], { stdio: 'inherit' });
  if (result.error || result.status !== 0) throw result.error ?? new Error(`build exited ${result.status}`);
  rmSync(new URL('../dist/server.js.map', import.meta.url), { force: true });
} finally { writeFileSync(path, original); }
