# Working on Launchpad

Launchpad is a local desktop video editor for Windows, macOS and Linux. Keep the app usable with an empty library, no accounts and no external workspace. Use generic project names and generated media in examples and tests.

## Editing a video instead of the app

Before changing a timeline through Launchpad, read [MANUAL.md](MANUAL.md), [docs/agents.md](docs/agents.md) and the full description of the `edit_command` tool. **Never rebuild an existing timeline** by deleting its clips and adding your own list, from a script or by hand: Launchpad refuses it. If a command is missing, add it to Launchpad instead of working around it. Take a segment out with `remove`. Add or remove time with `ripple`, which moves every sync-locked track together. Keep sounds linked and use `pin` for graphics that must follow a clip. Avoid moving clips one by one.

## Find the change

- Start with [README.md](README.md) and [START-HERE.md](START-HERE.md) for user-visible behavior. Run commands from the repository root. Use Node.js 24 for parity with release builds and `npm ci` for a fresh development checkout.
- `app.mjs` launches the desktop app. `server.mjs` serves the UI and routes requests to modules in `lib/`. Check `lib/store.mjs` and `lib/workspace.mjs` before changing profile or project discovery.
- For timeline changes, follow the gesture in `public/js/editor.js` through the command in `lib/editor.mjs`. Keep validation and undo in the command layer so the UI and local automation agree. Test locked tracks, linked sound, empty timelines and undo for affected operations.
- For menus and shortcuts, check `public/js/app.js`, `public/js/appmenu.js` and `public/js/menubar.js` alongside the editor. Respect text-field focus, platform modifiers and compact windows. Give icon buttons accessible names and tooltips.
- Project archives use `lib/project-zip.mjs`, `lib/transfer.mjs` and `lib/transfer-media.mjs`. Check missing media and reopening on a different machine. Preserve originals when an import fails.

## Protect local data

Read [SECURITY.md](SECURITY.md) before changing file access, automation or transfers. Keep the app on loopback and MCP on local stdio. Preserve session checks, project permissions and path containment. Never put private paths, account details, media, logs or profiles in commits or test output.

Use disposable projects. For manual checks, set `LAUNCHPAD_DATA` to a new temporary directory outside the checkout, choose an unused `LAUNCHPAD_PORT`, and set `LAUNCHPAD_BUILTIN_AI=off` before running `node app.mjs`. Avoid sending test commands to an open user session.

- For MP4 export on the Mac and other WebCodecs platforms, start in `canvas-player/tools/export.cjs`. `canvas-player/tools/smart-web.cjs` decides which frames Smart Re-Export may reuse: anything new that changes a frame's picture has to be part of its key or stamp.

## Verify the change

Run the focused tests for what changed. Add regression coverage for fixed behavior.

| Area | Commands |
| --- | --- |
| Timeline and browser interactions | `node test/editor-commands.mjs`, `node test/rebuild-guard.mjs`, `node test/tooltips.mjs`, `node test/preview-links.mjs` (Mac), `node test/graphics-backdrop.mjs` (Mac), `node test/audio-formats.mjs` |
| Export | `node test/smart-export.mjs`, `node test/workspace-export.mjs` |
| Media and transfer | `node test/media-import.mjs`, `node test/project-zip.mjs`, `node test/transfer.mjs` |
| Access and desktop integration | `node test/security.mjs`, `node test/desktop-safety.mjs` |
| Full smoke suite | `npm test` |

Set `CHROME` to the browser executable for browser tests. Media checks use FFmpeg and ffprobe. The smoke suite includes the browser tests, so run those sequentially. Report the platforms actually tested and any skipped checks.

## Prepare a release

- Run `node tools/release-guard.mjs --source` when changing the tracked file set. Review each addition. Runtime inputs belong in `tools/desktop-files.json` and development files and separate reader guides in `sourceOnly` in `tools/release-guard.mjs`.
- When changing the manual or other shipped guides, check the wrapper files in the package builders and run `npm run test:desktop` to check offline links.
- Rebuild the generated collaboration dependencies with `npm run build:live` when their inputs change. Follow [RELEASE.md](RELEASE.md) for package checks and platform testing.
- Keep project ZIPs separate from application downloads. Leave pushes, tags, drafts and publication to the maintainer unless explicitly requested.
