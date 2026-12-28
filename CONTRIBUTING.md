# Contributing to Launchpad

Bug reports, documentation corrections and small, focused changes are welcome. For a substantial feature, open an issue with an example of the editing problem before starting a large patch. The maintainers review changes and manage releases.

## Report a bug

Search existing issues first. Include the app version, OS, installation method, steps, expected behavior and actual result. Reproduce with a blank project or short generated clip when possible. Remove personal paths, footage, tokens and account details. Report security concerns privately using [SECURITY.md](SECURITY.md).

## Develop and test

1. Fork the repository on GitHub, clone your copy and create a branch for one change. See [GitHub’s pull request guide](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request-from-a-fork).
2. Use Node.js 24 and run `npm ci` and `npm run build:live` from the root. Use a disposable profile and unused loopback port for manual tests. [AGENTS.md](AGENTS.md) maps the source and lists test commands.
3. Add a regression test or document how to reproduce the change. Verify relevant shortcuts and small windows. For timeline changes, check linked sound and undo. For media changes, test transfers and missing files.
4. Run the relevant checks, then `npm test` for broader changes. Set `CHROME` to your browser executable. Media tests need FFmpeg and ffprobe. Run `node tools/release-guard.mjs --source` before submitting. Review any allowlist changes carefully.
5. Open a pull request describing the user-visible result, steps to verify, OS tested and remaining limitations. Keep generated release ZIPs and personal projects out of Git.

Launchpad development is AI-assisted. Review every proposed change, test it and explain the result. Never send private issue content, credentials or footage to an AI service. Only contribute work you have permission to submit under the [MIT License](LICENSE). Preserve dependency notices.

Keep discussion constructive and specific. Respect contributors’ privacy. Maintainers may remove harassment, spam or sensitive material.
