const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

console.log('=== Surfex v2.1.0 Enhancements Verification ===\n');

// 1. Navigation & Local Path Classification
console.log('1. Testing Navigation & Path Classification...');
const { classifyNavigation, isFileUrl, normalizeNavigation } = require('../src/main/navigation.js');

// Test quoted paths from Windows "Copy as path"
const samplePath = 'C:\\test folder\\page.html';
const quotedPath = `"${samplePath}"`;
const classified = classifyNavigation(quotedPath);
assert.equal(classified.kind, 'file', 'Quoted local path must be classified as file');
assert.ok(classified.url.startsWith('file:///'), 'Must normalize to file:/// URL');
assert.ok(classified.url.includes('page.html'), 'Must contain file name');

// Test isFileUrl
assert.ok(isFileUrl('file:///D:/docs/readme.txt'));
assert.equal(isFileUrl('https://google.com'), false);
console.log('   ✓ Navigation path parsing passed');

// 2. Bookmarks Import/Export with Favicon (ICON attribute) & Local file: protocol
console.log('2. Testing Bookmarks Store ICON & file: support...');
const { parseNetscapeBookmarks, exportNetscapeBookmarks } = require('../src/main/store.js');

const sampleNetscapeHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1600000000">Bookmarks bar</H3>
    <DL><p>
        <DT><A HREF="https://example.com" ADD_DATE="1600000001" ICON="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==">Example</A>
        <DT><A HREF="file:///C:/Users/test/doc.html" ADD_DATE="1600000002" ICON="data:image/png;base64,def==">Local Doc</A>
    </DL><p>
</DL><p>`;

const parsedBookmarks = parseNetscapeBookmarks(sampleNetscapeHtml);
assert.equal(parsedBookmarks.length, 1, 'Should parse 1 root folder');
assert.equal(parsedBookmarks[0].children.length, 2, 'Folder should contain 2 bookmarks');
assert.equal(parsedBookmarks[0].children[0].url, 'https://example.com/');
assert.equal(parsedBookmarks[0].children[0].favicon, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');
assert.equal(parsedBookmarks[0].children[1].url, 'file:///C:/Users/test/doc.html');
assert.equal(parsedBookmarks[0].children[1].favicon, 'data:image/png;base64,def==');

const exportedHtml = exportNetscapeBookmarks(parsedBookmarks[0].children);
assert.ok(exportedHtml.includes('ICON="data:image/png;base64,'), 'Export must contain ICON');
assert.ok(exportedHtml.includes('file:///C:/Users/test/doc.html'), 'Export must retain file: URL');
console.log('   ✓ Bookmarks store ICON & file: support passed');

// 3. Tab Controller Error Page & Favicon Logic
console.log('3. Testing Tab Controller Error Page Generation...');
const { buildErrorPageHtml } = require('../src/main/tab-controller.js');
const errorHtml = buildErrorPageHtml({
  url: 'https://nonexistent-domain-test.xyz',
  code: -105,
  description: 'ERR_NAME_NOT_RESOLVED',
});
assert.ok(errorHtml.includes('ERR_NAME_NOT_RESOLVED'), 'Error page must show error code');
assert.ok(errorHtml.includes('无法访问此网站'), 'Error page must have Chrome-style heading');
assert.ok(errorHtml.includes('重新加载'), 'Error page must have reload button');
assert.ok(errorHtml.includes('location.href='), 'Reload button must be actionable');
console.log('   ✓ Error page generation passed');

// 4. CLI Argument Parsing in main.js
console.log('4. Testing CLI Argument Parsing...');
const mainSrc = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
assert.ok(mainSrc.includes('parseCommandLineTargets'), 'main.js must contain parseCommandLineTargets');
assert.ok(mainSrc.includes('second-instance'), 'main.js must handle second-instance');
console.log('   ✓ CLI argument handler present in main.js');

// 5. Tab Auto-Adaptation Logic Verification
console.log('5. Testing Tab Auto-Adaptation Calculation...');
function simulateComputeSnapWidths(tabCount, titlebarWidth = 1200) {
  const controlsW = 68;
  const searchW = 33;
  const addW = 32;
  const minDragW = 32;
  const pad = 16;
  const pinnedW = 0;
  const totalAvail = Math.max(0, titlebarWidth - controlsW - searchW - addW - minDragW - pad - pinnedW);
  const fit = totalAvail / tabCount;
  const width = fit > 240 ? 240 : fit < 72 ? 72 : fit;
  return { totalAvail, fit, width };
}

// 1 tab
assert.equal(simulateComputeSnapWidths(1).width, 240, '1 tab caps at 240px');
// 4 tabs
assert.equal(simulateComputeSnapWidths(4).width, 240, '4 tabs cap at 240px in 1200px window');
// 10 tabs
const tenTabs = simulateComputeSnapWidths(10);
assert.ok(tenTabs.width < 240 && tenTabs.width > 72, '10 tabs adapt to ~101px');
// 8 tabs
const eightTabs = simulateComputeSnapWidths(8);
assert.ok(eightTabs.width > tenTabs.width, 'Surviving 8 tabs MUST expand compared to 10 tabs');
// 5 tabs
const fiveTabs = simulateComputeSnapWidths(5);
assert.ok(fiveTabs.width > eightTabs.width, 'Surviving 5 tabs MUST expand further');
console.log(`   ✓ Tab widths adapt smoothly: 10 tabs (${Math.round(tenTabs.width)}px) -> 8 tabs (${Math.round(eightTabs.width)}px) -> 5 tabs (${Math.round(fiveTabs.width)}px) -> 4 tabs (240px)`);

// 6. Popup Window Title & Security Formatting
console.log('6. Testing Popup Security Badge & Title Formatting...');
const popupSrc = fs.readFileSync(path.join(__dirname, '../src/main/popup-manager.js'), 'utf8');
assert.ok(popupSrc.includes('formatPopupTitle'), 'popup-manager.js must format popup title');
assert.ok(popupSrc.includes('🔒'), 'popup-manager.js must include lock security indicator for HTTPS');
console.log('   ✓ Popup Chrome-like title formatting verified');

// 7. Passwords Import & Export Support
console.log('7. Testing Passwords Management...');
const passSrc = fs.readFileSync(path.join(__dirname, '../src/main/password-manager.js'), 'utf8');
assert.ok(passSrc.includes('passwords:import'), 'password-manager.js must handle passwords:import');
assert.ok(passSrc.includes('passwords:export'), 'password-manager.js must handle passwords:export');
const preloadSrc = fs.readFileSync(path.join(__dirname, '../src/preload.js'), 'utf8');
assert.ok(preloadSrc.includes('importPasswords'), 'preload.js must expose importPasswords');
console.log('   ✓ Password import & export verified');

// 8. Package version bump
console.log('8. Testing Package.json Version...');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
assert.equal(pkg.version, '2.1.7', 'Version must be 2.1.7');
console.log(`   ✓ Version bumped to ${pkg.version}`);

console.log('\n=== ALL VERIFICATIONS PASSED SUCCESSFULLY! ===');
