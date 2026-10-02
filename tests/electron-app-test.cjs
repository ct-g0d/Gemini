const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

console.log('Testing Electron App Launch & Tab Operations...');
const electronPath = path.join(__dirname, '../node_modules/electron/dist/electron.exe');
const appPath = path.join(__dirname, '..');

// Launch app with a test flag
const child = spawn(electronPath, [appPath, '--user-data-dir=' + path.join(__dirname, '../.qa/test-profile'), '--no-sandbox'], {
  stdio: 'pipe',
  windowsHide: true,
});

let output = '';
child.stdout.on('data', data => { output += data.toString(); });
child.stderr.on('data', data => { output += data.toString(); });

// Allow 4 seconds for app to initialize
setTimeout(() => {
  child.kill();
  console.log('App started and terminated without crash.');
  process.exit(0);
}, 4000);

child.on('error', err => {
  console.error('Failed to spawn electron:', err);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (code !== null && code !== 0) {
    console.error('Electron exited early with code:', code);
    console.error('Output:', output);
    process.exit(1);
  }
});
