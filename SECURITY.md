# Security and privacy

## Reporting a problem

Use [private vulnerability reporting](https://github.com/AbSoriZ/Launchpad/security/advisories/new) if the maintainer has enabled it. Otherwise ask the maintainer for a private channel before sending details. Include the version, OS and a minimal example using disposable files. Keep credentials, personal project paths, profiles, logs and real footage out of public issues.

## Trust boundaries

- Launchpad runs on loopback. Start it from its launcher. Keep the profile private to your OS account. Local software running as you can read your files and act with your permissions. Do not expose the service through a proxy or port forward.
- Add only workspaces and media you trust. A workspace can supply executable player code, renderer tools and paths to external media. Review custom code before enabling it. A project's own scripts run only after you trust that project folder in the desktop app; local agents and MCP clients cannot do that for you. Opening a project does not isolate its scripts from your account.
- Review **Settings → AI → Manage connections** after upgrading. Saved permissions persist. Local stdio starts with Full access. All local MCP clients share one grant. Launchpad accepts MCP only through a local process started by the client. Prefer Read only for a single project. Editor can change its files. Full includes all projects and restarts.
- A workspace folder gives its projects access to all the media inside it, including media in other projects' folders. Add the narrowest folder that holds what you need.
- The YouTube search bar in Preview sends the words you typed, with the project's language and region, to YouTube and downloads the covers and channel pictures of the results. YouTube sees your internet address, as with any search. Nothing is sent until you press Enter or the search button, no account is used, and agents cannot start a search. Results are kept in your profile's cache and in the project.
- AI requests can send prompts, script text, media descriptions and timeline notes to the selected client or provider. Built-in editing jobs receive temporary access to one timeline through Launchpad. The provider application has its own OS permissions. Review it separately. Disable built-in AI and revoke external clients when working offline.

## Project transfers

Only open projects and media from a trusted source. Launchpad extracts its own ZIP format into a new private staging folder, checks the file list and integrity, and installs a new project under a fresh ID. A checksum detects accidental changes. It does not identify the sender. A project ZIP can contain full recordings, scripts, notes and unused footage. Keep it separate from application downloads.

## Before distribution

Follow [the release checklist](RELEASE.md). Review the complete source history, license terms and actual ZIP contents. Keep profiles, media and credentials out of the checkout. A digest verifies a file against a checksum you trust. It does not establish the publisher’s identity. Test each target OS and review signature and notarization status before recommending an installation.
