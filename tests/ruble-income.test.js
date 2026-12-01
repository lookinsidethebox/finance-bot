const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadRubleIncomes, saveRubleIncome, parseRubleAmount, formatRubleIncomes } =
  require('../src/services/ruble-income.service');

test('ruble incomes persist concurrently, preserve cents and reject invalid records', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ruble-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = { file: path.join(dir, 'incomes.json') };
  assert.deepEqual(await loadRubleIncomes(options), []);
  const record = { owner: 123, cents: 100050, date: '2026-01-01', name: 'Заказ' };
  await Promise.all([saveRubleIncome(record, options), saveRubleIncome({ ...record, owner: 456 }, options)]);
  assert.equal((await loadRubleIncomes(options)).length, 2);
  for (const invalid of [{ cents: 0 }, { owner: 0 }, { date: '2026-02-30' }, { name: '' }]) {
    await assert.rejects(saveRubleIncome({ ...record, ...invalid }, options));
  }
  assert.equal((await loadRubleIncomes(options))[0].cents, 100050);
  assert.equal(parseRubleAmount('1000,50'), 100050);
  for (const invalid of ['0', '-1', '1.001', 'abc', '999999999999999999']) {
    assert.equal(parseRubleAmount(invalid), null);
  }
});

test('large ruble reports split without losing entries', () => {
  const incomes = Array.from({ length: 100 }, (_, index) =>
    ({ date: '2026-01-01', cents: 100, name: `Доход ${index} ${'x'.repeat(150)}` }));
  const messages = formatRubleIncomes(incomes, { year: '2026' });
  assert.ok(messages.length > 1);
  assert.ok(messages.every((message) => message.length <= 3900));
  assert.equal(messages.join('\n').match(/01.01.2026/g).length, 100);
});

test('ruble reports escape names and total only the selected period including kopecks', () => {
  const incomes = [
    { date: '2026-01-01', cents: 100050, name: '<Заказ> & оплата' },
    { date: '2026-02-01', cents: 203025, name: 'Зарплата' },
    { date: '2025-01-01', cents: 999999, name: 'Прошлый год' },
  ];
  const monthly = formatRubleIncomes(incomes, { year: '2026', month: '01' }).join('');
  assert.equal(monthly, '01.01.2026 – 1000,5₽ (&lt;Заказ&gt; &amp; оплата)\n\n<b>Итого:</b> 1000,5₽');
  const yearly = formatRubleIncomes(incomes, { year: '2026' }).join('');
  assert.match(yearly, /\n\n<b>Февраль:<\/b>/);
  assert.ok(yearly.endsWith('<b>Итого:</b> 3030,75₽'));
});
