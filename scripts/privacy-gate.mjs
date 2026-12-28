import { readFileSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const heroes = ['./screenshots/kyoto.jpg', './screenshots/reading.jpg', './screenshots/window-guide.jpg'];
const gallery = JSON.parse(readFileSync('package.json', 'utf8')).bbMarketplace?.screenshots;
if (!Array.isArray(gallery) || gallery.length !== heroes.length || heroes.some((path, i) => gallery[i] !== path)) {
  throw new Error(`Expected Marketplace screenshots in order: ${heroes.join(', ')}`);
}
const readme = readFileSync('README.md', 'utf8');
const images = new Set(Array.from(readme.matchAll(/!\[[^\]]*\]\((?:\.\/)?(screenshots\/[^)]+)\)/g), m => './' + m[1]));
for (const path of gallery) {
  if (!images.has(path)) throw new Error(`README image missing: ${path}`);
}
for (const path of gallery) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file?.isFile() || !file.size) throw new Error(`Missing screenshot or empty file: ${path}`);
  if (file.size > 2 * 1024 * 1024) throw new Error(`${path} exceeds 2 MiB`);
}
console.error('Marketplace screenshots:', gallery.join(', '));
if (process.argv.includes('--visual-only')) process.exit(0);

const tmp = mkdtempSync(join(tmpdir(), 'crystalbot-pack-'));
try {
  // The scanner needs a temporary archive even during npm pack --dry-run.
  const pack = spawnSync('npm', ['pack', '--dry-run=false', '--ignore-scripts', '--pack-destination', tmp, '--json'], { encoding: 'utf8' });
  if (pack.status !== 0) throw new Error(pack.stderr || 'npm pack failed');
  const files = readdirSync(tmp).filter(x => x.endsWith('.tgz'));
  if (files.length !== 1) throw new Error('Expected exactly one package');
  const args = ['scripts/scan_artifact.py', join(tmp, files[0])];
  for (const term of JSON.parse(process.env.CRYSTALBOT_PERSONAL_TERMS || '[]')) args.push('--personal-term', term);
  const scan = spawnSync('python3', args, { stdio: ['ignore', 2, 2] });
  if (scan.status !== 0) throw new Error('Package privacy scan failed');
} finally { rmSync(tmp, { recursive: true, force: true }); }
