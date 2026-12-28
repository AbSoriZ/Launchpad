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

## From version tag to release draft

1. Verify the commit and package version. A new tag such as `v0.1.1` must match version `0.1.1` in `package.json`. Follow [the tagging steps](docs/publishing.md#4-push-one-new-version-tag).
2. Pushing that tag automatically starts **Desktop release**. The workflow skips existing releases and drafts. A single build creates the ZIPs and checksums. Windows, macOS and Linux each check their package from that build.
3. After all three checks pass, the workflow verifies the checksums and tag again and attaches the tested files to a draft. Review the draft and try the downloads before choosing **Publish release**. Publication is manual.

If a runner or network failure interrupts the workflow, use **Actions → Desktop release → the failed run → Re-run failed jobs**. Successful jobs keep their outputs, so a failed platform check or draft step can reuse the original build while its artifact is available. If a draft already exists, check its assets for completeness before publishing. The workflow leaves it untouched. For a code fix, update the package version and create a fresh tag.

See [GitHub’s retry guide](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) and [GitHub CLI release options](https://cli.github.com/manual/gh_release_create).
