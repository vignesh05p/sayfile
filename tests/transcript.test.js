// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const MT = require('../lib/transcript.js');

test('file name: folder/date/slug_HH-MM.txt', () => {
  const t = new Date(2026, 10, 24, 10, 30, 5).getTime();
  assert.strictEqual(MT.buildFilename('meetings', 'Weekly Sync | Microsoft Teams', t), 'meetings/2026-11-24/weekly-sync_10-30.txt');
  assert.strictEqual(MT.buildFilename('', '(2) Microsoft Teams', t), 'meetings/2026-11-24/meeting_10-30.txt');
  assert.strictEqual(MT.buildFilename('../work/../notes', 'x', t), 'work/notes/2026-11-24/x_10-30.txt');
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
