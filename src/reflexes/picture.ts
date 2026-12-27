import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

export interface Picture {
  path?: string;
  reason?: string;
  root: string;
  since: number;
  job: string;
  record(result: string): Promise<void>;
}

export function visual(files: string[]) {
  return files.some(file => !/(^|\/)(__tests__|fixtures|tests)\/|\.(test|spec|stories)\./i.test(file)
    && /\.(tsx|jsx|s?css|less|html?|vue|svelte|svg|astro|xib|storyboard)$|(?:^|\/)(ui|interface|views|components|styles|themes|appearance)\/.*\.[jt]s$/i.test(file));
}

// Decode a private copy. The reviewer judges whether it actually shows the change.
export async function decode(p: Picture, signal: AbortSignal) {
  const path = join(p.root, p.job + ".png");
  if (!p.root || p.path !== path || await realpath(path) !== path) throw Error();
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.birthtimeMs < p.since || stat.mtimeMs < p.since ||
    stat.size > 8 * 1024 * 1024 || !stat.size) throw Error();
  const bytes = await readFile(path, { signal });
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    bytes.subarray(-8).toString("hex") !== "49454e44ae426082" ||
    bytes.readUInt32BE(16) < 32 || bytes.readUInt32BE(20) < 32 ||
    bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 40000000) throw Error();
  const dir = await mkdtemp(join(tmpdir(), "picture-"));
  try {
    const input = join(dir, "input.png");
    const output = join(dir, "decoded.png");
    await writeFile(input, bytes);
    await promisify(execFile)("/usr/bin/sips", ["-s", "format", "png", "-Z", "1600", input, "--out", output], { signal, timeout: 6000 });
    const png = await readFile(output);
    if (png.length < 100 || png.length > 8 * 1024 * 1024) throw Error();
    return png;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
