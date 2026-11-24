# Meeting Transcriber for Teams (Brave / Chrome extension)

Saves the **live captions** of a Microsoft Teams web meeting, with each speaker's real name, to a
text file named with the date:

```
~/Documents/transcripts/2026-11-24_weekly-sync_10-30.txt
```

(`~/Documents/transcripts` is a shortcut to `~/Downloads/transcripts`, the real folder. Browser
extensions can only write inside Downloads, and Brave refuses to save through a shortcut there, so
the real folder must stay in Downloads. See "Install" step 1.)

```
Weekly Sync
Date: 2026-11-24   Time: 10:30–11:15
Speakers: Suma, Vignesh, Ranjan, Arun, Priya
Lines: 214

------------------------------------------------------------

[10:31:05] Suma: Good morning everyone, let's start with the KB Port update.
[10:31:22] Vignesh: We finished the OpenAPI draft and I will send it today.
...
```

No audio is recorded and nothing leaves your computer. The extension reads the caption text that
Teams already shows on your screen.

## Install (one time)

1. Create the folder and the Documents shortcut (already done on this laptop):
   ```bash
   mkdir -p ~/Downloads/transcripts && ln -sn ~/Downloads/transcripts ~/Documents/transcripts
   ```
   Do **not** do it the other way round (real folder in Documents, link in Downloads). Brave
   cancels downloads that go through a link, and the transcript would not be written.
2. Open `brave://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick this folder: `/home/vignesh/meeting-transcriber`.
5. Pin the extension (puzzle icon → pin) so you can see its badge.
6. Make sure Brave saves downloads without asking. In `brave://settings/downloads`, turn **off**
   "Ask where to save each file before downloading", and keep the download location as
   `~/Downloads`. Otherwise you get a Save dialog for every transcript.

After you change any file here, click the **reload** arrow on the extension's card in
`brave://extensions`, then reload the Teams tab.

## Each meeting

Nothing to do. Join any meeting in Brave (teams.live.com, teams.microsoft.com or
teams.cloud.microsoft), with anyone:

1. The extension sees the meeting and **turns Teams' live captions on by itself** (works with the
   2026 "Captions" toggle and the older More → Language and speech menu). Captions are what it
   records, so anything said in the ~2 seconds before they come on is not in the file.
2. The icon badge shows the line count while it records.
3. When you click **Leave** (or close the tab), the file is saved and a notification shows where.

If the popup says **"Not connected to this tab"**, reload the Teams tab once (F5).
If it says **"Could not turn captions on"**, click **Turn captions on** in the popup, or in Teams:
More (…) → Captions.

The popup (click the icon) shows the live line count, the speakers and the last lines. It also has:

- **Pause / Resume**: stop capturing for a while (e.g. a private side conversation).
- **Save now**: write the file mid-meeting. The final save later overwrites the same file.
- **End & save**: finish this transcript now. If captions continue, a new file starts.
- **Recent transcripts → Save again**: rewrite any transcript from the last 14 days.
- **Settings**: turn off automatic recording or automatic captions, turn off the "saved"
  notification, or change the folder inside Downloads (default `transcripts`).
- A **Pause** only lasts for the current meeting; the next meeting records again.

## How it is saved safely

- Every caption is stored in the extension's storage as it arrives. If Brave crashes, nothing is lost.
- The file is written when you click Leave, close the tab, or navigate away from Teams.
- The extension waits until the file is really on disk. If Brave blocks or cancels the save, the
  popup shows "Last save failed" and the transcript stays in storage, so you can retry with
  **Save now** or **Recent transcripts → Save again**.
- Two meetings that start in the same minute get `_2`, `_3` … instead of overwriting each other.
- Any meeting that gets no new captions for 20 minutes is saved automatically, which covers crashes
  and forgotten tabs.
- Teams keeps rewriting a caption while someone is still talking. The extension updates that same
  line instead of adding near-duplicates. When Teams reuses a caption box for the next speaker,
  the previous line is kept in full and a new line starts.

## Files

| File | What it does |
|---|---|
| `manifest.json` | Extension setup: permissions, and which Teams sites it runs on |
| `content.js` | Runs in the Teams page; reads speaker + caption text |
| `background.js` | Stores the transcript; writes the `.txt` into Downloads |
| `lib/transcript.js` | Shared logic: de-duplication, file name, text format |
| `popup/` | The small window you see when clicking the icon |
| `tests/` | Logic tests: `node --test tests/` |
| `dev/mock-teams.html` | A fake Teams meeting for testing without a real call (see below) |

## If it stops working after a Teams update

Microsoft sometimes changes the Teams page. If the popup keeps saying **"Waiting for captions…"**
while captions are clearly visible:

1. In Teams, right-click a caption → **Inspect**.
2. Find the `data-tid` names on the speaker name and the caption text.
3. Update the `SELECTORS` list at the top of `content.js`.
4. Reload the extension in `brave://extensions`.

The current selectors are `closed-caption-renderer-wrapper` (container), `author` (speaker) and
`closed-caption-text` (text).

## Testing without a meeting

```bash
cd /home/vignesh/meeting-transcriber
node --test tests/
python3 -m http.server 8411 --bind 127.0.0.1
```

Then open `http://localhost:8411/dev/mock-teams.html` and click **Run simulated meeting**. It runs
the real `content.js` and `background.js` against a fake Teams caption box and shows the saved file.

## Etiquette

Let the group know you're keeping a caption transcript, and follow your company's policy. Unlike
Teams' own recording, this does not show a notice to the other participants.
