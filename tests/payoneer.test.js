const assert = require('node:assert/strict');
const test = require('node:test');
const { parsePayoneerStatement, PayoneerStatementError } = require('../src/importers/payoneer');

const HEADERS = [
  'Transaction Date', 'Transaction Time', 'Time Zone', 'Transaction ID', 'Description',
  'Credit Amount', 'Debit Amount', 'Currency', 'Transfer Amount',
  'Transfer Amount Currency', 'Status', 'Running Balance', 'Additional Description',
  'Store Name', 'Source', 'Target', 'Reference ID',
];

function csv(records) {
  const lines = [HEADERS, ...records].map((record) => record.map((value) => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(','));
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`);
}

function row({ date = '09/15/2026', time = '14:03:05', zone = 'UTC', credit = '',
  debit = '12.50', currency = 'USD', status = 'Completed', source = 'USD balance',
  target = 'APPLE.COM/BILL' } = {}) {
  return [date, time, zone, 'id-1', 'Card purchase', credit, debit, currency, '', '', status,
    '', '', '', source, target, ''];
}

test('imports USD and EUR debits using Source currency and Target description', () => {
  const parsed = parsePayoneerStatement(csv([
    row({ target: 'SHOP, LLC' }),
    row({ source: 'EUR balance', currency: 'EUR', debit: '1,234.56', target: 'Cafe "A"' }),
  ]));
  assert.deepEqual(parsed.transactions, [
    { date: '2026-09-15T14:03:05.000Z', amount: 12.5, currency: 'USD', description: 'SHOP, LLC' },
    { date: '2026-09-15T14:03:05.000Z', amount: 1234.56, currency: 'EUR', description: 'Cafe "A"' },
  ]);
});

test('skips incoming payments, own-balance transfers, and incomplete rows', () => {
  const parsed = parsePayoneerStatement(csv([
    row({ debit: '', credit: '100.00', source: 'CLIENT', target: 'USD balance' }),
    row({ debit: '25.00', target: 'EUR balance' }),
    row({ status: 'Pending' }),
    row({ target: 'SHOP' }),
  ]));
  assert.deepEqual(parsed.transactions.map((transaction) => transaction.description), ['SHOP']);
  assert.equal(parsed.skippedIncoming, 1);
  assert.equal(parsed.skippedTransfers, 1);
  assert.equal(parsed.skippedOther, 1);
});

test('rejects bad format, ambiguous amounts, currencies, and dates', () => {
  const invalid = [
    Buffer.from('Source,Target\nUSD balance,SHOP'),
    csv([row({ debit: '12.345' })]),
    csv([row({ credit: '1.00' })]),
    csv([row({ source: 'EUR balance', currency: 'USD' })]),
    csv([row({ date: '02/30/2026' })]),
    csv([row({ zone: 'PST' })]),
  ];
  for (const buffer of invalid) {
    assert.throws(() => parsePayoneerStatement(buffer), PayoneerStatementError);
  }
});

const MODERN_HEADERS = ['Currency', 'Payout method', 'Transaction date', 'Transaction time',
  'Time zone', 'Credit amount', 'Debit amount', 'Status', 'Running balance', 'Description'];
function modernRow({ currency = 'EUR', payout = `${currency} balance`, date = '11-29-2026',
  debit = '-51.64', credit = '0', status = 'Completed',
  description = 'Card charge (IDEA MARKET CENTAR TI)' } = {}) {
  return [currency, payout, date, '09:16:06', 'UTC', credit, debit, status, '1032.13', description];
}
function modernCsv(records) {
  return Buffer.from([MODERN_HEADERS, ...records].map((record) => record.map((value) =>
    `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n'));
}

test('imports mixed currencies from new format and preserves merchant names', () => {
  const parsed = parsePayoneerStatement(modernCsv([
    modernRow(),
    modernRow({ currency: 'USD', debit: '-40.97', description: 'Card charge (APPLE.COM/BILL)' }),
    modernRow({ debit: '-2044.49', description: 'ATM withdrawal (HPBN0169)' }),
    modernRow({ currency: 'GBP', debit: '-1,234.56', description: 'Card charge (Shop (UK), Ltd)' }),
    modernRow({ description: 'Account fee' }),
  ]));
  assert.deepEqual(parsed.transactions, [
    { date: '2026-11-29T09:16:06.000Z', amount: 51.64, currency: 'EUR', description: 'IDEA MARKET CENTAR TI' },
    { date: '2026-11-29T09:16:06.000Z', amount: 40.97, currency: 'USD', description: 'APPLE.COM/BILL' },
    { date: '2026-11-29T09:16:06.000Z', amount: 2044.49, currency: 'EUR', description: 'HPBN0169' },
    { date: '2026-11-29T09:16:06.000Z', amount: 1234.56, currency: 'GBP', description: 'Shop (UK), Ltd' },
    { date: '2026-11-29T09:16:06.000Z', amount: 51.64, currency: 'EUR', description: 'Account fee' },
  ]);
});

test('new format skips incoming, balance transfers and pending charges', () => {
  const parsed = parsePayoneerStatement(modernCsv([
    modernRow({ debit: '0', credit: '6984.71', description: 'Transfer between balances - to EUR from USD' }),
    modernRow({ currency: 'USD', debit: '-7900', description: 'Transfer between balances - from USD to EUR' }),
    modernRow({ debit: '0', credit: '100', description: 'Payment from CLIENT' }),
    modernRow({ status: 'Pending' }),
  ]));
  assert.deepEqual(parsed, { transactions: [], skippedIncoming: 2, skippedTransfers: 1, skippedOther: 1 });
});

test('new format rejects invalid signs, currency mismatch, dates and empty descriptions', () => {
  for (const options of [
    { debit: '51.64' }, { credit: '-1' }, { credit: '1' },
    { payout: 'USD balance' }, { date: '02-30-2026' }, { debit: '-1.234' },
    { description: '' }, { currency: '' },
  ]) {
    assert.throws(() => parsePayoneerStatement(modernCsv([modernRow(options)])), PayoneerStatementError);
  }
});
