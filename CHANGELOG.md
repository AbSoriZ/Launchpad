# Changelog

## Unreleased

- The Mac app opens in its own window and exports MP4 with WebKit, which is part of macOS. It no longer needs Chrome, and Macs with Apple chips no longer ask for Rosetta. An installed Chrome, Edge, Brave or Chromium is still used for exports.
- Settings → Workspace lists its folders and adds one with the system's folder window on Windows and Mac. A path can still be typed.
- Import from Folder has **Choose Folder…**: pick a video project, a profile folder or a folder that holds them, confirm trust once, and it opens. The workspace folder it needs is added for you.
- **Recently Deleted** (File menu and the Projects page) lists deleted projects with **Restore** and **Empty**. The delete prompt now says that only Launchpad's record goes and files on your drives are not touched.
- Export mixes timeline audio with FFmpeg 8 and newer.
- Exported video streams state BT.709 limited range, matching the file's tags.
- Preview can search YouTube again: your thumbnail and title sit among the real results, with their views and age, and any video can be dragged to another place. Type in the YouTube search bar inside the preview. It needs no account, runs only when you press Enter, and agents cannot start it.
- Preview looks like YouTube again: Home, Search, Suggested and Channel pages as they are laid out on a computer, a tablet, a phone and a TV. Desktop shows up to four videos per row and rearranges with the window, like youtube.com. They are drawn by Launchpad, not captured.
- Covers show in Preview for projects on an exFAT or network drive used with a Mac. The hidden `._` files macOS leaves there were taken for the newest cover, and could also stand in for videos and sounds.

## 0.1.0 — release candidate

- Start with an empty timeline or develop an idea, script, title and thumbnail in the same project.
- Import video and edit clips with linked sound. Use contextual menus, frame-accurate paste, review notes and undo.
- Connect an optional local agent over stdio, use a built-in provider or copy a prompt into a separate chat.
- Export MP4 video or move a project and its media in a ZIP. Locate missing files when reopening.
- Prepare desktop packages for Windows, macOS and Linux.

### Known limitations

Node.js and media tools are installed separately. Standalone MP4 export needs hardware H.264 support. The macOS app is unsigned. Custom workspace renderers may need their original tools. See the [manual](MANUAL.md) for setup and troubleshooting.
