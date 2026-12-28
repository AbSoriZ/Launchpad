# Desktop releases

New maintainer? Start with [Publishing on GitHub](docs/publishing.md) for the first upload, checks and draft release.

## Install an update

Once a maintainer publishes a release, open **Releases** in the repository. Download the ZIP for macOS, Windows or Linux and **SHA256SUMS.txt** from the same release. The GitHub source archives lack desktop launchers. Compare the ZIP digest with the matching line in **SHA256SUMS.txt** before extracting.

- On macOS, run `shasum -a 256 Launchpad-mac.zip` in the download directory.
- On Windows, run `Get-FileHash -Algorithm SHA256 -LiteralPath .\Launchpad-windows.zip` in PowerShell in the download directory.

Quit Launchpad, back up the profile and project folders, and extract the complete new package. Keep the previous package until the new one opens. Follow the [quick start](START-HERE.md) for prerequisites, first launch and data locations. The Windows launcher uses the current user’s Launchpad profile unless LAUNCHPAD_DATA overrides it. The Mac build is unsigned.

## Check a candidate

Before sharing source, review the full Git history, distribution rights, account configuration, file access and the desktop allowlist. Keep personal workspaces, credentials and browser profiles local.

From the repository root with Node.js 24 and npm installed, run the following in a clean checkout.

```sh
node tools/release-guard.mjs --source
npm ci
npm run build:live
node test/security.mjs
node test/desktop-safety.mjs
node test/media-import.mjs
node test/project-zip.mjs
node test/transfer.mjs
npm run test:desktop
npm run package:desktop
node tools/release-guard.mjs
node test/packaged-start.mjs dist
```

The reader guides ship beside the launcher. The offline source guard compares the Git index and visible new files to two lists. Put runtime code in `tools/desktop-files.json` and source-only files in `sourceOnly` in `tools/release-guard.mjs`. Review the path rules before introducing a new file type. The guard checks both staged and working bytes for recognizable credentials and home paths. It reports the category without printing a matching value. An ignored personal folder stays outside this scan. Review Git history and media manually before sharing. Pattern checks cannot guarantee privacy.

Run the full guard on the build machine after packaging, with the same installed dependencies and Node version. It verifies the archive member list, recreates each ZIP with its recorded build time and compares the bytes and checksum file. Keep only the three release ZIPs and **SHA256SUMS.txt** in the output directory. A mismatch blocks the workflow before artifact upload.

The last command checks the ZIP for the current OS. It verifies the digest, extracts into a fresh temporary directory and starts the bundled Node service with a disposable profile. It checks the local sign-in, initial project state and core UI files. On macOS it also validates the bundle metadata and runs the executable launcher in setup diagnostic mode.

The **Desktop release** workflow builds once and checks the same artifacts on macOS, Windows and Linux. A manual run defaults to verification only. A version tag push also runs verification only. Review the workflow artifact and complete a hands-on test for first launch, file dialogs, timeline editing, Save As, MP4 export and reopening a saved project. Automated checks do not cover signing prompts, the native windows or GPU encoding.

## Prepare a draft after approval

1. Verify the approved commit and the exact version tag. For example, package version `0.1.0` requires tag `v0.1.0`. The workflow must be present on the default branch and the tag.
2. Only after approval, run **Desktop release** manually on the default branch, enter the existing tag in **release_tag** and select **create_draft**. The GitHub CLI equivalent is `gh workflow run release.yml -f release_tag=v0.1.0 -f create_draft=true`. Substitute the approved tag.
3. Review the new draft and its three ZIPs and checksums. Publication requires a separate decision in GitHub Releases. No job publishes automatically.

See [GitHub’s manual workflow guide](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/manually-running-a-workflow) and [GitHub CLI release options](https://cli.github.com/manual/gh_release_create).
