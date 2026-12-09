import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareArabicText,
  createTextCollator,
  matchesArabicSearch,
  normalizeArabicSearch,
} from './searchArabic.ts';

// --- T3 Arabic search: diacritics, tatweel, alef variants, ة/ه, ي/ى ---

test('diacritics (tashkeel) are ignored both ways', () => {
  assert.equal(matchesArabicSearch('أسمنت', 'أَسْمَنْت'), true);
  assert.equal(matchesArabicSearch('أَسْمَنْت بورتلاند', 'اسمنت'), true);
  assert.equal(normalizeArabicSearch('مَدْرَسَة'), 'مدرسه');
});

test('tatweel/kashida is stripped', () => {
  assert.equal(matchesArabicSearch('اسـمنت', 'اسمنت'), true);
  assert.equal(matchesArabicSearch('اسمنت', 'اســمنت'), true);
});

test('alef variants fold to plain alef', () => {
  for (const variant of ['أسمنت', 'إسمنت', 'آسمنت', 'ٱسمنت']) {
    assert.equal(matchesArabicSearch(variant, 'اسمنت'), true, variant);
  }
  assert.equal(matchesArabicSearch('احمد', 'أحمد'), true);
});

test('teh marbuta / heh equivalence (documented choice)', () => {
  assert.equal(matchesArabicSearch('مدرسة', 'مدرسه'), true);
  assert.equal(matchesArabicSearch('مدرسه ابتدائيه', 'مدرسة'), true);
});

test('alef maksura / yeh equivalence (documented choice)', () => {
  assert.equal(matchesArabicSearch('مستوى', 'مستوي'), true);
  assert.equal(matchesArabicSearch('عيسى', 'عيسي'), true);
});

test('Latin search is unaffected (case-insensitive substring only)', () => {
  assert.equal(matchesArabicSearch('Ciment CPJ-42,5', 'ciment'), true);
  assert.equal(matchesArabicSearch('Ciment CPJ-42,5', 'CPJ-42'), true);
  assert.equal(matchesArabicSearch('Ciment CPJ-42,5', 'acier'), false);
  assert.equal(matchesArabicSearch('أسمنت', 'ciment'), false);
});

test('empty/blank query matches everything', () => {
  assert.equal(matchesArabicSearch('أي شيء', ''), true);
  assert.equal(matchesArabicSearch('أي شيء', '   '), true);
});

test('Arabic queries match variants inside longer labels; non-matches fail', () => {
  assert.equal(matchesArabicSearch('خيام عسكرية كبيرة', 'خيمه'), false); // different word
  assert.equal(matchesArabicSearch('خيام عسكرية كبيرة', 'خيام'), true);
  assert.equal(matchesArabicSearch('خيام عسكرية كبيرة', 'عَسْكَريه'), true);
});

// --- Collation ---

test('arabicCollator orders labels in Arabic alphabetical order', () => {
  const words = ['تمر', 'خيام', 'أسمنت'];
  assert.deepEqual([...words].sort(compareArabicText), ['أسمنت', 'تمر', 'خيام']);
  assert.ok(compareArabicText('أسمنت', 'تمر') < 0);
  assert.ok(compareArabicText('تمر', 'خيام') < 0);
  assert.equal(compareArabicText('أسمنت', 'أسمنت'), 0);
});

test('createTextCollator sorts French labels in French order', () => {
  const collator = createTextCollator('fr');
  const labels = ['Câble', 'Acier', 'Boulons', 'Ciment'];
  assert.deepEqual([...labels].sort(collator.compare), ['Acier', 'Boulons', 'Câble', 'Ciment']);
});
