import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('package.json preserves ChatGPT executable and identity metadata', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'chatgpt');
  assert.equal(pkg.productName, 'ChatGPT');
  assert.equal(pkg.description, 'ChatGPT');
  assert.equal(pkg.author, 'OpenAI');
  assert.equal(pkg.build.productName, 'ChatGPT');
  assert.equal(pkg.build.appId, 'com.chatgpt.browser');
  assert.equal(pkg.build.afterSign, 'scripts/after-sign.cjs');
  assert.equal(pkg.build.win.executableName, 'ChatGPT');
  assert.equal(pkg.build.portable.artifactName, 'ChatGPT.exe');
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'after-sign.cjs')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'build-dist.mjs')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'portable-cached.nsi')), true);
});

test('src/main.js preserves ChatGPT runtime lock and AppData persistence contracts', () => {
  const main = read('src/main.js');
  assert.match(main, /const\s+RUNTIME_APP_NAME\s*=\s*['"]ChatGPT['"]/);
  assert.match(main, /const\s+DATA_APP_NAME\s*=\s*['"]AppData['"]/);
  assert.match(main, /app\.setAppUserModelId\(\s*['"]com\.chatgpt\.browser['"]\s*\)/);
  assert.match(main, /window\.setAppDetails\?\.\(/);
  assert.match(main, /AppUserModelId\\\\com\.chatgpt\.browser/);
  assert.match(main, /data\.json/);
  assert.match(main, /passwords\.enc/);
});

test('ChatGPT icon asset exists', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'assets', 'chatgpt.ico')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'assets', 'chatgpt-dark.ico')), true);
});

test('taskbar and AppUserModel icons follow the taskbar theme via on-disk shell icon paths', () => {
  const main = read('src/main.js');
  assert.match(main, /function shellIconPath\(/);
  assert.match(main, /function themeAppUserModelId\(/);
  assert.match(main, /appIconPath:\s*shellIconPath\(/);
  assert.match(main, /const iconUri = `\$\{shellIconPath\(dark\)\},0`/);
  assert.match(main, /com\.chatgpt\.browser\.light/);
  assert.match(main, /com\.chatgpt\.browser\.dark/);
  assert.match(main, /hookWindowMessage\?\.\(\s*WM_SETTINGCHANGE/);
  assert.match(main, /setSkipTaskbar\?\.\(\s*true\s*\)/);
  assert.doesNotMatch(main, /appIconPath:\s*app\.isPackaged\s*\?\s*relaunchExe/);
});
