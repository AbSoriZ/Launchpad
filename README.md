# Launchpad

**An open-source video editor for creators who want to work with AI agents.**

[Downloads](https://github.com/AbSoriZ/Launchpad/releases) · [Install](START-HERE.md) · [User manual](MANUAL.md) · [Working with agents](docs/agents.md) · [Contribute](CONTRIBUTING.md)

Launchpad began with a simple goal — make it easier to create videos for YouTube with the help of agents. Plan a video, write a script, edit footage and compare title and thumbnail ideas in one project. You can also start with a blank timeline and skip the planning steps.

![Launchpad editing a sample video with three clips, linked audio and a note about title timing](docs/editor.png)

## How an agent fits into an edit

Suppose your introduction feels slow. Ask an agent to compare the opening script with the first 30 seconds of your timeline and suggest a shorter cut. Review its timecodes, then let it edit a copy of the project. Play through the change with sound, keep it or undo it. You can leave a note at the exact frame where you want another pass.

The editor works without AI. When you connect an agent, **review its permissions first**. Local Model Context Protocol (MCP) clients share **Full access** by default, including all projects and application restarts. Choose **Read only** and a test project for a first review. A connected responder can receive saved notes automatically. [Set up a client and try a review](docs/agents.md).

## Get started

Open [Releases](https://github.com/AbSoriZ/Launchpad/releases) and expand **Assets** for the version you want. Choose a desktop ZIP. GitHub's **Source code** downloads are for developers. Until a release is available, follow the source instructions below.

| Platform | Download | After extraction |
| --- | --- | --- |
| Windows | `Launchpad-windows.zip` | Double-click `Launchpad.cmd`. |
| macOS | `Launchpad-mac.zip` | Move `Launchpad.app` to Applications. The app is unsigned. [Read the first-launch guide](START-HERE.md). |
| Linux | `Launchpad-linux.zip` | Run `sh Launchpad.sh` in the extracted folder. |

Install [Node.js LTS](https://nodejs.org/en/download) (22.12 or later). Install [FFmpeg and ffprobe](https://ffmpeg.org/download.html) for media processing. On Windows and Linux, MP4 export uses Chrome or Edge with hardware H.264 encoding. The Mac app needs no browser. [Check a download](RELEASE.md#install-an-update).

1. Choose **File → New Project**, select a format and create an empty timeline.
2. Import video and switch to **Edit**. Trim a clip, move it, or right-click to add a note.
3. Save the project. Use **Export** to render an MP4 or **File → Export Project with Media…** to continue editing on another computer.

## Your files

The library lives in your OS user profile. Open **View → All Projects** to find your work. Standalone projects need no external workspace. A transferred project can include full recordings and unused footage. Check the contents before sharing. AI providers may receive project information when enabled. Read [Security and privacy](SECURITY.md) before connecting clients or opening projects from others.

## Run from source

With Node.js 24 and npm installed, open a terminal in a clean checkout and run

```sh
npm ci
npm run build:live
node app.mjs
```

See the [development guide](CONTRIBUTING.md) for testing, the [changelog](CHANGELOG.md) for version notes and the [release guide](RELEASE.md) for packaging and updates.

## Maintainers and license

Launchpad is maintained by **Absoriz**. Development is **AI-assisted**, including implementation, testing and documentation. Maintainers are responsible for reviewing changes and deciding what ships. Bug reports, documentation improvements and focused pull requests are welcome.

Launchpad is available under the [MIT License](LICENSE). Third-party components retain their own licenses. See [dependency notices](THIRD_PARTY.md).
