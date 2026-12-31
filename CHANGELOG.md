# Changelog

## 0.2.0

- Preview: right-click any real YouTube video to open it in your browser or copy its link.
- Any sound file can go on a sound track: MP3, M4A, Opus, AIFF, a video's sound, any sample rate. Launchpad makes a WAV of it by itself and leaves the original alone. A file the preview cannot decode is played from a WAV copy. Before, some FLAC files were silent on Mac with no message.
- A sound that cannot be played shows a message with its name.
- Graphics that copy the video under them, such as a card with a live photo, show it in the preview. Before, the photo and tinted background could be empty (or black after a jump in the Mac app) while the exported video was right.
- The open preview reloads when a video's own graphics code or pictures (its `project` folder) change. Before, a new graphic stayed invisible until the project was opened again.
- Mac: brightness, contrast and the other color settings of a clip now show in exported videos. WebKit has no canvas filters, so exports left them out while the preview showed them. Blurred areas in the preview now keep the clip's color settings too. Export affected videos again.
- Mac: opening Launchpad while an export runs outside the app shows its window. Before, it could bring up a hidden export helper with no window, and quitting that stopped the export. The helpers no longer show in the Dock.
- Agents can no longer rebuild a finished timeline. A step, or an hour of steps, that deletes, replaces or moves a large part of the clips one by one, or removes over a third of the video, is refused and changes nothing. Your own edits and new timelines are not limited.
- That limit counts only what is lost. Moving a segment with `cut` and `paste`, or closing an empty stretch, no longer counts as removing it, and a cut that is never pasted still does. For a larger change you asked for, the agent sends your request (`creator_asked`): it is kept in the undo history and raises the hourly limit. One step still cannot throw away a large part of the video, and a rebuild is still refused.
- Agents can remove a thumbnail they or you no longer need with `remove_thumbnail`. The chosen one is refused, and the picture goes to Launchpad's trash folder.
- New timeline commands for agents: `remove` takes a segment out and closes the gap in one step; `chapter_add`, `chapter_set` and `chapter_delete` manage chapters without moving a clip.
- An open Script page follows the newest version: when another program saves a newer `_vNNN` file, the page switches to it by itself, or shows a notice while a text box is open. An older version you picked no longer stays pinned after a newer one arrives.
- A **Home** button in the top bar, to the left of File, returns to all your projects from any project or timeline, on Windows, Mac and Linux.
- The Mac app shows Launchpad's menus once, in the menu bar at the top of the screen. The window no longer repeats File, Edit and View.
- The Mac app opens in its own window and exports MP4 with WebKit, which is part of macOS. It no longer needs Chrome, and Macs with Apple chips no longer ask for Rosetta. An installed Chrome, Edge, Brave or Chromium is still used for exports.
- Settings → Workspace lists its folders and adds one with the system's folder window on Windows and Mac. A path can still be typed.
- Import from Folder has **Choose Folder…**: pick a video project, a profile folder or a folder that holds them, confirm trust once, and it opens. The workspace folder it needs is added for you.
- **Recently Deleted** (File menu and the Projects page) lists deleted projects with **Restore** and **Empty**. The delete prompt now says that only Launchpad's record goes and files on your drives are not touched.
- A project made on another computer opens with its media: paths with another drive letter or mount point are found again inside the folders in Settings → Workspace. Heavy media kept in a sibling folder with the same layout is found too. A clip outside those folders shows as offline and no longer stops the project from opening.
- A workspace project exports on another computer than the one it was made on: its clips and sounds are found in the workspace folders, its sound is mixed from the timeline at the project's loudness, and no footage is copied.
- A project with its own scripts for titles, subtitles or graphics asks once, when it opens or is exported, whether you trust it. Before, its graphics stayed hidden unless an environment variable was set.
- Playback in the Mac app no longer stutters: clips keep a steady speed instead of being re-aimed at the sound on every frame, and in Low Power Mode the clips after the first one start as they should.
- Export is faster in the Mac app: it draws several stretches of the video at the same time and copies finished frames from the graphics chip without unpacking them on the processor. The picture is unchanged.
- **Smart Re-Export** works in the Mac app and wherever WebCodecs draws the export. After a small change it copies the frames that stayed the same out of the previous MP4, also when they moved to another time, and draws only the rest. The first export after this update still draws everything.
- Smart Re-Export picks the newest finished video again. After its last update it could take an older one and draw the whole video.
- Smart Re-Export draws a changed picture only where its graphic shows it, when a project's graphics code ties its pictures to graphics (`launchpad:entry-files`, see docs/agents.md). Before, one new map drew the whole video again.
- When every frame has to be drawn, Launchpad names the graphics files that changed. Agents can ask first with `export_video` and `mode: "check"`, which exports nothing.
- Cancelling an export on a Mac or Linux also ends its helper programs, so no unfinished MP4 stays behind.
- Export mixes timeline audio with FFmpeg 8 and newer.
- Exported video streams state BT.709 limited range, matching the file's tags.
- Preview can search YouTube again: your thumbnail and title sit among the real results, with their views and age, and any video can be dragged to another place. Type in the YouTube search bar inside the preview. It needs no account, runs only when you press Enter, and agents cannot start it.
- Preview looks like YouTube again: Home, Search, Suggested and Channel pages as they are laid out on a computer, a tablet, a phone and a TV. Desktop shows up to four videos per row and rearranges with the window, like youtube.com. They are drawn by Launchpad, not captured.
- Covers show in Preview for projects on an exFAT or network drive used with a Mac. The hidden `._` files macOS leaves there were taken for the newest cover, and could also stand in for videos and sounds.

### Known limitations

Node.js and FFmpeg are installed separately. On Windows and Linux, MP4 export needs Chrome or Edge with hardware H.264 encoding. The macOS app is unsigned.

## 0.1.0 — release candidate

- Start with an empty timeline or develop an idea, script, title and thumbnail in the same project.
- Import video and edit clips with linked sound. Use contextual menus, frame-accurate paste, review notes and undo.
- Connect an optional local agent over stdio, use a built-in provider or copy a prompt into a separate chat.
- Export MP4 video or move a project and its media in a ZIP. Locate missing files when reopening.
- Prepare desktop packages for Windows, macOS and Linux.

### Known limitations

Node.js and media tools are installed separately. Standalone MP4 export needs hardware H.264 support. The macOS app is unsigned. Custom workspace renderers may need their original tools. See the [manual](MANUAL.md) for setup and troubleshooting.
