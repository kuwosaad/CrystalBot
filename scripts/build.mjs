import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true });
const result = spawnSync('bb', ['plugin', 'build', '.'], { stdio: 'inherit' });
if (result.error || result.status !== 0) throw result.error ?? new Error(`build exited ${result.status}`);
rmSync(new URL('../dist/server.js.map', import.meta.url), { force: true });
