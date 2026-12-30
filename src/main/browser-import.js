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

const PROFILE_DIR_PATTERN = /^Profile \d+$/i;

function isValidProfileDir(profileDir) {
  return typeof profileDir === 'string' && (profileDir === 'Default' || PROFILE_DIR_PATTERN.test(profileDir));
}

function resolveBrowserDataDir(browser, { platform = process.platform, env = process.env } = {}) {
  const source = BROWSER_SOURCES[String(browser || '').trim().toLowerCase()];
  if (!source) return null;
  const base = baseDir(platform, env);
  const key = platform === 'win32' ? 'win' : platform;
  const segments = source[key] || source.linux;
  if (!base || !segments || segments.length < 2) return null;
  return path.join(base, ...segments.slice(0, -2));
}

function resolveBrowserBookmarkFile(browser, { platform = process.platform, env = process.env, profileDir = 'Default' } = {}) {
  if (!isValidProfileDir(profileDir)) return null;
  const dataDir = resolveBrowserDataDir(browser, { platform, env });
  return dataDir ? path.join(dataDir, profileDir, 'Bookmarks') : null;
}

function isRegularFile(fsModule, filePath) {
  try {
    return Boolean(fsModule.statSync(filePath)?.isFile());
  } catch {
    return false;
  }
}

function profileSortKey(dir) {
  if (dir === 'Default') return -1;
  const match = /^Profile (\d+)$/i.exec(dir);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function listBrowserProfiles(browser, { fsModule = fs, platform = process.platform, env = process.env } = {}) {
  const browserKey = String(browser || '').trim().toLowerCase();
  const dataDir = BROWSER_SOURCES[browserKey] ? resolveBrowserDataDir(browserKey, { platform, env }) : null;
  if (!dataDir) return [];
  let entries;
  try {
    entries = fsModule.readdirSync(dataDir, { withFileTypes: true });
  } catch {
    return [];
  }
  let infoCache = null;
  try {
    const localState = JSON.parse(fsModule.readFileSync(path.join(dataDir, 'Local State'), 'utf8'));
    if (localState?.profile?.info_cache && typeof localState.profile.info_cache === 'object' && !Array.isArray(localState.profile.info_cache)) {
      infoCache = localState.profile.info_cache;
    }
  } catch {}
  const dirs = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = typeof entry === 'string' ? entry : entry?.name;
    if (!isValidProfileDir(name)) continue;
    if (typeof entry === 'object' && entry !== null && typeof entry.isDirectory === 'function' && !entry.isDirectory()) continue;
    dirs.push(name);
  }
  dirs.sort((a, b) => profileSortKey(a) - profileSortKey(b) || a.localeCompare(b));
  const profiles = [];
  for (const dir of dirs) {
    const file = path.join(dataDir, dir, 'Bookmarks');
    if (!isRegularFile(fsModule, file)) continue;
    const meta = infoCache && Object.hasOwn(infoCache, dir) ? infoCache[dir] : null;
    const friendly = [meta?.name, meta?.shortcut_name, meta?.gaia_name].find((v) => typeof v === 'string' && v.trim());
    profiles.push({ profileDir: dir, name: friendly ? friendly.trim() : dir, file });
  }
  return profiles;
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

function readBrowserBookmarks(browser, { fsModule = fs, platform = process.platform, env = process.env, profileDir } = {}) {
  const browserKey = String(browser || '').trim().toLowerCase();
  if (!BROWSER_SOURCES[browserKey]) {
    const error = new Error(`Unsupported browser: ${browser}`);
    error.code = 'UNSUPPORTED_BROWSER';
    throw error;
  }
  const hasExplicitProfile = profileDir !== undefined && profileDir !== null;
  if (hasExplicitProfile && !isValidProfileDir(profileDir)) {
    const error = new Error(`Invalid browser profile directory: ${profileDir}`);
    error.code = 'INVALID_PROFILE_DIR';
    throw error;
  }
  let resolvedProfileDir = hasExplicitProfile ? profileDir : 'Default';
  let file = resolveBrowserBookmarkFile(browserKey, { platform, env, profileDir: resolvedProfileDir });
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
  if ((!stats || !stats.isFile()) && !hasExplicitProfile) {
    const fallback = listBrowserProfiles(browserKey, { fsModule, platform, env })[0];
    if (fallback) {
      resolvedProfileDir = fallback.profileDir;
      file = fallback.file;
      try { stats = fsModule.statSync(file); } catch { stats = null; }
    }
  }
  if (!stats || !stats.isFile()) {
    const error = new Error(
      hasExplicitProfile
        ? `No ${BROWSER_SOURCES[browserKey].label} bookmarks found for profile "${profileDir}". Use Import to select an exported HTML file.`
        : `No ${BROWSER_SOURCES[browserKey].label} bookmarks found. Use Import to select an exported HTML file.`,
    );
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
  return { file, nodes: chromeJsonToNodes(parsed), label: BROWSER_SOURCES[browserKey].label, profileDir: resolvedProfileDir };
}

module.exports = {
  BROWSER_SOURCES,
  MAX_BROWSER_BOOKMARK_BYTES,
  baseDir,
  chromeJsonToNodes,
  listBrowserProfiles,
  readBrowserBookmarks,
  resolveBrowserBookmarkFile,
};
