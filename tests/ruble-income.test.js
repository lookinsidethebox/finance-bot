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
  const saved = (await loadRubleIncomes(options))[0];
  assert.equal(saved.cents, 100050);
  assert.equal(saved.creditedChars, 40020);
  assert.equal(Object.hasOwn(saved, 'workType'), false);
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
  assert.equal(monthly, '01.01.2026 – 1 000,5₽ (&lt;Заказ&gt; &amp; оплата)\n\n<b>Итого:</b> 1 000,5₽');
  const yearly = formatRubleIncomes(incomes, { year: '2026' }).join('');
  assert.match(yearly, /\n\n<b>Февраль:<\/b>/);
  assert.ok(yearly.endsWith('<b>Итого:</b> 3 030,75₽'));
});

test('character balances use openings, new payments and removals without recounting legacy income', async (t) => {
  const { loadCharBalances, removeChars, earnedChars } = require('../src/services/ruble-income.service');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chars-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = { file: path.join(dir, 'incomes.json'), charsFile: path.join(dir, 'chars.json') };
  await fs.writeFile(options.file, JSON.stringify({ incomes: [
    { owner: 123, name: 'Анна', cents: 100000, date: '2026-01-01' },
    { owner: 456, name: 'Анна', cents: 100000, date: '2026-01-01' },
    { owner: 123, name: 'Старый заказ', cents: 100000, date: '2026-01-01', workType: 'full', creditedChars: 20000 },
  ] }));
  await fs.writeFile(options.charsFile, JSON.stringify({
    openings: [{ owner: 123, name: 'Анна', chars: 14300 }, { owner: 456, name: 'Анна', chars: 100 }],
    removals: [],
  }));
  assert.deepEqual(await loadCharBalances({ ...options, owner: 123 }), [{ name: 'Анна', chars: 14300 }, { name: 'Старый заказ', chars: 20000 }]);
  await saveRubleIncome({ owner: 123, name: 'Анна', cents: 100000, date: '2026-12-01' }, options);
  await saveRubleIncome({ owner: 123, name: 'Редактор', cents: 50000, date: '2026-12-01' }, options);
  assert.deepEqual(await loadCharBalances({ ...options, owner: 123 }),
    [{ name: 'Анна', chars: 54300 }, { name: 'Старый заказ', chars: 20000 }, { name: 'Редактор', chars: 20000 }]);
  assert.equal(earnedChars(100050), 40020);
  assert.equal(earnedChars(100000), 40000);
  assert.equal(earnedChars(1), 0);
  for (const cents of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => earnedChars(cents));
  }
  const removal = { owner: 123, name: 'Анна', chars: 40000 };
  const results = await Promise.allSettled([removeChars(removal, options), removeChars(removal, options)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 2);
  assert.equal((await loadCharBalances({ ...options, owner: 123 }))[0].chars, -25700);
  assert.deepEqual(await loadCharBalances({ ...options, owner: 456 }), [{ name: 'Анна', chars: 100 }]);
  for (const chars of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(removeChars({ owner: 123, name: 'Анна', chars }, options));
  }
  await assert.rejects(removeChars({ owner: 999, name: 'Анна', chars: 1 }, options));
  assert.equal(JSON.parse(await fs.readFile(options.charsFile)).removals.length, 2);
  await removeChars({ owner: 123, name: 'Анна', chars: 14300 }, options);
  assert.equal((await loadCharBalances({ ...options, owner: 123 }))[0].chars, -40000);
  await saveRubleIncome({ owner: 123, name: 'Анна', cents: 100000, date: '2026-12-02' }, options);
  assert.equal((await loadCharBalances({ ...options, owner: 123 }))[0].chars, 0);
  const incomesBefore = await fs.readFile(options.file, 'utf8');
  await removeChars({ owner: 123, name: 'Анна', chars: -1000 }, options);
  assert.equal((await loadCharBalances({ ...options, owner: 123 }))[0].chars, 1000);
  assert.equal(await fs.readFile(options.file, 'utf8'), incomesBefore);
});

test('new income credits characters without an opening file', async (t) => {
  const { loadCharBalances } = require('../src/services/ruble-income.service');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chars-new-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = { file: path.join(dir, 'incomes.json'), charsFile: path.join(dir, 'chars.json') };
  await saveRubleIncome({ owner: 123, cents: 100000, date: '2026-12-01', name: 'Новый' }, options);
  assert.deepEqual(await loadCharBalances({ ...options, owner: 123 }), [{ name: 'Новый', chars: 40000 }]);
});
