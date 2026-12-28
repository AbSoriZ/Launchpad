// Which installed browser can draw Launchpad's own window ("app" mode: no tabs, no address bar), per system.
// Kept apart from app.mjs so it can be checked without starting the app.
import os from 'node:os';
import path from 'node:path';

/** The browser programs to try, in order of preference. */
export function engineCandidates(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
    const names = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe'];
    return names.flatMap((name) => roots.map((root) => path.win32.join(root, name)));
  }
  if (platform === 'darwin') {
    const folders = ['/Applications', path.posix.join(home.replace(/\\/g, '/'), 'Applications')];
    const names = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'];
    return names.flatMap((name) => folders.map((dir) => path.posix.join(dir, `${name}.app`, 'Contents', 'MacOS', name)));
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge','/usr/bin/brave-browser','/snap/bin/chromium','/opt/google/chrome/chrome'];
}

/**
 * The Mac window host (launcher/mac/Window.swift), when this app runs inside it. It can also draw and encode an
 * export with WebKit, so a Mac needs no other browser. The host names itself in LAUNCHPAD_WEBKIT.
 */
export function webkitHost(platform = process.platform, env = process.env) {
  return platform === 'darwin' && env.LAUNCHPAD_WEBKIT ? env.LAUNCHPAD_WEBKIT : null;
}
/** The program that renders an export: an installed browser first, else the Mac host. `webkit` says which kind. */
export function renderEngine(isFile, platform = process.platform, env = process.env) {
  const program = [env.CHROME, ...engineCandidates(platform, env)].find((f) => f && isFile(f));
  if (program) return { program, webkit: false };
  const host = webkitHost(platform, env);
  return host && isFile(host) ? { program: host, webkit: true } : { program: null, webkit: false };
}

/** How the system opens a web address in the default browser: [program, arguments]. */
export function openCommand(url, platform = process.platform) {
  return platform === 'win32' ? ['explorer.exe', [url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
}

// Keep renderer selection separate from timeline and project code.
export function renderBackend(platform=process.platform,env=process.env){
  return env.LAUNCHPAD_RENDERER==='webcodecs' || (platform!=='win32' && env.LAUNCHPAD_RENDERER!=='native') ? 'webcodecs' : 'native';
}
