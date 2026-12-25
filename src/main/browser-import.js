const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_BROWSER_BOOKMARK_BYTES = 10 * 1024 * 1024;

const BROWSER_SOURCES = Object.freeze({
  chrome: Object.freeze({
    label: 'Chrome',
    win: ['Google', 'Chrome', 'User Data', 'Default', 'Bookmarks'],
    darwin: ['Google', 'Chrome', 'Default', 'Bookmarks'],
    linux: ['google-chrome', 'Default', 'Bookmarks'],
  }),
  edge: Object.freeze({
    label: 'Edge',
    win: ['Microsoft', 'Edge', 'User Data', 'Default', 'Bookmarks'],
    darwin: ['Microsoft Edge', 'Default', 'Bookmarks'],
    linux: ['microsoft-edge', 'Default', 'Bookmarks'],
  }),
  brave: Object.freeze({
    label: 'Brave',
    win: ['BraveSoftware', 'Brave-Browser', 'User Data', 'Default', 'Bookmarks'],
    darwin: ['BraveSoftware', 'Brave-Browser', 'Default', 'Bookmarks'],
    linux: ['BraveSoftware', 'Brave-Browser', 'Default', 'Bookmarks'],
  }),
});

function baseDir(platform = process.platform, env = process.env) {
  if (platform === 'win32') return env.LOCALAPPDATA || null;
  if (platform === 'darwin') {
    const home = env.HOME || os.homedir();
    return home ? path.join(home, 'Library', 'Application Support') : null;
  }
  const home = env.HOME || env.XDG_CONFIG_HOME || os.homedir();
  if (platform === 'linux' && env.XDG_CONFIG_HOME) return env.XDG_CONFIG_HOME;
  return home ? (platform === 'linux' ? path.join(home, '.config') : home) : null;
}

function resolveBrowserBookmarkFile(browser, { platform = process.platform, env = process.env } = {}) {
  const source = BROWSER_SOURCES[String(browser || '').trim().toLowerCase()];
  if (!source) return null;
  const base = baseDir(platform, env);
  const key = platform === 'win32' ? 'win' : platform;
  const segments = source[key] || source.linux;
  if (!base || !segments) return null;
  return path.join(base, ...segments);
}

function chromeNodeToTree(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 64) return null;
  if (node.type === 'folder') {
    return {
      type: 'folder',
      title: typeof node.name === 'string' && node.name ? node.name : 'Folder',
      children: (Array.isArray(node.children) ? node.children : []).map((child) => chromeNodeToTree(child, depth + 1)).filter(Boolean),
    };
  }
  if (node.type === 'url' && typeof node.url === 'string' && node.url) {
    return { type: 'bookmark', title: typeof node.name === 'string' && node.name ? node.name : node.url, url: node.url };
  }
  return null;
}

function chromeJsonToNodes(parsed) {
  if (!parsed || typeof parsed !== 'object' || !parsed.roots || typeof parsed.roots !== 'object') return [];
  const nodes = [];
  for (const root of Object.values(parsed.roots)) {
    if (!root || typeof root !== 'object') continue;
    if (Array.isArray(root.children)) {
      for (const child of root.children) {
        const node = chromeNodeToTree(child);
        if (node) nodes.push(node);
      }
    } else {
      const node = chromeNodeToTree(root);
      if (node) nodes.push(node);
    }
  }
  return nodes;
}

function readBrowserBookmarks(browser, { fsModule = fs, platform = process.platform, env = process.env } = {}) {
  const browserKey = String(browser || '').trim().toLowerCase();
  if (!BROWSER_SOURCES[browserKey]) {
    const error = new Error(`Unsupported browser: ${browser}`);
    error.code = 'UNSUPPORTED_BROWSER';
    throw error;
  }
  const file = resolveBrowserBookmarkFile(browserKey, { platform, env });
  if (!file) {
    const error = new Error(`Cannot locate ${BROWSER_SOURCES[browserKey].label} data on this system.`);
    error.code = 'BROWSER_NOT_FOUND';
    throw error;
  }
  let stats = null;
  try {
    stats = fsModule.statSync(file);
  } catch {
    stats = null;
  }
  if (!stats || !stats.isFile()) {
    const error = new Error(`No ${BROWSER_SOURCES[browserKey].label} bookmarks found (default profile only). Use Import to select an exported HTML file.`);
    error.code = 'BROWSER_NOT_FOUND';
    throw error;
  }
  if (stats.size > MAX_BROWSER_BOOKMARK_BYTES) {
    const error = new Error('Bookmark import exceeds 10 MiB.');
    error.code = 'BOOKMARK_IMPORT_LIMIT';
    throw error;
  }
  let parsed = null;
  try {
    parsed = JSON.parse(fsModule.readFileSync(file, 'utf8'));
  } catch {
    const error = new Error('The browser bookmark file could not be read.');
    error.code = 'BOOKMARK_IMPORT_READ_FAILED';
    throw error;
  }
  return { file, nodes: chromeJsonToNodes(parsed), label: BROWSER_SOURCES[browserKey].label };
}

module.exports = {
  BROWSER_SOURCES,
  MAX_BROWSER_BOOKMARK_BYTES,
  baseDir,
  chromeJsonToNodes,
  readBrowserBookmarks,
  resolveBrowserBookmarkFile,
};
