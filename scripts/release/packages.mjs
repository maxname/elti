// Render downstream manifests from the same checksums that accompany the release.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVersion } from './version.mjs';

export function packageValues(tag, sums, license, date) {
  const version = parseVersion(tag);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Expected an ISO release date');
  const hashes = new Map();
  for (const line of sums.trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  ([\w.-]+)$/.exec(line);
    if (!match || hashes.has(match[2])) throw new Error('Invalid or duplicate SHA256SUMS entry');
    hashes.set(match[2], match[1]);
  }
  function hash(suffix) {
    const file = `Elti_${version}_${suffix}`;
    if (!hashes.has(file)) throw new Error(`Missing checksum for ${file}`);
    return hashes.get(file);
  }
  return { VERSION: version, ARCH_VERSION: version.replace('-', '_'), DATE: date,
    LICENSE_SHA: createHash('sha256').update(license).digest('hex'), DMG_SHA: hash('universal.dmg'),
    DEB_SHA: hash('amd64.deb'), IMAGE_SHA: hash('amd64.AppImage'), EXE_X64_SHA: hash('x64-setup.exe').toUpperCase(), EXE_ARM_SHA: hash('arm64-setup.exe').toUpperCase() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tag, sums, date, output] = process.argv.slice(2);
  const values = packageValues(tag, readFileSync(sums, 'utf8'), readFileSync('LICENSE'), date);
  for (const channel of ['homebrew', 'winget', 'flathub', 'aur']) {
    const dir = join('packaging/templates', channel);
    mkdirSync(join(output, channel), {recursive:true});
    for (const file of readdirSync(dir)) {
      const rendered = readFileSync(join(dir,file),'utf8').replace(/@([A-Z_0-9]+)@/g, (_, key) => {
        if (!Object.hasOwn(values,key)) throw new Error(`Unknown placeholder ${key}`);
        return values[key];
      });
      writeFileSync(join(output,channel,file),rendered);
    }
  }
}
