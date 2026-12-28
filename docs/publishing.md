# Publishing Launchpad on GitHub

This is the maintainer’s guide for **AbSoriZ/Launchpad**. Contributors can use [CONTRIBUTING.md](../CONTRIBUTING.md). The repository holds source code. A tag names a version of that code. A release attaches ready-to-download ZIPs to a tag. You control each step.

## 1. Check what will become public

In File Explorer, open the Launchpad repository, right-click the folder background and choose **Open in Terminal**. Use PowerShell. Run each command separately and stop on errors.

```powershell
git status --short --branch
git log -1 --format="%h %an %s"
git remote -v
node tools/release-guard.mjs --source
```

For the first upload expect a clean **main** branch, the initial commit by **Absoriz**, no remote and a passing source check. Review the files with `git ls-files`. Never upload the entire development folder through a browser. It also contains ignored local files.

Review [GitHub email settings](https://github.com/settings/emails). Enable **Keep my email addresses private** and the option to block command line pushes that expose your email. Verify your local commit uses the GitHub-provided noreply address before uploading. Check rights to the original code, icon and any other assets. See [third-party notices](../THIRD_PARTY.md).

## 2. Create the empty repository once

1. Sign in to **AbSoriZ** and open [New repository](https://github.com/new). Choose that account as owner and name the repository **Launchpad**.
2. A suggested description is “An open-source video editor for making YouTube videos with optional AI agents. Plan, edit, review and export on your computer.”
3. Choose **Public** when ready for everyone to see the source. For a private rehearsal choose **Private** and review visibility before sharing. Leave README, .gitignore and license creation off. They are already committed.
4. Choose **Create repository**. If the name is already taken, check the existing repository before proceeding. Never overwrite an existing history.

## 3. Upload the reviewed commit

The second command below makes the source visible to anyone with repository access. The first one just records the destination locally.

```powershell
git remote add origin https://github.com/AbSoriZ/Launchpad.git
git push -u origin main
```

Use Git Credential Manager’s browser sign-in if prompted. Do not paste account passwords or tokens into the commands. If **origin already exists**, inspect `git remote -v`. If the push is rejected, stop and check the account, permissions and repository contents. Avoid force pushes.

Refresh the repository. Confirm the README, screenshot, MIT license and single initial commit are visible. Check **Actions → Source checks**. Under **Settings → Advanced Security**, enable private vulnerability reporting for the public repository. Check that Issues are enabled. Add topics such as **video-editor**, **video-editing**, **mcp** and **ai-agents** under About.

## 4. Rehearse a desktop release

Under **Actions → Desktop release → Run workflow**, choose **main**, leave **release_tag** empty and leave **create_draft** unchecked. Start the run. It builds the desktop packages and checks them on Windows, macOS and Linux. It does not create a release.

Open the completed run, scroll to **Artifacts** and download **desktop**. Extract this outer archive first. Use the [checksum commands](../RELEASE.md#install-an-update) before opening the ZIP for your OS. On Windows and a real Mac, try the following with disposable media.

- Launch from the extracted package. Check the first-launch prompts, file picker, menus and keyboard shortcuts.
- Create an empty project, import a clip with audio, trim, add a note and undo. Save, quit and reopen.
- Export a short MP4 and play it with sound. Export a project ZIP, open it on the other machine and verify the media.
- Verify the manual opens and a new OS profile starts with an empty library. Note any missing prerequisites, unsigned app warnings or GPU limitations.

The automated startup checks do not test every native dialog or GPU. If a check fails, correct the code, push a new commit and repeat before tagging.

## 5. Tag the first tested version

Use the commit you just tested. Confirm the version and compare the full commit hash with the successful run. These commands assume version 0.1.0.

```powershell
git status --short --branch
git rev-parse HEAD
node -p "require('./package.json').version"
git tag -a v0.1.0 -m "Launchpad 0.1.0"
git push origin v0.1.0
```

Pushing the tag starts another verification run. Wait for it to pass. If a tag exists, inspect it before proceeding. Keep published tags immutable.

## 6. Prepare and publish the downloads

1. Run **Desktop release** manually again using **main**. Enter **v0.1.0** for **release_tag**, select **create_draft** and start the run. This rebuilds and checks the tagged source. Successful checks allow the workflow to create an unpublished draft.
2. Open **Releases**, edit the draft and inspect the release notes. Include the main changes, tested systems and limitations. Mention the unsigned Mac build. For an early testing release, select **Set as a pre-release**.
3. Verify the draft includes **Launchpad-windows.zip**, **Launchpad-mac.zip**, **Launchpad-linux.zip** and **SHA256SUMS.txt**. Check these exact downloads against the draft checksum file. Build timestamps can change checksums between runs. Try the actual packages before publishing.
4. When ready, click **Publish release** yourself. Check the [public releases page](https://github.com/AbSoriZ/Launchpad/releases) while signed out and test the download links. GitHub also lists source archives separately.

## 7. Maintain later versions

Keep regular commit history after the first push. Review incoming issues, use a branch and pull request for each change, and check the automated results before merging. Update [the changelog](../CHANGELOG.md) and bump the package and lockfile together. For example, run `npm version patch --no-git-tag-version` for a patch update, inspect the diff and commit the reviewed changes. Test the merged version, then repeat steps 4–6 with the new version number. Users update by downloading the new ZIP and keeping their library.

## GitHub references

[Upload an existing repository](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github) · [Email privacy](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference) · [Manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) · [Manage releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) · [Private reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configuring-private-vulnerability-reporting-for-a-repository)
