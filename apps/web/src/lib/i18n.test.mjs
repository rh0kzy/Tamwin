// Dictionary-completeness guard (spec AC-3 direction): every key in
// messages.json must carry a non-empty FR and AR value, so a new string
// cannot ship in one language only. Run: npm run test:i18n (in CI).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const messages = JSON.parse(
  readFileSync(new URL('./messages.json', import.meta.url), 'utf8'),
);

test('every messages.json key has non-empty fr and ar', () => {
  const keys = Object.keys(messages);
  assert.ok(keys.length > 100, `expected 100+ keys, got ${keys.length}`);
  for (const key of keys) {
    const entry = messages[key];
    assert.equal(typeof entry, 'object', `${key}: entry must be an object`);
    for (const lang of ['fr', 'ar']) {
      assert.equal(typeof entry[lang], 'string', `${key}.${lang}: must be a string`);
      assert.ok(entry[lang].trim().length > 0, `${key}.${lang}: must be non-empty`);
    }
  }
});

test('design-note keys exist for all 4 pages (3 bullets x lead/body)', () => {
  for (const page of ['dash', 'ledger', 'requests', 'voucher']) {
    for (let n = 1; n <= 3; n += 1) {
      for (const part of ['lead', 'body']) {
        const key = `notes.${page}.${n}.${part}`;
        assert.ok(key in messages, `${key} missing from messages.json`);
      }
    }
  }
});

test('browser-store labels are present', () => {
  for (const key of [
    'store.loading',
    'store.error',
    'ledger.appendTitle',
    'store.formError',
    'form.type',
    'form.item',
    'form.qty',
    'form.actor',
    'form.ref',
    'form.submit',
  ]) {
    assert.ok(key in messages, `${key} missing from messages.json`);
  }
});

test('P0 store-rollout labels are present in fr and ar', () => {
  for (const key of [
    'type.expire',
    'form.note',
    'form.qtySigned',
    'store.insufficient',
    'store.reasonRequired',
    'dash.stripState',
    'dash.stripOpen',
    'dash.stripPending',
    'dash.stripLow',
    'kpi.events',
    'kpi.eventsLabel',
    'dash.kpiEventsDelta',
    'dash.kpiLowNone',
    'dash.actionOrder',
    'dash.actionSeeRequests',
    'dash.actionSyncPending',
    'dash.queueEmpty',
    'req.empty',
    'vou.selectRef',
    'vou.empty',
    'vou.from',
    'conf.error',
    'conf.saving',
  ]) {
    assert.ok(key in messages, `${key} missing from messages.json`);
    assert.ok(messages[key].fr.trim().length > 0, `${key}.fr empty`);
    assert.ok(messages[key].ar.trim().length > 0, `${key}.ar empty`);
  }
});

test('labels that bypassed the dictionary before are present', () => {
  for (const key of ['map.corridorLabel', 'common.languageGroup', 'common.navigation', 'meta.description']) {
    assert.ok(key in messages, `${key} missing from messages.json`);
  }
});
