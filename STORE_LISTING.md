# Chrome Web Store submission: Sayfile

Everything to paste into the Chrome Web Store developer dashboard
(https://chrome.google.com/webstore/devconsole). The same zip and texts work for Microsoft Edge
Add-ons. Brave users install from the Chrome Web Store. Brand rules: [brand/BRAND.md](brand/BRAND.md).

## 1. Build the package

```bash
./scripts/package.sh
```

Upload `dist/sayfile-<version>.zip`. Bump `"version"` in `manifest.json` for every new upload.

## 2. Store listing

**Name:** Sayfile – Meeting transcripts for Teams & Google Meet

**Summary (132 characters max):**
What was said, kept as plain text. Saves Teams and Google Meet live captions, with speaker names, as .txt files on your PC.

**Category:** Productivity → Workflow & planning (or "Tools")

**Description:**

```
Sayfile keeps what was said in your meetings as a plain text file, with each speaker's name and the time.

It works with Microsoft Teams and Google Meet in your browser. Join a meeting as usual and Sayfile does the rest:

• Turns on the meeting's live captions for you
• Writes down every line with the speaker's name and the time
• Saves a .txt file when you leave the meeting or close the tab

Where are the files saved?
When you install Sayfile, you choose:
• A folder in Downloads (for example Downloads/Meeting Transcripts), saved automatically, or
• Any folder you pick, for example "Meeting Transcripts" in your home folder (Chrome and Edge)

Every transcript also stays in Sayfile for 60 days. Open it from the toolbar to download, copy or delete a transcript.

A transcript looks like this (2026-12-05_design-review_10-30.txt):

  Design review
  Platform: Google Meet
  Date: 2026-12-05 (Saturday)
  Time: 10:30–11:15 (45 min)
  Speakers: Maya, Daniel, Tom

  [10:31:05] Maya: Good morning everyone. Let's start with the release plan.

  [10:31:22] Daniel: The API draft is done. I'll send it today.

Clean, readable files
• One paragraph per speaker turn, with the time it started
• Caption corrections are kept; repeated phrases are written once
• Google Meet's "You" is replaced with your name
• Long silences are marked, so you know nothing was missed

Private by design
• No audio or video is recorded: only the caption text the meeting already shows you
• No account, no server, no analytics: nothing leaves your computer
• Runs only on teams.microsoft.com, teams.live.com, teams.cloud.microsoft and meet.google.com

Good to know
• The transcript is as accurate as the meeting's own live captions
• Words spoken before captions come on (about 2 seconds after joining) are not included
• Tell the other participants you are keeping a transcript, and follow your organization's policy

Sayfile is not affiliated with Microsoft or Google. Microsoft Teams is a trademark of Microsoft Corporation; Google Meet is a trademark of Google LLC.
```

**Store icon:** `icons/icon128.png`

**Screenshots (1280×800):** upload `store/screenshot-1.png` to `store/screenshot-5.png`, in that order.

**Small promo tile (440×280):** `store/promo-440x280.png`

**Marquee promo tile (1400×560):** `store/marquee-1400x560.png` (optional; needed to be featured)

**Homepage URL / Support URL:** https://vignesh-prabhu.vercel.app/

Rebuild all images after changing the interface: `node store/render.mjs` (needs `dev/node_modules`,
see README).

## 3. Privacy tab

**Single purpose:**
Save the live captions of Microsoft Teams and Google Meet meetings as text files on the user's computer.

**Permission justifications:**

| Permission | Why it is needed |
|---|---|
| Host access: teams.microsoft.com, teams.live.com, teams.cloud.microsoft, meet.google.com | Read the caption text and speaker names shown in the meeting, and turn captions on. No other sites. |
| `storage`, `unlimitedStorage` | Keep each caption as it arrives, so a browser crash loses nothing, and keep transcripts for 60 days for re-download. Long meetings can exceed the default 10 MB. |
| `downloads` | Write the .txt transcript into the user's Downloads folder, and let the user download a copy from the popup. |
| `scripting` | Start capturing in meeting tabs that were already open when the extension was installed or updated, without reloading the meeting. |
| `alarms` | Every 5 minutes, save meetings that stopped getting captions (crash, forgotten tab) and remove transcripts older than 60 days. |
| `notifications` | Tell the user where the transcript file was saved (can be turned off). |
| `offscreen` | Write the file into a folder the user picked with the folder picker. Folder handles only work in a page context, not in the service worker. |

**Remote code:** No, I am not using remote code.

**Data usage:** tick **"Website content"** (the caption text on the meeting page). Then tick all three
certifications: not sold to third parties, not used for unrelated purposes, not used for
creditworthiness/lending.

**Privacy policy URL:** the published copy of `PRIVACY.md`. For example, push this repository to
GitHub and use the file's URL, or paste the text into a GitHub Gist or a Google Sites page.

## 4. Before submitting: check in real meetings

The automatic tests use mock pages. Before publishing, join one real meeting on each platform:

- [ ] Google Meet: captions turn on by themselves, popup shows lines, Leave saves the file
- [ ] Teams (work or personal account): same three checks
- [ ] Popup: Download, Copy and Delete work on a saved transcript
- [ ] Settings: change the Downloads folder name; the next meeting is saved there
