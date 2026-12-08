# Sayfile

![Sayfile popup recording a Google Meet meeting, with the latest captions and recent transcripts](store/screenshot-1.png)

**What was said, kept as plain text.** A Chrome / Brave / Edge extension that saves the **live
captions** of a **Microsoft Teams** or **Google Meet** meeting, with each speaker's name and the
time, as a plain text file:

```
Meeting Transcripts/2026-12-05_design-review_10-30.txt
```

```
Design review
Platform: Google Meet
Date: 2026-12-05 (Saturday)
Time: 10:30–11:15 (45 min)
Speakers: Maya, Aisha, Daniel, Tom
Source: the meeting's live captions, saved by Sayfile. Captions can mishear words.

------------------------------------------------------------

[10:31:05] Maya: Good morning everyone. Let's start with the release plan.

[10:31:22] Aisha: We finished the API draft and I will send it today.

[10:40:12] (no captions for 6 min)

[10:46:30] Daniel: Can we also cover the scoring package?
...
```

Each paragraph is one speaker turn. Captions from the same person that follow within 20 seconds
are joined (a new timestamped paragraph starts every 2 minutes), phrases repeated across two
captions are written once, Google Meet's "You" becomes the name set on the settings page, and gaps of
5 minutes or more are marked.

Brand: name, logo, colors and type are in [brand/BRAND.md](brand/BRAND.md).

No audio is recorded and nothing leaves your computer. The extension reads the caption text that
the meeting already shows on your screen. See [PRIVACY.md](PRIVACY.md).

## Screenshots

| Read a transcript back | The saved .txt file |
|---|---|
| ![Transcript reader: one paragraph per speaker with the time](store/screenshot-2.png) | ![The saved plain text transcript file](store/screenshot-3.png) |
| **Settings and all transcripts** | **Private by design** |
| ![Settings page with save folder, recording options and the transcript list](store/screenshot-4.png) | ![Privacy summary: captions only, nothing leaves your computer](store/screenshot-5.png) |

## Where the files go

On first install a welcome page asks you to choose (change it any time from the ⚙ in the popup):

| Option | Where | Browsers |
|---|---|---|
| **A folder inside Downloads** (default) | `~/Downloads/Meeting Transcripts/`, name editable | all |
| **A folder I choose** | any folder, for example `~/Meeting Transcripts` (create it with *New Folder* in the picker) | Chrome, Edge. Brave only with `brave://flags/#file-system-access-api` on |

If the chosen folder can't be written (for example the browser asks for permission again after a
restart), that meeting is saved to the Downloads folder instead, and the popup shows a **Fix**
button to allow access again. Nothing is lost.

Every transcript also stays in the extension for 60 days. The popup lists the latest ones with
**Download** (pick where to save a copy), **Copy** and **Delete**; *All transcripts & settings*
shows the full list.

## Install

**From the Chrome Web Store:** once published, install from the listing (works for Chrome, Brave and Edge).

**From this folder (development):**

