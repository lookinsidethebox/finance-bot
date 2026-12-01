const { groupAmount } = require('../services/money-format');
const crypto = require('node:crypto');
const { loadRubleIncomes, saveRubleIncome, parseRubleAmount, rubleAmount,
  formatRubleIncomes, rubleMonthName, WORK_TYPES, loadCharBalances, removeChars } = require('../services/ruble-income.service');
const { parseReportDate, availableYears, availableMonths } = require('../services/statistics.service');

function buttons(token, kind, values) {
  return { reply_markup: { inline_keyboard: values.map(([value, text]) =>
    [{ text, callback_data: `ruble:${kind}:${token}:${value}` }]) } };
}

function registerRubleController(bot, { state, mainButtons,
  readRubleIncomes = loadRubleIncomes, saveRuble = saveRubleIncome, readCharBalances = loadCharBalances, spendChars = removeChars, now = () => new Date() }) {
  function dateExample() {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Podgorica', day: '2-digit', month: '2-digit', year: 'numeric',
    }).format(now()).replaceAll('/', '.');
  }

  async function clearButtons(context, messageId) {
    try {
      if (messageId) {
        await context.telegram.editMessageReplyMarkup(context.chat.id, messageId, undefined,
          { inline_keyboard: [] });
      } else if (context.callbackQuery) {
        await context.editMessageReplyMarkup();
      }
    } catch {
      // Already removed or inaccessible messages must not block the action.
    }
  }

  async function start(context, kind) {
    state.delete(context.chat.id);
    if (kind === 'add') {
      state.set(context.chat.id, { step: 'ruble-amount' });
      await context.reply('Введите сумму дохода в рублях. Для отмены отправьте /cancel.');
      return;
    }
    if (kind === 'remove-chars' || kind === 'show-chars') {
      const balances = await readCharBalances({ owner: context.from.id });
      if (!balances.length) {
        await context.reply('Рублёвых доходов пока нет.', mainButtons);
      } else if (kind === 'show-chars') {
        let message = '';
        for (const balance of balances) {
          const line = `${balance.name} – ${groupAmount(balance.chars)} знаков`;
          if (message.length + line.length + 1 > 3900) {
            await context.reply(message);
            message = '';
          }
          message += (message ? '\n' : '') + line;
        }
        if (message) await context.reply(message, mainButtons);
      } else {
        const token = crypto.randomBytes(4).toString('hex');
        state.set(context.chat.id, { step: 'ruble-chars-person', balances, token });
        await context.reply('Для кого списать знаки?', buttons(token, 'person',
          balances.map((balance, index) => [index, balance.name])));
      }
      return;
    }
    const incomes = (await readRubleIncomes()).filter((item) => item.owner === context.from.id);
    const years = availableYears(incomes);
    if (!years.length) {
      await context.reply('Рублёвых доходов пока нет.', mainButtons);
      return;
    }
    const token = crypto.randomBytes(4).toString('hex');
    state.set(context.chat.id, { step: 'ruble-year', incomes, years, token });
    await context.reply('Выберите год.', buttons(token, 'year', years.map((year) => [year, year])));
  }

  async function askWork(context, pending, name) {
    await clearButtons(context, pending.namesMessageId);
    const next = { ...pending, step: 'ruble-work', name, token: crypto.randomBytes(4).toString('hex') };
    state.set(context.chat.id, next);
    await context.reply('За какую работу этот доход?', buttons(next.token, 'work',
      Object.entries(WORK_TYPES).map(([key, value]) => [key, value.name])));
  }

  async function complete(context, pending, name) {
    try {
      await saveRuble({ owner: context.from.id, cents: pending.cents, date: pending.date, name, workType: pending.workType });
    } catch {
      await context.reply('Не удалось сохранить доход. Выберите вид работы ещё раз.',
        buttons(pending.token, 'work', Object.entries(WORK_TYPES).map(([key, value]) => [key, value.name])));
      return;
    }
    await clearButtons(context, pending.namesMessageId);
    state.delete(context.chat.id);
    await context.reply(`Доход сохранён: ${pending.date.split('-').reverse().join('.')} – ${rubleAmount(pending.cents)}₽ (${name}).`, mainButtons);
  }

  bot.on('callback_query', async (context, next) => {
    const action = context.callbackQuery.data;
    if (!action?.startsWith('ruble:')) return next();
    await context.answerCbQuery();
    await clearButtons(context);
    try {
      if (['ruble:add', 'ruble:show', 'ruble:remove-chars', 'ruble:show-chars'].includes(action)) {
        await start(context, action.slice(6));
        return;
      }
      const [, kind, token, value] = action.split(':');
      const pending = state.get(context.chat.id);
      if (!pending || pending.token !== token) return;
      if (kind === 'name' && pending.step === 'ruble-name' && pending.names[Number(value)]) {
        await askWork(context, pending, pending.names[Number(value)]);
      } else if (kind === 'work' && pending.step === 'ruble-work' && Object.hasOwn(WORK_TYPES, value)) {
        await complete(context, { ...pending, workType: value }, pending.name);
      } else if (kind === 'person' && pending.step === 'ruble-chars-person'
        && pending.balances[Number(value)]) {
        const balance = pending.balances[Number(value)];
        state.set(context.chat.id, { step: 'ruble-chars-amount', name: balance.name });
        await context.reply(`Сколько знаков списать для ${balance.name}? Остаток: ${groupAmount(balance.chars)} знаков. Для отмены отправьте /cancel.`);
      } else if (kind === 'year' && pending.step === 'ruble-year' && pending.years.includes(value)) {
        const months = availableMonths(pending.incomes, value);
        state.set(context.chat.id, { ...pending, step: 'ruble-month', year: value, months });
        await context.reply('Выберите месяц или весь год.', buttons(token, 'month',
          [...months.map((month) => [month, rubleMonthName(month)]), ['all', 'За весь год']]));
      } else if (kind === 'month' && pending.step === 'ruble-month'
        && (value === 'all' || pending.months.includes(value))) {
        for (const message of formatRubleIncomes(pending.incomes,
          { year: pending.year, month: value === 'all' ? undefined : value })) {
          await context.reply(message, { ...mainButtons, parse_mode: 'HTML' });
        }
        state.delete(context.chat.id);
      }
    } catch {
      await context.reply('Не удалось загрузить доходы. Попробуйте ещё раз.', mainButtons);
    }
  });

  bot.on('message', async (context, next) => {
    const input = context.message.text?.trim();
    const command = /^\/(add_ruble|show_ruble|remove_chars|show_chars)(?:@\w+)?$/i.exec(input || '');
    if (command) {
      const kind = { add_ruble: 'add', show_ruble: 'show',
        remove_chars: 'remove-chars', show_chars: 'show-chars' }[command[1].toLowerCase()];
      try { await start(context, kind); }
      catch { await context.reply('Не удалось загрузить доходы. Попробуйте ещё раз.', mainButtons); }
      return;
    }
    const pending = state.get(context.chat.id);
    if (!pending?.step.startsWith('ruble-')) return next();
    if (input === '/cancel') {
      state.delete(context.chat.id);
      await context.reply('Действие отменено.', mainButtons);
    } else if (input?.startsWith('/')) {
      state.delete(context.chat.id);
      return next();
    } else if (pending.step === 'ruble-chars-amount') {
      const normalized = (input || '').replace(/[ \u00a0\u202f]/g, '');
      const chars = /^\d+$/.test(normalized) ? Number(normalized) : NaN;
      if (!Number.isSafeInteger(chars) || chars <= 0) {
        await context.reply('Введите положительное целое число знаков.');
        return;
      }
      try {
        const result = await spendChars({ owner: context.from.id, name: pending.name, chars });
        state.delete(context.chat.id);
        await context.reply(`${result.name} – ${groupAmount(result.chars)} знаков`, mainButtons);
      } catch (error) {
        await context.reply(`Не удалось списать знаки. ${error.message} Попробуйте ещё раз.`);
      }
    } else if (pending.step === 'ruble-work') {
      await context.reply('Выберите вид работы кнопкой.', buttons(pending.token, 'work',
        Object.entries(WORK_TYPES).map(([key, value]) => [key, value.name])));
    } else if (pending.step === 'ruble-amount') {
      const cents = parseRubleAmount(input);
      if (cents === null) {
        await context.reply('Введите положительную сумму, например 1000 или 1000,50.');
      } else {
        state.set(context.chat.id, { step: 'ruble-date', cents });
        await context.reply(`Введите дату дохода в формате ДД.ММ.ГГГГ, например <code>${dateExample()}</code>.`,
          { parse_mode: 'HTML' });
      }
    } else if (pending.step === 'ruble-date') {
      const date = parseReportDate(input);
      if (!date) {
        await context.reply(`Введите существующую дату в формате ДД.ММ.ГГГГ, например <code>${dateExample()}</code>.`,
          { parse_mode: 'HTML' });
        return;
      }
      try {
        const incomes = (await readRubleIncomes()).filter((item) => item.owner === context.from.id);
        const names = [...new Set(incomes.map((item) => item.name))];
        const token = crypto.randomBytes(4).toString('hex');
        state.set(context.chat.id, { ...pending, step: 'ruble-name', date, names, token });
        const prompt = await context.reply('Выберите наименование дохода или напишите новое.',
          buttons(token, 'name', names.map((name, index) => [index, name])));
        state.get(context.chat.id).namesMessageId = prompt?.message_id;
      } catch {
        await context.reply('Не удалось загрузить наименования. Пришлите дату ещё раз.');
      }
    } else if (pending.step === 'ruble-name') {
      if (!input || input.length > 200 || /[\r\n]/.test(input)) {
        await context.reply('Напишите наименование одной строкой, от 1 до 200 символов.');
      } else {
        await askWork(context, pending, input);
      }
    } else {
      await context.reply('Выберите период кнопками или отправьте /cancel.');
    }
  });
}

module.exports = { registerRubleController };
