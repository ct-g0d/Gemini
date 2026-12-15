import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const { getMakeNsisPath, getNsisPluginsPath } = require('app-builder-lib/out/toolsets/windows');
const { nsisTemplatesDir } = require('app-builder-lib/out/targets/nsis/nsisUtil');
const { nsisEscapeString } = require('app-builder-lib/out/targets/nsis/nsisScriptGenerator');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const productName = pkg.build?.productName || pkg.productName || 'ChatGPT';
const artifactName = pkg.build?.portable?.artifactName || `${productName}.exe`;

const outputIdx = process.argv.indexOf('--output');
const outputDir = outputIdx !== -1 && process.argv[outputIdx + 1] ? process.argv[outputIdx + 1] : null;

const localElectronDist = path.join(root, 'node_modules', 'electron', 'dist');
const config = {
  ...(outputDir ? { directories: { output: outputDir } } : {}),
  ...(fs.existsSync(path.join(localElectronDist, 'electron.exe')) ? { electronDist: localElectronDist } : {}),
};

function computeBuildStamp(appDir) {
  const hash = crypto.createHash('sha256');
  const exePath = path.join(appDir, `${productName}.exe`);
  const asarPath = path.join(appDir, 'resources', 'app.asar');
  for (const filePath of [exePath, asarPath]) {
    if (fs.existsSync(filePath)) hash.update(fs.readFileSync(filePath));
  }
  return hash.digest('hex').slice(0, 12);
}

await build({
  projectDir: root,
  targets: Platform.WINDOWS.createTarget('portable', Arch.x64),
  config,
  effectiveOptionComputed: async ([defines, commands]) => {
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

    const appDir64 = defines?.APP_DIR_64;
    if (!appDir64 || !fs.existsSync(appDir64)) return false;

    // Strip non-runtime bloat from unpacked Chromium before solid-LZMA packaging
    for (const rel of ['LICENSES.chromium.html', 'LICENSE', 'version', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json']) {
      const target = path.join(appDir64, rel);
      try { if (fs.existsSync(target)) fs.rmSync(target, { force: true }); } catch {}
    }

    const buildStamp = computeBuildStamp(appDir64);
    const nextDefines = { ...defines, BUILD_STAMP: buildStamp };
    const [makensis, pluginsRoot] = await Promise.all([
      getMakeNsisPath(),
      getNsisPluginsPath(),
    ]);
    const pluginDir = path.join(pluginsRoot, 'x86-unicode');
    const includeDir = path.join(nsisTemplatesDir, 'include');
    const body = fs.readFileSync(path.join(root, 'scripts', 'portable-cached.nsi'), 'utf8');
    const script = [
      `!addincludedir "${includeDir}"`,
      `!addplugindir /x86-unicode "${pluginDir}"`,
      `!include "${path.join(includeDir, 'StdUtils.nsh')}"`,
      body,
    ].join('\n');

    const args = ['-WX', '-INPUTCHARSET', 'UTF8'];
    for (const [name, value] of Object.entries(nextDefines)) {
      if (value == null) args.push(`-D${name}`);
      else args.push(`-D${name}=${nsisEscapeString(String(value))}`);
    }
    for (const [name, value] of Object.entries(commands || {})) {
      if (Array.isArray(value)) {
        for (const item of value) args.push(`-X${name} ${item}`);
      } else {
        args.push(`-X${name} ${value}`);
      }
    }
    args.push('-');

    const res = spawnSync(makensis.path, args, {
      input: script,
      encoding: 'utf8',
      cwd: nsisTemplatesDir,
      windowsHide: true,
      env: { ...process.env, ...(makensis.env || {}) },
    });
    if (res.status !== 0) {
      throw new Error(`makensis failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
    }
    const outFile = String(commands?.OutFile || '').replace(/^"|"$/g, '');
    console.log(`  • built cached portable launcher  file=${outFile} stamp=${buildStamp}`);
    return true;
  },
});
