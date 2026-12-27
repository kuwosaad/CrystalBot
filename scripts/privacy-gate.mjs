import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const tmp = mkdtempSync(join(tmpdir(), 'crystalbot-pack-'));
try {
  const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', tmp, '--json'], { encoding: 'utf8' });
  if (pack.status !== 0) throw new Error(pack.stderr || 'npm pack failed');
  const files = readdirSync(tmp).filter(x => x.endsWith('.tgz'));
  if (files.length !== 1) throw new Error('Expected exactly one package');
  const args = ['scripts/scan_artifact.py', join(tmp, files[0])];
  for (const term of JSON.parse(process.env.CRYSTALBOT_PERSONAL_TERMS || '[]')) args.push('--personal-term', term);
  const scan = spawnSync('python3', args, { stdio: 'inherit' });
  if (scan.status !== 0) throw new Error('Package privacy scan failed');
} finally { rmSync(tmp, { recursive: true, force: true }); }
