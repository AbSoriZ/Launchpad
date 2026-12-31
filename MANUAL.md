# Launchpad user manual

Launchpad edits video on your computer. You can start with an empty timeline, work without an account and export an MP4. Planning tools and AI assistants are optional.

[Installation and first launch](START-HERE.md) · [First video](#make-your-first-video) · [Projects](#find-and-organize-projects) · [Timeline](#edit-the-timeline) · [Notes](#review-with-notes) · [Agents](#invite-an-assistant) · [Export](#export-a-video) · [Backups](#back-up-or-move-a-project) · [Troubleshooting](#troubleshooting)

## Make your first video

Try a short sequence with two recordings, a wide shot followed by a close-up.

1. Choose **File → New Project…**. Enter a name, choose **Landscape** for a widescreen video or **Vertical** for a tall one, then click **Create empty timeline**. The **Video** view opens with the tracks visible.
2. Click **Import video** in the preview. Select the wide shot first. Use **File → Import Video…** to add the close-up after it. Launchpad copies the files and extracts audio when available. Keep your originals.
3. Press **Space** to play and again to pause. Click the ruler above the tracks to move the playhead, the vertical line that marks the current frame. Use **←** or **→** to move one frame at a time.
4. Press **V** for the selection tool. Drag the right edge of the wide shot left to shorten it. Drag the middle of the close-up left until it meets the new edge. Press **S** to toggle snapping if the clips are hard to line up.
5. Play across the join. Listen for a missing word or sudden change in volume. Use **Edit → Undo** to try the cut again.
6. Choose **File → Save**. For a finished movie, [export an MP4](#export-a-video). To keep editing elsewhere, [make a project ZIP](#back-up-or-move-a-project).

## Find and organize projects

Click the **Home** button (the house in the top bar) or use **View → All Projects** to see your library. Click a project card to open its video, or use **File → Open Project…** to switch projects. **View → All Timelines** also lists timelines outside the project grid.

Use the tabs across the top in any order. In a narrow window, click the current step to see the list. In the Mac app, the menus are in the menu bar at the top of the screen.

| View | What you can do |
| --- | --- |
| Idea | Record the concept and planning notes. |
| Script | Write or revise text. Changes save automatically. Use **Versions** to compare and restore earlier drafts. Restoring changes the shared script for everyone editing it. When another program saves a newer version, the page switches to it by itself, or shows a notice if you are typing. |
| Video | Import clips, edit the timeline, review notes and export. |
| Title & thumbnail | Collect alternative titles and images. |
| Preview | See your video on simulated YouTube pages for a computer, tablet, phone and TV. Type in the YouTube search bar and press Enter to see your thumbnail among the real results. Drag any video to move it. Right-click a real one to open it on YouTube or copy its link. **Remove results** goes back to your local projects. Compare how options look. Choose **Use this title** or **Use** beside an image to adopt an alternative. |
| Details | Prepare the description and tags. |
| Publish | Export the video and copy the details for your destination. Uploading is a separate step. |

**To open an existing project folder**, choose **Import from Folder…**, then **Choose Folder…**, and select the video's folder, its profile folder or a folder that holds them (a drive, say). Review the path and select **Trust and open**. Projects and nearby tools can run code on your computer, so choose only folders you control. One video opens at once; otherwise select it in the list. Keep its original folder accessible. The trusted folders are listed in **Launchpad → Settings… → Workspace**, where **Add Folder…** adds one and **Remove** drops it. On Linux, type the full path there and choose **Add**.

**Deleting a project** only removes it from Launchpad's records. Video files and folders on your drives are not touched. Deleted projects wait in **Recently Deleted** (File menu, or the link on the Projects page): **Restore** puts one back as it was, and **Empty…** erases Launchpad's records of them for good.

## Edit the timeline

Choose **Edit** above the player for tracks and tools. **Simple** gives the player more room. Use **View → Fit Timeline** to see the whole edit. Drag panel dividers to resize them or double-click a divider to reset it.

### Choose what to change

- **One clip** — Click its body. Drag to move it or drag either edge to trim it. Right-click for actions available at that position, such as **Split here** or **Add note over clip**.
- **Several clips** — Shift-click to add or remove clips, or drag a selection box from empty space. Move the group together to keep its timing.
- **Picture and sound** — Linked audio follows the picture. Use **Ctrl+L** or **⌘L** to change the link where available. Select a sound clip to adjust gain and fades.
- **A track** — Right-click the track name to add or collapse tracks and see controls for that track type. **Solo in preview** is useful for checking one sound. **Mute track** also affects the exported mix.
- **A time range** — Press **I** at the start and **O** at the end. Clear both marks with **Ctrl+Shift+X** or **⇧⌘X** before applying a ripple edit elsewhere.

On Mac, Control-click also opens a context menu. **Escape** closes it. Use **Help → Keyboard Shortcuts** for the full list.

### Split, remove or move material

| Action | Windows and Linux | Mac |
| --- | --- | --- |
| Slip footage inside the existing clip boundaries | Alt-drag | Option-drag |
| Split at playhead | Ctrl+K | ⌘K |
| Split across unlocked tracks | Ctrl+Shift+K | ⇧⌘K |
| Cut / Copy / Paste at playhead | Ctrl+X / Ctrl+C / Ctrl+V | ⌘X / ⌘C / ⌘V |
| Undo / Redo | Ctrl+Z / Ctrl+Y | ⌘Z / ⇧⌘Z |
| Save / Save As | Ctrl+S / Ctrl+Shift+S | ⌘S / ⇧⌘S |

**Split** divides the clip at a frame. **Cut** removes the selection and holds it for pasting within the same timeline. Cut and ordinary Delete leave a gap. **Shift+Delete** closes a selected gap or ripple-deletes a marked range or selected clip. Check the other tracks afterward, especially if you changed sync lock.

To paste at a specific frame, right-click the destination and choose **Paste clip here** or **Paste note here**. Keyboard paste uses the playhead. A compatible destination row changes the target track. Other row types keep the original tracks. If clips would overlap, choose a free stretch. After a cut and paste, undo once to remove the paste and again to restore the cut.

## Review with notes

**A note with text can queue a request for an assistant.** Check [connection permissions](#invite-an-assistant) before writing private comments. If nobody is available, requests can wait. **Cancel** withdraws a pending request and leaves the note on the timeline.

1. Press **M** to add a note at the playhead. To cover a stretch, drag in the **Notes** lane or mark In and Out before pressing **M**.
2. Type the comment and click outside the text box. Choose **Here** to see notes at the playhead or **All** to review the timeline. **Shift+M** jumps to the next note.
3. Right-click a note to **Edit note**, **Move note to playhead** or **Mark done**. A range note can set the In and Out marks. Use **Reopen note** to revise a completed note.
4. Cut and paste a note to move its conversation and status. Copy and paste to start a new open note with the same text and duration.

## Invite an assistant

Open **Launchpad → Settings… → AI**. You can choose a built-in provider or connect a local app through MCP, a way for an assistant to use Launchpad tools. A provider may receive project content. Review what you share.

**Manage connections → Connection permissions** controls external MCP clients. They share a setting and start with **Full access** to all projects, including exports and app restarts. Before connecting a client, choose **Read only** for a review or **Editor** for edits. Limit **Project access** to one project when possible. Click **Apply** and reconnect clients. Choose **Disabled** to turn off external MCP access.

For a first review, select **Read only** and one project. Try this prompt in the connected app.

> Review the first 30 seconds. List any empty gaps and the start and end times of the clips around each gap. Leave the timeline unchanged.

Compare the answer with playback. To request edits through the **Ask AI** queue, an external client needs **Editor** with **All projects** or **Full access**. Built-in jobs have separate access to their assigned timeline. See [Working with agents](docs/agents.md) for setup and examples.

## Export a video

1. In **Video**, save your timeline and choose **File → Export Video…**.
2. Set **File name** and **Save in**. **Browse…** opens a file picker on Windows and Mac. Check the full path, frame size and frame rate.
3. Choose **Export**. A project with its own scripts for titles, subtitles or graphics asks once whether you trust it, here or when it opens; until then those graphics stay hidden. If prompted, check the path before choosing **Confirm destination**. For an existing file, **Archive and export** keeps the previous file alongside the new one. You can also choose a different name.
4. Keep Launchpad running until export finishes. Play the MP4 in another player to check the picture, sound and ending.

After a small change, **Export mode → Smart Re-Export** copies the frames that stayed the same from the previous MP4 and draws the others. It appears when the previous MP4 is still in its folder or in `_archive`, and the bitrate is the same. When it cannot be used, every frame is drawn.

## Back up or move a project

**Save** writes the current timeline. **Save As…** creates a separate version and lets you change the frame size. Check framing and graphics after changing shape. **Settings → Recovery** controls snapshots of changed drafts. Save important versions separately.

1. Save, then choose **File → Export Project with Media…**. Review the estimated size and warnings. The archive can include full recordings, unused imports and notes. Check the contents before sharing.
2. Choose **Download ZIP** and wait for the download to finish. Keep the `.launchpad.zip` intact. Copy it to the other computer and allow room for both the ZIP and extracted files.
3. Choose **File → Open Project ZIP…** there. Launchpad opens an independent copy. Play it through and check the media before removing any originals.

The ZIP carries the current script, project details, thumbnails, saved timeline, notes and supported media. Keep separate backups of linked folders, custom tools and original files. The ZIP omits undo history, recovery snapshots, earlier script versions, app settings and executable workspace tools.

## Troubleshooting

- **Missing clips** — Choose **File → Link Media…**. Use **Locate Folder…** where available to match original filenames or **Locate…** beside one item for a renamed file. Launchpad copies matches into the transferred project. **Leave Offline** lets you continue and relink later. **Export with Offline Media** keeps references to missing files. You still need the originals.
- **Projects missing after an update** — Choose **View → All Projects → Library location**. Check the active folder and your operating system account. Windows normally uses `%LOCALAPPDATA%\Launchpad`, Mac uses `~/Library/Application Support/Launchpad` and Linux uses `$XDG_DATA_HOME/launchpad` or `~/.local/share/launchpad`. A custom `LAUNCHPAD_DATA` setting selects a different library.
- **Project from another computer** — Add the folder or drive that holds the project and its media in **Settings → Workspace**. Launchpad finds paths such as `D:/Media/clip.mp4` inside it, and media the project keeps under the same path in a sibling folder. Clips outside the workspace folders stay offline.
- **Linked project will not open** — Reconnect its drive and check the original folder in **Settings → Workspace**. Reapprove it only if you trust it.
- **Import or export fails** — Check free space, then verify Node.js 22.12 or newer, FFmpeg and ffprobe. Standalone MP4 export also needs Chrome or Edge with hardware acceleration and H.264 encoding, except in the Mac app, which exports with the system's own engine. Restart Launchpad after installing tools. See [Installation and first launch](START-HERE.md).
