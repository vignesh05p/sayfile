// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const MT = require('../lib/transcript.js');

test('file name: transcripts/date_slug_HH-MM.txt', () => {
  const t = new Date(2026, 10, 24, 10, 30, 5).getTime();
  assert.strictEqual(MT.buildFilename('transcripts', 'Weekly Sync | Microsoft Teams', t), 'transcripts/2026-11-24_weekly-sync_10-30.txt');
  assert.strictEqual(MT.buildFilename('', '(2) Microsoft Teams', t), 'Meeting Transcripts/2026-11-24_meeting_10-30.txt');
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

test('formatted transcript has header, speakers and timestamped turns', () => {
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
  assert.match(txt, /^Weekly Sync\nPlatform: Microsoft Teams\nDate: 2026-11-24 \(Tuesday\)\nTime: 10:31–10:31 \(1 min\)\n/);
  assert.match(txt, /Speakers: Suma, Vignesh/);
  assert.match(txt, /\n\[10:31:05\] Suma: Let us start\.\n\n\[10:31:22\] Vignesh: OpenAPI draft is done\.\n$/);
});

test('consecutive captions of one speaker become one turn', () => {
  const t0 = new Date(2026, 11, 5, 9, 0, 0).getTime();
  const e = (id, speaker, text, dt) => [id, { speaker, text, t: t0 + dt, u: t0 + dt + 2000 }];
  const entries = Object.fromEntries([
    e('1', 'Suma', 'Good morning everyone.', 0),
    e('2', 'Suma', "let's start with the release plan.", 4000),
    e('3', 'Ranjan', 'Sure.', 9000),
    e('4', 'Suma', 'First the API draft.', 12000),
    e('5', 'Suma', 'Then the tests.', 60000), // 46 s after her previous caption: new turn
  ]);
  const txt = MT.formatTranscript({ title: 'x', platform: 'meet', startedAt: t0, order: Object.keys(entries), entries });
  const body = txt.split('-'.repeat(60))[1].trim().split('\n\n');
  assert.deepStrictEqual(body, [
    "[09:00:00] Suma: Good morning everyone. Let's start with the release plan.",
    '[09:00:09] Ranjan: Sure.',
    '[09:00:12] Suma: First the API draft.',
    '[09:01:00] Suma: Then the tests.',
  ]);
});

test('a phrase repeated across two captions is written once', () => {
  assert.strictEqual(
    MT.joinPieces('we need to check the build pipeline', 'check the build pipeline and fix the tests'),
    'we need to check the build pipeline and fix the tests',
  );
  assert.strictEqual(MT.joinPieces('Yes.', 'Yes.'), 'Yes. Yes.'); // short repeats are real speech
});

test('"You" becomes your name; long silences are marked', () => {
  const t0 = new Date(2026, 11, 5, 9, 0, 0).getTime();
  const entries = {
    a: { speaker: 'You', text: 'Can everyone hear me?', t: t0, u: t0 + 1000 },
    b: { speaker: 'Priya', text: 'Back again.', t: t0 + 8 * 60000, u: t0 + 8 * 60000 },
  };
  const txt = MT.formatTranscript({ title: 'x', platform: 'meet', startedAt: t0, order: ['a', 'b'], entries }, { selfName: 'Vignesh' });
  assert.match(txt, /Speakers: Vignesh, Priya/);
  assert.match(txt, /\[09:00:00\] Vignesh: Can everyone hear me\?/);
  assert.match(txt, /\[09:00:01\] \(no captions for 8 min\)\n\n\[09:08:00\] Priya: Back again\./);
});

test('Google Meet titles and file names', () => {
  const t = new Date(2026, 11, 5, 9, 5).getTime();
  assert.strictEqual(MT.cleanTitle('Meet - abc-defg-hij'), 'abc-defg-hij');
  assert.strictEqual(MT.cleanTitle('Meet – Design review'), 'Design review');
  assert.strictEqual(MT.cleanTitle('Google Meet'), '');
  assert.strictEqual(MT.buildBasename('Meet - Design review', t), '2026-12-05_design-review_09-05.txt');
  assert.strictEqual(MT.displayTitle('', 'meet'), 'Google Meet meeting');
  assert.strictEqual(MT.basename('transcripts/2026-11-24_x_10-30.txt'), '2026-11-24_x_10-30.txt');
  const txt = MT.formatTranscript({ title: 'Meet - abc-defg-hij', platform: 'meet', startedAt: t, order: [], entries: {} });
  assert.match(txt, /^Google Meet call \(abc-defg-hij\)\nPlatform: Google Meet\n/);
  assert.strictEqual(MT.displayTitle('Meet - cjt-prkr-njm', 'meet'), 'Google Meet call (cjt-prkr-njm)');
  assert.strictEqual(MT.displayTitle('Design review', 'meet'), 'Design review');
  assert.match(txt, /Speakers: \(none\)/);
});

test('rolling captions: words that scrolled off the start are kept', () => {
  const tr = new MT.Transcript('p', { rolling: true });
  const a = tr.upsert(null, 'Priya', 'so the first thing we need to do is check the build pipeline', 1);
  // Meet trims the start of a long block and keeps appending at the end.
  tr.upsert(a.entry.id, 'Priya', 'we need to do is check the build pipeline and then fix the flaky tests', 2);
  assert.strictEqual(tr.entries.length, 1);
  assert.strictEqual(tr.entries[0].text, 'so the first thing we need to do is check the build pipeline and then fix the flaky tests');
});

test('rolling captions: growth and corrections behave like before', () => {
  assert.strictEqual(MT.mergeRolling('I will sent', 'I will send it today.'), 'I will send it today.');
  assert.strictEqual(MT.mergeRolling('Hello there', 'Hello there, everyone.'), 'Hello there, everyone.');
  assert.strictEqual(MT.mergeRolling('', 'New text'), 'New text');
  // No overlap at all: the new text wins (a different caption is handled by upsert).
  assert.strictEqual(MT.mergeRolling('alpha beta gamma delta', 'one two three four'), 'one two three four');
});

test('rolling mode is off by default (Teams)', () => {
  const tr = new MT.Transcript('p');
  const a = tr.upsert(null, 'S', 'one two three four five six seven', 1);
  tr.upsert(a.entry.id, 'S', 'three four five six seven eight', 2);
  assert.strictEqual(tr.entries[0].text, 'three four five six seven eight');
});
