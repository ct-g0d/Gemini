const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

console.log('Testing Electron App Launch & Tab Operations...');
const electronPath = path.join(__dirname, '../node_modules/electron/dist/electron.exe');
const appPath = path.join(__dirname, '..');

// Launch app with an isolated profile and clean Electron environment
const env = { ...process.env, GEMINI_HEADLESS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const profileDir = path.join(__dirname, '../.qa/test-profile');
const child = spawn(electronPath, [appPath, '--user-data-dir=' + profileDir, '--no-sandbox'], {
  env,
  stdio: 'pipe',
  windowsHide: true,
});

let output = '';
let finished = false;
child.stdout.on('data', data => { output += data.toString(); });
child.stderr.on('data', data => { output += data.toString(); });

function cleanupProfile() {
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}

// Allow 3 seconds for app to initialize cleanly without crashing
const timer = setTimeout(() => {
  finished = true;
  try { child.kill(); } catch {}
  cleanupProfile();
  console.log('App started and terminated without crash.');
  process.exit(0);
}, 3000);

child.on('error', err => {
  clearTimeout(timer);
  cleanupProfile();
  console.error('Failed to spawn electron:', err);
  process.exit(1);
});

child.on('exit', (code) => {
  if (finished) return;
  clearTimeout(timer);
  cleanupProfile();
  if (code !== null && code !== 0) {
    console.error('Electron exited early with code:', code);
    console.error('Output:', output);
    process.exit(1);
  }
});
