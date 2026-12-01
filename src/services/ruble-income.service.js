const { groupAmount } = require('./money-format');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseReportDate, MONTH_NAMES } = require('./statistics.service');

const DEFAULT_FILE = path.join(__dirname, '../../data/ruble-incomes.json');
const DEFAULT_CHARS_FILE = path.join(__dirname, '../../data/ruble-chars.json');
const WORK_TYPES = Object.freeze({
  beta: { name: 'Бета/Гамма', charsPerThousand: 40000 },
  full: { name: 'Полная редактура', charsPerThousand: 20000 },
});
let queue = Promise.resolve();

async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function earnedChars(cents, workType) {
  const rate = WORK_TYPES[workType];
  if (!rate || !Number.isSafeInteger(cents) || cents <= 0) throw new Error('Выберите вид работы.');
  // Round fractional characters down; calculate with integers to preserve kopecks.
  const chars = Number(BigInt(cents) * BigInt(rate.charsPerThousand) / 100000n);
  if (!Number.isSafeInteger(chars)) throw new Error('Слишком большая сумма.');
  return chars;
}

async function readChars(file) {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(data.openings) || !Array.isArray(data.removals)) {
      throw new Error('Некорректный файл остатков.');
    }
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return { openings: [], removals: [] };
    throw error;
  }
}

async function loadCharBalances({ owner, file = DEFAULT_FILE, charsFile = DEFAULT_CHARS_FILE } = {}) {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('Неизвестный владелец.');
  const incomes = await loadRubleIncomes({ file });
  const ledger = await readChars(charsFile);
  const balances = new Map();
  function adjust(name, chars) {
    const total = (balances.get(name) || 0) + chars;
    if (!Number.isSafeInteger(total) || total < 0) throw new Error('Некорректный остаток.');
    balances.set(name, total);
  }
  for (const income of incomes.filter((item) => item.owner === owner)) {
    adjust(income.name, income.creditedChars || 0);
  }
  for (const opening of ledger.openings.filter((item) => item.owner === owner)) {
    adjust(opening.name, opening.chars);
  }
  for (const removal of ledger.removals.filter((item) => item.owner === owner)) {
    adjust(removal.name, -removal.chars);
  }
  return [...balances].map(([name, chars]) => ({ name, chars }));
}

function removeChars({ owner, name, chars }, options = {}) {
  const task = queue.then(async () => {
    if (!Number.isSafeInteger(chars) || chars <= 0) throw new Error('Введите положительное целое число знаков.');
    const balances = await loadCharBalances({ ...options, owner });
    const balance = balances.find((item) => item.name === name);
    if (!balance) throw new Error('Наименование дохода не найдено.');
    if (chars > balance.chars) throw new Error(`Доступно только ${groupAmount(balance.chars)} знаков.`);
    const charsFile = options.charsFile || DEFAULT_CHARS_FILE;
    const ledger = await readChars(charsFile);
    ledger.removals.push({ id: crypto.randomUUID(), owner, name, chars, date: new Date().toISOString() });
    await writeJson(charsFile, ledger);
    return { name, chars: balance.chars - chars };
  });
  queue = task.catch(() => {});
  return task;
}

async function loadRubleIncomes({ file = DEFAULT_FILE } = {}) {
  try {
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(stored.incomes)) throw new Error('Некорректный файл доходов.');
    return stored.incomes;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function parseRubleAmount(input) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(String(input || '').trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function saveRubleIncome({ owner, cents, date, name, workType }, { file = DEFAULT_FILE } = {}) {
  const task = queue.then(async () => {
    if (!Number.isSafeInteger(owner) || owner <= 0 || !Number.isSafeInteger(cents) || cents <= 0
      || parseReportDate(date) !== date || typeof name !== 'string'
      || !name.trim() || name.trim().length > 200 || /[\r\n]/.test(name)) {
      throw new Error('Некорректный доход.');
    }
    const incomes = await loadRubleIncomes({ file });
    const creditedChars = earnedChars(cents, workType);
    const income = { id: crypto.randomUUID(), owner, cents, date, name: name.trim(), workType, creditedChars };
    incomes.push(income);
    await writeJson(file, { incomes });
    return income;
  });
  queue = task.catch(() => {});
  return task;
}

function rubleAmount(cents) {
  return groupAmount((cents / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1').replace('.', ','));
}

function rubleMonthName(month) {
  const name = MONTH_NAMES[Number(month) - 1];
  return name[0].toUpperCase() + name.slice(1);
}

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function formatRubleIncomes(incomes, { year, month } = {}) {
  const selected = incomes.filter((income) => income.date.startsWith(`${year}-`)
    && (!month || income.date.slice(5, 7) === month)).sort((a, b) => a.date.localeCompare(b.date));
  if (!selected.length) return ['Доходов за этот период нет.\n\n<b>Итого:</b> 0₽'];
  const messages = [];
  let message = '';
  let previousMonth;
  for (const income of selected) {
    const currentMonth = income.date.slice(5, 7);
    const heading = !month && currentMonth !== previousMonth ? `<b>${rubleMonthName(currentMonth)}:</b>\n` : '';
    const line = `${heading}${income.date.split('-').reverse().join('.')} – ${rubleAmount(income.cents)}₽ (${escapeHtml(income.name)})`;
    if (message.length + line.length + 1 > 3900) {
      messages.push(message);
      message = '';
    }
    message += (message ? (heading ? '\n\n' : '\n') : '') + line;
    previousMonth = currentMonth;
  }
  const total = selected.reduce((sum, income) => sum + BigInt(income.cents), 0n);
  const totalAmount = `${total / 100n}${total % 100n ? ',' + String(total % 100n).padStart(2, '0').replace(/0$/, '') : ''}`;
  const summary = `<b>Итого:</b> ${groupAmount(totalAmount)}₽`;
  if (message.length + summary.length + 2 > 3900) {
    messages.push(message);
    message = summary;
  } else {
    message += '\n\n' + summary;
  }
  if (message) messages.push(message);
  return messages;
}

module.exports = { WORK_TYPES, earnedChars, loadCharBalances, removeChars, rubleMonthName, loadRubleIncomes, saveRubleIncome, parseRubleAmount, rubleAmount, formatRubleIncomes };
