import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('package.json preserves Surfex executable and Outlook Family-Safety metadata', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'surfex');
  assert.equal(pkg.description, 'Outlook', 'Windows file description stays Outlook for Family Safety');
  assert.equal(pkg.build.productName, 'Outlook', 'Windows productName stays Outlook for Family Safety');
  assert.equal(pkg.build.appId, 'com.surfex.browser');
  assert.equal(pkg.build.win.executableName, 'Surfex');
  assert.equal(pkg.build.portable.artifactName, 'Surfex.exe');
});

test('src/main.js preserves Surfex runtime lock and gemini data persistence contracts', () => {
  const main = read('src/main.js');
  assert.match(main, /const\s+RUNTIME_APP_NAME\s*=\s*['"]Surfex['"]/);
  assert.match(main, /const\s+DATA_APP_NAME\s*=\s*['"]gemini['"]/);
  assert.match(main, /app\.setAppUserModelId\(\s*['"]com\.surfex\.browser['"]\s*\)/);
  assert.match(main, /gemini-data\.json/);
  assert.match(main, /passwords\.enc/);
});

test('Surfex icon asset exists', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'assets', 'surfex.ico')), true);
});
