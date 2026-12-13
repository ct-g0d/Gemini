import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const productName = pkg.build?.productName || pkg.productName || 'ChatGPT';
const artifactName = pkg.build?.portable?.artifactName || `${productName}.exe`;

const outputIdx = process.argv.indexOf('--output');
const outputDir = outputIdx !== -1 && process.argv[outputIdx + 1] ? process.argv[outputIdx + 1] : null;

const config = outputDir
  ? { directories: { output: outputDir } }
  : undefined;

await build({
  projectDir: root,
  targets: Platform.WINDOWS.createTarget('portable', Arch.x64),
  config,
  effectiveOptionComputed: async ([_defines, commands]) => {
    if (Array.isArray(commands?.VIAddVersionKey)) {
      const langMatch = commands.VIAddVersionKey[0]?.match(/^\/LANG=(\d+)/);
      const lang = langMatch ? langMatch[1] : '1033';
      const hasKey = (key) => commands.VIAddVersionKey.some((entry) => entry.includes(` ${key} `));
      if (!hasKey('InternalName')) {
        commands.VIAddVersionKey.push(`/LANG=${lang} InternalName "${productName}"`);
      }
      if (!hasKey('OriginalFilename')) {
        commands.VIAddVersionKey.push(`/LANG=${lang} OriginalFilename "${artifactName}"`);
      }
    }
    return false;
  },
});