1. Open `brave://extensions` (or `chrome://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Pin the extension (puzzle icon → pin) to see its badge.
5. In `brave://settings/downloads`, turn **off** "Ask where to save each file before downloading",
   otherwise you get a Save dialog for every transcript.

After you change any file here, click the **reload** arrow on the extension's card, then reload the
meeting tab.

Upgrading from 1.x keeps your settings: transcripts still go to `Downloads/transcripts/` (and so to
the `~/Documents/transcripts` shortcut). Change the folder on the settings page if you like.

## Each meeting

Nothing to do. Join a meeting in the browser:

- **Teams:** teams.microsoft.com, teams.live.com or teams.cloud.microsoft
- **Google Meet:** meet.google.com

1. The extension sees the meeting and **turns the captions on by itself** (Teams: Captions toggle or
   More → Language and speech; Meet: the CC button). Anything said in the ~2 seconds before captions
   come on is not in the file.
2. The icon badge shows the line count while it records.
3. When you click **Leave**, the meeting ends, or you close the tab, the file is saved and a
   notification shows where.

The popup shows what is happening (in a meeting, captions on, recording), the speakers and the last
lines, plus:

- **Pause / Resume**: stop capturing for a while. A pause only lasts for the current meeting.
- **Save now**: write the file mid-meeting. The final save later overwrites the same file.
- **End & save**: finish this transcript now. If captions continue, a new file starts.

If the popup says **"Not connected to this tab"**, reload the meeting tab once (F5).
If it says **"Could not turn captions on"**, click **Turn captions on**, or turn them on in the
meeting (Meet: CC button or press `c`; Teams: More → Captions).

## How it is saved safely

- Every caption is stored in the extension's storage as it arrives. If the browser crashes, nothing is lost.
- The extension waits until the file is really on disk. If the save fails, the popup says so and the
  transcript stays in the extension, so you can retry (**Save again** on the settings page).
- Two meetings that start in the same minute get `_2`, `_3` … instead of overwriting each other.
- A meeting that gets no new captions for 20 minutes is saved automatically (crashes, forgotten tabs).
- Captions are rewritten while someone is still talking. Sayfile updates the same line instead
  of adding near-duplicates, keeps late corrections, and keeps the words Google Meet drops from the
  start of a long monologue.

## Files

| File | What it does |
|---|---|
| `manifest.json` | Extension setup: permissions and the meeting sites it runs on |
| `content.js` | Runs in the meeting page; reads captions through the platform adapter |
| `platforms/teams.js`, `platforms/meet.js` | Per-platform selectors: captions, CC button, Leave button, title |
| `lib/transcript.js` | Shared logic: de-duplication, file name, text format |
| `lib/dom.js`, `lib/ui.js`, `lib/folder.js` | Page helpers, popup/settings helpers, chosen-folder storage |
| `background.js` | Stores transcripts; writes the `.txt` (Downloads, or the chosen folder via `offscreen/`) |
| `popup/`, `options/`, `viewer/`, `ui/base.css` | The popup, the welcome / settings page, the transcript reader, shared design tokens |
| `brand/`, `fonts/`, `store/` | Logo sources and brand guide, the bundled Instrument Sans font (OFL), store images (`node store/render.mjs`) |
| `tests/` | Logic tests: `node --test tests/` |
| `dev/` | Mock Teams and Meet pages, popup / settings previews, the end-to-end test, `render-icons.mjs` |
| `scripts/package.sh` | Builds the store zip into `dist/` |
| `STORE_LISTING.md` | Texts and permission reasons for the Chrome Web Store |

## If it stops working after a Teams or Meet update

Microsoft and Google change their pages from time to time. If the popup keeps saying
**"Waiting for captions…"** / **"Captions on — waiting for someone to speak"** while captions are
clearly visible:

1. Right-click a caption → **Inspect**.
2. Find the attribute or class on the speaker name and the caption text.
3. Update the selectors at the top of `platforms/teams.js` (`SELECTORS`) or `platforms/meet.js` (`KNOWN`).
4. Reload the extension.

Google Meet's class names are generated, so `platforms/meet.js` also finds captions by structure
(name element followed by text element in the "Captions" region). That fallback is tested.

The extension also keeps a one-day snapshot of what it found on the page in local storage (key
`probe:…`, visible in the service worker's DevTools → Application → Storage) to help with this.

## Testing

```bash
node --test tests/                       # logic tests
cd dev && npm install puppeteer-core@24  # once
BROWSER=/usr/bin/brave-browser node e2e.mjs
```

`dev/e2e.mjs` loads the real extension into Chrome or Brave, opens mock Teams and Meet meetings at
their real addresses (answered locally, nothing is sent to Microsoft or Google), and checks the
saved files, the chosen-folder writer, the popup and the settings page.

## Publishing

See [STORE_LISTING.md](STORE_LISTING.md). In short: `./scripts/package.sh`, upload the zip from
`dist/` to the Chrome Web Store developer dashboard, paste the listing texts and permission
reasons, and link a published copy of `PRIVACY.md`.

## Etiquette

Tell the participants you're keeping a caption transcript, and follow your organization's policy.
Unlike the meeting's own recording, this does not show a notice to the other participants.
