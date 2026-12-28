#!/usr/bin/env node
// Builds the Mac version of Launchpad: "Launchpad.app", an ordinary Mac app bundle with the program
// inside it, packed as dist/Launchpad-mac.zip. On the Mac: unpack the zip, move the app to Applications,
// double-click it. (The Mac has an app of its own called Launchpad, hence the longer name.)
//   node tools/make-mac-app.mjs                the zip; works on Windows and on a Mac
//   node tools/make-mac-app.mjs --app <folder> also writes the bundle itself into that folder (on a Mac it is
//                                              then ready to open; on Windows the files cannot be marked as programs)
// The zip is written here instead of with a zip program because it has to carry the Mac's "this file is a
// program" mark for the launcher, which Windows tools drop.
// What the bundle needs on the Mac: Node.js 22.12 or newer. Its window and its exports are drawn by WebKit, which is
// part of macOS, through the window program launcher/mac/LaunchpadWindow (built on a Mac by launcher/mac/build.sh and
// kept in the repository, because this script also runs where it cannot be compiled). An installed Chrome, Edge,
// Brave or Chromium is still used for exports when there is one. Its data goes to
// ~/Library/Application Support/Launchpad.
import fs from 'node:fs';
import path from 'node:path';
import { NODE_CHECK, programEntries, guides, zip, writeTree } from './package-app.mjs';
export { zip, writeTree };
import { fileURLToPath } from 'node:url';
import { MAC_APP_NAME } from '../shared/app-name.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BUNDLE = `${MAC_APP_NAME}.app`;
export const ZIP_NAME = 'Launchpad-mac.zip';
const FILE = 0o100644, RUNS = 0o100755, DIR = 0o040755;

