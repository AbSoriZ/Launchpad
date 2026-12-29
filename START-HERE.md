# Launchpad quick start

[User manual](MANUAL.md) · [Working with agents](docs/agents.md) · [Security and privacy](SECURITY.md)

## First launch on Mac

Double-click **Launchpad.app** after moving it to Applications. See the approval instructions below if macOS blocks the first launch. Launchpad checks for Node.js 22.12 or newer, FFmpeg and ffprobe. It opens in its own window and needs no browser. When everything is ready, the editor opens automatically.

If anything is missing, select the suggested download or guide, finish installing that item and click **Check Again**. The setup window stays available while you install. **Open Editor** lets you postpone media or browser setup. Launchpad checks again the next time it opens. You approve and run any installers yourself.

## Install Node.js once

1. Open [the official Node.js download page](https://nodejs.org/en/download) and select **LTS** for your computer. Launchpad needs Node.js 22.12 or newer for video export. Use a currently supported LTS version.
2. On macOS choose the macOS Installer (.pkg). On Windows use the Windows Installer (.msi). Run the installer with its defaults. On Linux follow the instructions for your distribution.
3. Open a new Terminal or PowerShell window and run `node --version`. A version such as `v24.x.x` means Node is available. If you already have a compatible version, skip installation.

You do not need npm install, a developer account, or a Git checkout. The same Node installation can run future Launchpad updates. Update Node separately when security updates become available.

## Open Launchpad

Extract the ZIP before launching. Keep the application files together.

- **macOS** — Move **Launchpad.app** to Applications and double-click it. This build is unsigned. If macOS cannot verify the developer, first verify that the download came from a source you trust and matches its published checksum. Within about an hour of the first attempt, open **System Settings → Privacy & Security**, scroll to **Security**, choose **Open Anyway** for Launchpad and confirm. After approval, double-click as usual. See [Apple’s instructions](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac). Stop if macOS reports damage or malware. No compilation or Terminal command is needed to launch it.
- **Linux** — From the extracted Launchpad folder run `sh Launchpad.sh`. The launcher uses the Node installation on your PATH.
- **Windows portable** — Double-click **Launchpad.cmd**. If you already use the Windows WebView2 edition, keep using Launchpad.exe with its existing data folder.

The Mac app has its own window. On Windows and Linux, Chrome, Chromium, Edge or Brave can provide a dedicated window. Otherwise the app opens in the default browser. Keep that tab open while working. Launchpad uses local port 4477.

## Menus and shortcuts

Use the menus at the top of the window. In the Mac app they are in the menu bar at the top of the screen. Click **Idea**, **Script**, **Video**, **Title & thumbnail**, **Preview**, **Details** or **Publish** in the top row. In a smaller window, click the current step for the list. The **Home** button (the house in the top bar) or **View → All Projects** returns to your projects. Choose **Launchpad** for Settings, Restart and Quit. **File** opens and saves projects. **Edit** acts on the current project or timeline. **View** switches editor modes and themes. **Help** includes keyboard shortcuts.

Use **⌘S** to save, **⇧⌘S** to save a copy and, in Edit mode, **⌘Z** and **⇧⌘Z** to undo and redo. On Mac and Windows, **Browse** in Export lets you choose the destination MP4. You can also type the folder and filename.

## First project

Choose **New video** to select a format and plan a video. Open **Video** to edit. **Save As** can create a vertical copy from a horizontal timeline. Use Command+S on Mac or Ctrl+S elsewhere to save. Choose **Settings → Recovery** to adjust snapshots.

The player is included. For footage thumbnails, audio extraction and waveforms, install [FFmpeg and ffprobe](https://ffmpeg.org/download.html). On a Mac with Homebrew, use [brew install ffmpeg](https://formulae.brew.sh/formula/ffmpeg). Restart Launchpad after installing. Linux users can install Zenity for native file dialogs.

You can start with an empty project. To browse existing projects, add a trusted folder in **Settings → Workspace**. No project folders are selected by default.

## Move a project to another computer

1. Save your changes. Choose **File → Export Project with Media…**. Review the file count, size and any warnings, then choose **Download ZIP**. Leave Launchpad open until the browser finishes saving the file.
2. Copy the **.launchpad.zip** to the other computer. Install a compatible version of Launchpad. Keep the archive intact.
3. Choose **File → Open Project ZIP…** and select the file. Launchpad opens an independent copy. Allow space for both the ZIP and its extracted files.
4. If **Link Media** appears, choose **Locate Folder…** to match original filenames in a folder or **Locate…** beside a missing file to select it individually. Where available, Launchpad checks size and a fingerprint of the beginning of each file. Matching files are copied into this project. Choose **Leave Offline** to continue editing and return through **File → Link Media…**.

The archive includes the current script, project metadata, thumbnail variants, saved timeline, notes and supported media. Standalone projects include unused imported footage too. Full recordings may contain material outside the cut. Review what you share. For an incomplete transfer, choose **Export with Offline Media** and keep the missing originals available for later.

## Before connecting an agent

Only add folders you trust. Custom project scripts can run code on this computer. Open **Settings → AI → Manage connections** to review existing permissions. The local MCP bridge starts with Full access. Only configure trusted clients. Configure the local Node.js script using the instructions in Manage connections. Read only and Editor can be limited to one project. Full access covers every project and includes restarts.

During export, check the full destination before confirming a folder outside the project. The default import limit is 32 GiB per file. Keep at least 512 MiB free in addition to space for the video and its audio.

## Files and updates

Use the **Home** button or **View → All Projects** to return to your projects. Choose **Library location** to see where Launchpad stores projects, settings and window preferences. Linked media stays where you put it.

Mac data lives under `~/Library/Application Support/Launchpad`. Linux uses `$XDG_DATA_HOME/launchpad` or `~/.local/share/launchpad`. Windows uses `%LOCALAPPDATA%\Launchpad`. Close Launchpad before updating and keep a backup of your data and video folders.

## Export requirements

Choose **File → New Project**, select the frame size and click **Create empty timeline**. No media or workspace folder is required. When ready, choose **Import video** in the preview. Choose one or more local clips. H.264 MP4 is recommended for browser playback. Import copies the files and extracts clip audio, so allow space for the media. Choose **Edit** to trim or rearrange clips, then **Save** and **Export**. Choose the MP4 destination and start the export. **Save As** copies the imported media and gives the new project its own default output folder. Choose a portrait format for a vertical copy.

Right-click a note to edit it, move it to the playhead or mark it done. Right-click a clip to mark its range or add a note. Right-click empty space to place a note or set In and Out points at that time. Right-click a track name for track controls. On Mac you can also Control-click. Escape closes the menu.

Select clips or a note. Use **Ctrl+X** to cut or **Ctrl+C** to copy (**⌘X** or **⌘C** on Mac). Right-click the destination and choose **Paste** to place the selection at that frame. If the clips would overlap existing media, choose another spot. Cut leaves a gap. **Ctrl+V** or **⌘V** pastes at the playhead. Within the same timeline, compatible rows set the destination track. Clicking another kind of row uses the original tracks. Groups keep their spacing. Cut notes keep their conversation and status. Copied notes start open with the same text and duration. Undo once to remove the paste and again to restore the cut.

Standalone projects use the included renderer on all three systems. Install Node.js LTS (22.12 or newer), FFmpeg and ffprobe, and Chrome or Edge with GPU acceleration and hardware H.264 encoding available. The Mac app exports with the system's own engine and needs no browser; an installed Chrome or Edge in Applications is used when there is one. Older workspace projects with custom graphics, stems or native renderers still need their original tools and media.

Check the release notes for tested platforms and known issues. Before starting an important project, try a short import, save, reopen and MP4 export on your computer.
