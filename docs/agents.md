# Working with agents

[Manual](../MANUAL.md) · [Security and privacy](../SECURITY.md)

An agent can read a script and a timeline, propose cuts and make changes within its permissions. Ask it to wait for approval before editing. For an enforced review-only session, choose **Read only**. Try a short copy of a project first. Use **Save As** to keep the original intact.

## Choose a way to work

| Method | Good for | Setup |
| --- | --- | --- |
| Copy and paste | One-off suggestions without giving a client control | Open **Ask AI** and choose **Use any chat AI (copy and paste)**. Review the prompt before sharing it. |
| Built-in assistant | Answering requests from inside the editor | Open **Settings → AI**, choose an available provider and check its sign-in status. The provider may require separate software or a plan. |
| Local MCP client | Working directly with an agent in a client such as Codex or Claude Code | Use the steps below. The client starts a local Node process. |

The editor works without AI. A provider may receive prompts, script text, media details and notes. With an active responder, saving a timeline note can queue a request automatically. Keep personal information out of notes. For a private review, turn off built-in AI and disable local MCP access before writing notes.

## Connect a client

1. Open **Settings → AI → Manage connections**. Local clients share one permission setting. By default **Full access** covers **all projects**, exports and application restarts. For a first review, select **Read only**, pick a single test project and choose **Apply**.
2. Under **Connect it once**, copy the entry that Launchpad generates for the installed location. Use the terminal command for Claude Code, the TOML entry for Codex or the JSON example for other compatible clients. Merge the entry into your existing configuration. Keep the other servers you already have.
3. For manual setup, select local **stdio**, set the command to `node` and pass the absolute path of `mcp-stdio.mjs` as one argument. Use the generated path even if the folder name contains spaces. There is no server URL to enter.
4. Start a new client session. Ask it to read the test project. Check **Manage connections** for the client and recent activity. If you change permissions, reconnect so the client refreshes its tools.

## Try a review before an edit

In the client, start with a precise question about the project you granted access to.

> Read the script and the first 30 seconds of the timeline. List the clip boundaries and any open notes. Suggest one place to shorten the introduction. Explain which information would be lost. Make no changes.

Check the timecodes against playback. If the agent only has access to metadata, ask it to distinguish that from observations about the video or sound.

To try a direct edit, switch to **Editor** for the test project, apply the change and reconnect. Replace the example timecodes with ones from your timeline.

> Add one review note from 00:04 to 00:07 saying “Check whether the title stays readable.” Keep the clips and script unchanged. Report the note and its start and end times.

Select the note to verify the result. Try Undo and Redo. For a larger edit, request a plan, approve one change at a time and play through the cut with sound before moving on.

## Edits, never rebuilds

An agent changes the timeline you have. It may not delete the clips and put its own list in their place: Launchpad refuses a step, or an hour of steps, that throws away a large part of a finished timeline, and nothing changes. Your own edits are not limited. A new cut of the whole video belongs on a new timeline.

Only what is lost counts. Moving a segment (`cut`, then `paste`) or closing an empty stretch is not limited. When you ask for a change larger than the limit yourself, the agent sends your request in `creator_asked`; it appears in the undo history. The limit of a single step stays.

| To | Command |
| --- | --- |
| Take a segment out and close the gap | `remove {from_s, to_s}` |
| Move a segment | `ripple` to make room, `cut`, `paste`, then `ripple` to close the empty stretch |
| Insert or remove time | `ripple` |
| Swap the footage of one shot | `replace` |
| Change a whole track's volume | `audio_track` |
| Add, rename, move or delete a chapter | `chapter_add`, `chapter_set`, `chapter_delete` |

## Use the request queue

For an external agent to answer **Ask AI** requests, it needs **Editor** with **All projects** or **Full access**. Only grant that scope to a trusted client. Copy the responder prompt from Launchpad, paste it into the connected agent and leave that session running. Built-in jobs receive temporary tools for the assigned timeline. Your provider software has its own OS permissions.

If a request stays pending, check that the agent is connected, the responder is active and the permission scope covers the queue. If you moved the application during an update, copy its new script path. To stop using an external agent, choose **Disabled**, apply the setting, and close the client session. Review pending jobs separately.

## Smart Re-Export and a project's own graphics code

`export_video` uses Smart Re-Export by default. On the Mac and other WebCodecs platforms it reuses a frame when the clips on screen, their files, the settings and the project's own code are the same as in the previous MP4. `export_status` shows `copiedFrames`, or `smartFallback` with the reason when every frame had to be drawn.

Code named in `player.config.js` → `project` receives the time of the whole video, so Launchpad cannot tell by itself whether a graphic would look the same after its clip moved. When every frame depends only on the clips, graphics-plan entries and chapter cards on screen and the time since they started, say so in a comment in each file. Launchpad compares those three itself, so a file that loads the graphics plan may say so too. A graphic may draw up to 2 seconds before and after its own time:

```js
/* launchpad:clip-time */
```

Do not add it to code that reads the video's own time or frame number, other clips, a clock or random numbers. Without it, simple code keeps its frames only where they were, and code that reads the plan reuses nothing.

A new or changed file in the `project` folder draws every frame again, because any graphic could use it. Pictures that belong to one graphic each, such as a map per location label, can be tied to it. Keep them in a folder of their own with a JSON file that has one item per graphics-plan entry, chapter card or clip, by its `id`, and name that file and its key beside the first comment:

```js
/* launchpad:clip-time
   launchpad:entry-files project/maps/maps.json items */
```

```json
{ "items": { "W01": { "img": "W01.png" }, "W02": { "img": "W02.png" } } }
```

A changed item, or a picture it names, is then drawn again only around the graphic with that `id`. Declare it only when the item and its pictures are drawn by that graphic and nothing else. Every file of that folder has to be named by an item or not used at all. Files the code names itself, other keys in the JSON and changes to the code still draw every frame.

Before an export, `export_video` with `mode: "check"` answers `total`, `draw`, `copy`, `stretches` and `why` without exporting anything. Tell the user when it would draw every frame.