/** The launcher inside the bundle: finds Node.js, runs the app, and says in a dialog what went wrong if it cannot. */
export const LAUNCHER = String.raw`#!/bin/sh
# Opens Launchpad on a Mac: finds Node.js, then runs the app that is inside this bundle. The app opens its own
# window and ends when that window is closed. Written by tools/make-mac-app.mjs; change it there.
NAME="Launchpad"
export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/local/bin:$HOME/.local/bin:$PATH"
APP="$(cd "$(dirname "$0")/../Resources/app" && pwd)"
# The window program beside this file draws Launchpad's window and its exports with WebKit, which is part of macOS.
WINDOW="$(cd "$(dirname "$0")" && pwd)/LaunchpadWindow"
LOGFILE="$HOME/Library/Application Support/$NAME/app-window.log"

say() { /usr/bin/osascript -e "display dialog \"$1\" with title \"$NAME\" buttons {\"OK\"} default button 1 with icon caution" >/dev/null 2>&1; }

# Video export requires Node.js 22.12 or newer. A double-clicked app does not get the Terminal's PATH, so the usual places are looked at.
executable() { [ -f "$1" ] && [ -x "$1" ]; }
fits() { executable "$1" && "$1" -e '${NODE_CHECK}' >/dev/null 2>&1; }
find_node() {
NODE=""
for c in "$LAUNCHPAD_NODE" "$(command -v node)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" /opt/local/bin/node; do
  if fits "$c"; then NODE="$c"; break; fi
done
if [ -z "$NODE" ]; then   # version managers keep one folder per version: the last one that fits is taken
  for c in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node "$HOME"/Library/Application\ Support/fnm/node-versions/*/installation/bin/node "$HOME"/.asdf/installs/nodejs/*/bin/node; do
    if fits "$c"; then NODE="$c"; fi
  done
fi
if [ -z "$NODE" ]; then   # last resort: ask the user's own shell where node is
  for s in /bin/zsh /bin/bash; do
    c="$("$s" -lic 'command -v node' 2>/dev/null | tail -n 1)"
    if fits "$c"; then NODE="$c"; break; fi
  done
fi
}

# Gather all results before showing one native dialog. This also works before Node is installed.
check_setup() {
  hash -r
  find_node
  NODE_STATUS="Install LTS (22.12 or newer)"
  if [ -n "$NODE" ]; then NODE_STATUS="Ready"; fi
  MEDIA_STATUS="Install FFmpeg and ffprobe"
  if ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1; then MEDIA_STATUS="Ready"; fi
  BROWSER_STATUS="Install Chrome"
  for browser in "Google Chrome" "Microsoft Edge" "Brave Browser" Chromium; do
    for dir in /Applications "$HOME/Applications"; do
      if executable "$dir/$browser.app/Contents/MacOS/$browser"; then
        BROWSER_STATUS="Ready ($browser)"
        break 2
      fi
    done
  done
  if [ "$BROWSER_STATUS" = "Install Chrome" ] && executable "$WINDOW"; then BROWSER_STATUS="Ready (built in)"; fi
  # Check the same custom executable that the editor and renderer will actually use.
  if executable "$LAUNCHPAD_ENGINE"; then
    BROWSER_STATUS="Ready (custom browser)"
    if ! executable "$CHROME"; then export CHROME="$LAUNCHPAD_ENGINE"; fi
  elif executable "$CHROME"; then
    export LAUNCHPAD_ENGINE="$CHROME"
    BROWSER_STATUS="Ready (custom browser)"
  else
    unset LAUNCHPAD_ENGINE CHROME
  fi
}

while :; do
  check_setup
  if [ -n "$LAUNCHPAD_DRY" ]; then
    printf 'node: %s\napp: %s\nmedia: %s\nbrowser: %s\n' "$NODE" "$APP/app.mjs" "$MEDIA_STATUS" "$BROWSER_STATUS"
    exit 0
  fi
  if [ -z "$NODE" ]; then
    url='https://nodejs.org/en/download'
    action="Get Node.js"
    help="Select LTS and run the macOS installer. Then return here and click Check Again."
    leave="Quit"
  elif [ "$MEDIA_STATUS" != Ready ]; then
    leave="Open Editor"
    action="Get FFmpeg"
    url='https://ffmpeg.org/download.html'
    help="Install both tools in /usr/local/bin or /opt/homebrew/bin. With Homebrew, run brew install ffmpeg in Terminal. Then click Check Again. Without these tools, video import and export are unavailable."
    if command -v brew >/dev/null 2>&1; then
      url='https://formulae.brew.sh/formula/ffmpeg'
      action="Homebrew Guide"
    fi
  elif [ "$BROWSER_STATUS" = "Install Chrome" ]; then
    leave="Open Editor"
    action="Get Chrome"
    url='https://www.google.com/chrome/'
    help="Download Chrome and drag it into Applications. Then click Check Again. Video export needs a supported browser with hardware H.264 encoding."
  else
    break
  fi
  message="Node.js — $NODE_STATUS
FFmpeg + ffprobe — $MEDIA_STATUS
Chrome or compatible browser — $BROWSER_STATUS

$help"
  reply=$(/usr/bin/osascript - "$message" "$leave" "$action" <<'APPLESCRIPT'
on run argv
  set exitLabel to item 2 of argv
  set helpLabel to item 3 of argv
  set answer to display dialog (item 1 of argv) with title "Launchpad Setup" buttons {exitLabel, helpLabel, "Check Again"} default button "Check Again"
  return button returned of answer
end run
APPLESCRIPT
  ) || exit 0
  case "$reply" in
    "Check Again") continue ;;
    "Open Editor") [ -n "$NODE" ] && break || exit 0 ;;
    "$action") /usr/bin/open "$url" || say "Open $url in your browser." ;;
    *) exit 0 ;;
  esac
done


export PATH="$(dirname "$NODE"):$PATH"
# Launchpad's own window. It reports a start that failed itself. LAUNCHPAD_ENGINE asks for a browser's window instead.
if [ -z "$LAUNCHPAD_ENGINE" ] && executable "$WINDOW"; then exec "$WINDOW" "$NODE" "$APP/app.mjs"; fi
"$NODE" "$APP/app.mjs"
code=$?
case "$code" in
  0) ;;
  2) say "Another program is using the port Launchpad needs (4477), so it could not start.\\n\\nClose that program and open $NAME again." ;;
  *) say "$NAME stopped because of an error. Details are in:\\n$LOGFILE" ;;
esac
exit "$code"
`;

