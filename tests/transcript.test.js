// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const MT = require('../lib/transcript.js');

test('file name: transcripts/date_slug_HH-MM.txt', () => {
  const t = new Date(2026, 10, 24, 10, 30, 5).getTime();
  assert.strictEqual(MT.buildFilename('transcripts', 'Weekly Sync | Microsoft Teams', t), 'transcripts/2026-11-24_weekly-sync_10-30.txt');
  assert.strictEqual(MT.buildFilename('', '(2) Microsoft Teams', t), 'transcripts/2026-11-24_meeting_10-30.txt');
  assert.strictEqual(MT.buildFilename('../work/../notes', 'x', t), 'work/notes/2026-11-24_x_10-30.txt');
  assert.strictEqual(MT.buildFilename('transcripts', 'x', t, 2), 'transcripts/2026-11-24_x_10-30_2.txt');
});

test('same caption element is updated, not duplicated', () => {
  const tr = new MT.Transcript('p');
  const a = tr.upsert(null, 'Suma', 'Let us', 1);
  const b = tr.upsert(a.entry.id, 'Suma', 'Let us start with KB Port.', 2);
  assert.strictEqual(tr.entries.length, 1);
  assert.strictEqual(b.entry.text, 'Let us start with KB Port.');
  assert.strictEqual(tr.upsert(a.entry.id, 'Suma', 'Let us start with KB Port.', 3).changed, false);
});

test('re-rendered caption (old element gone) reuses the entry', () => {
  const tr = new MT.Transcript('p');
  const a = tr.upsert(null, 'Ranjan', 'Can we also cover', 1);
  const b = tr.upsert(null, 'Ranjan', 'Can we also cover the scoring package?', 2, () => true);
  assert.strictEqual(b.entry.id, a.entry.id);
  assert.strictEqual(tr.entries.length, 1);
});

test('repeated short reply while old element still on page is a new line', () => {
  const tr = new MT.Transcript('p');
  tr.upsert(null, 'Arun', 'Yes.', 1);
  tr.upsert(null, 'Arun', 'Yes.', 2, () => false);
  assert.strictEqual(tr.entries.length, 2);
});

test('Teams correcting words keeps the same line', () => {
  const tr = new MT.Transcript('p');
  const a = tr.upsert(null, 'Vignesh', 'I will sent the draft', 1);
  tr.upsert(a.entry.id, 'Vignesh', 'I will send the draft today.', 2);
  assert.strictEqual(tr.entries.length, 1);
  assert.strictEqual(tr.entries[0].text, 'I will send the draft today.');
});

test('element recycled for a different caption starts a new line', () => {
  const tr = new MT.Transcript('p');
  const a = tr.upsert(null, 'Suma', 'Let us start with the KB Port update.', 1);
  const b = tr.upsert(a.entry.id, 'Ranjan', 'Can we cover scoring?', 2);
  const c = tr.upsert(b.entry.id, 'Ranjan', 'Totally different words here now.', 3);
  assert.strictEqual(tr.entries.length, 3);
  assert.strictEqual(tr.entries[0].text, 'Let us start with the KB Port update.');
  assert.notStrictEqual(c.entry.id, b.entry.id);
});

test('same short reply much later is not merged into the old line', () => {
  const tr = new MT.Transcript('p');
  tr.upsert(null, 'Arun', 'Yes.', 1000);
  tr.upsert(null, 'Arun', 'Yes.', 1000 + 5 * 60000, () => true);
  assert.strictEqual(tr.entries.length, 2);
});

test('different speaker never merges', () => {
  const tr = new MT.Transcript('p');
  tr.upsert(null, 'Arun', 'Okay', 1);
  tr.upsert(null, 'Priya', 'Okay', 2, () => true);
  assert.strictEqual(tr.entries.length, 2);
});

test('formatted transcript has header, speakers and timestamped lines', () => {
  const t0 = new Date(2026, 10, 24, 10, 31, 5).getTime();
  const txt = MT.formatTranscript({
    title: 'Weekly Sync | Microsoft Teams',
    startedAt: t0,
    order: ['a', 'b'],
    entries: {
      a: { speaker: 'Suma', text: 'Let us start.', t: t0, u: t0 },
      b: { speaker: 'Vignesh', text: 'OpenAPI draft is done.', t: t0 + 17000, u: t0 + 20000 },
    },
  });
  assert.match(txt, /^Weekly Sync\n/);
  assert.match(txt, /Date: 2026-11-24 {3}Time: 10:31–10:31/);
  assert.match(txt, /Speakers: Suma, Vignesh/);
  assert.match(txt, /\[10:31:05\] Suma: Let us start\./);
  assert.match(txt, /\[10:31:22\] Vignesh: OpenAPI draft is done\./);
});