export function infoPlist(version) {
  const pairs = [
    ['CFBundleName', MAC_APP_NAME], ['CFBundleDisplayName', MAC_APP_NAME], ['CFBundleIdentifier', 'local.launchpad'],
    ['CFBundleVersion', version], ['CFBundleShortVersionString', version], ['CFBundlePackageType', 'APPL'],
    ['CFBundleExecutable', 'launchpad'], ['CFBundleIconFile', 'Launchpad'], ['CFBundleInfoDictionaryVersion', '6.0'],
    ['LSMinimumSystemVersion', '11.0'],
  ];
  // The launcher is a script, which says nothing about the chip it is for: without LSArchitecturePriority a Mac with
  // an Apple chip takes the app for an Intel one and asks to install Rosetta. The bundle's process becomes the window
  // program (the launcher hands over to it), so the app has its Dock icon and menu bar like any other.
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">', '<plist version="1.0">', '<dict>',
    ...pairs.map(([k, v]) => `  <key>${k}</key><string>${v}</string>`), '  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>', '  <key>NSHighResolutionCapable</key><true/>', '</dict>', '</plist>', ''].join('\n');
}

/** A Mac icon file from the pictures already inside launchpad.ico (32, 64 and 256 pixels; nothing is scaled up). */
export function icnsFromIco(ico) {
  const pngs = new Map();
  for (let i = 0, n = ico.readUInt16LE(4); i < n; i++) {
    const at = 6 + i * 16, size = ico.readUInt32LE(at + 8), from = ico.readUInt32LE(at + 12), img = ico.subarray(from, from + size);
    if (img.length > 8 && img.readUInt32BE(0) === 0x89504e47) pngs.set(ico[at] || 256, img);
  }
  const chunks = [['ic11', 32], ['ic12', 64], ['ic08', 256], ['ic13', 256]].filter(([, px]) => pngs.has(px)).map(([type, px]) => {
    const head = Buffer.alloc(8); head.write(type, 0, 'latin1'); head.writeUInt32BE(8 + pngs.get(px).length, 4);
    return Buffer.concat([head, pngs.get(px)]);
  });
  if (!chunks.length) throw new Error('launchpad.ico holds no PNG pictures to make the Mac icon from.');
  const body = Buffer.concat(chunks), head = Buffer.alloc(8); head.write('icns', 0, 'latin1'); head.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([head, body]);
}

export const HOW_TO_OPEN = fs.readFileSync(path.join(ROOT,'START-HERE.md'),'utf8');

/** Every file of the bundle (and the note beside it) as {name, data, mode}; folders end in "/". */
export function bundleEntries(root = ROOT) {
  const out = [], base = `${BUNDLE}/Contents`;
  const dir = (name) => out.push({ name: name + '/', mode: DIR });
  const file = (name, data, mode = FILE) => out.push({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), mode });
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  dir(BUNDLE); dir(base); file(`${base}/Info.plist`, infoPlist(version)); file(`${base}/PkgInfo`, 'APPL????');
  dir(`${base}/MacOS`); file(`${base}/MacOS/launchpad`, LAUNCHER, RUNS);
  file(`${base}/MacOS/LaunchpadWindow`, fs.readFileSync(path.join(root, 'launcher', 'mac', 'LaunchpadWindow')), RUNS);   // built by launcher/mac/build.sh
  dir(`${base}/Resources`); file(`${base}/Resources/Launchpad.icns`, icnsFromIco(fs.readFileSync(path.join(root, 'launchpad.ico'))));
  dir(`${base}/Resources/app`);
  for(const item of programEntries(root)) file(base+'/Resources/app/'+item.name,item.data,item.mode);
  file('How to open.txt', HOW_TO_OPEN);
  file('README.md', HOW_TO_OPEN);
  for(const item of guides(root)) file(item.name,item.data,item.mode);
  return out;
}

if (process.argv[1] && path.basename(process.argv[1]) === 'make-mac-app.mjs') {
  const entries = bundleEntries();
  const dist = path.join(ROOT, 'dist'); fs.mkdirSync(dist, { recursive: true });
  const target = path.join(dist, ZIP_NAME), bytes = zip(entries);
  fs.writeFileSync(target, bytes);
  console.log(`Wrote ${target.split(path.sep).join('/')} (${entries.filter((e) => !e.name.endsWith('/')).length} files, ${(bytes.length / 1024).toFixed(0)} KB)`);
  const at = process.argv.indexOf('--app');
  if (at > 0 && process.argv[at + 1]) {
    const folder = path.resolve(process.argv[at + 1]);
    fs.rmSync(path.join(folder, BUNDLE), { recursive: true, force: true });
    writeTree(entries.filter((e) => e.name.startsWith(BUNDLE)), folder);
    console.log(`Wrote ${path.join(folder, BUNDLE).split(path.sep).join('/')}${process.platform === 'win32' ? ' (for a look only: Windows cannot mark the launcher as a program)' : ''}`);
  }
}
