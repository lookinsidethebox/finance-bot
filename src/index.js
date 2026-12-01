require('dotenv').config();
const { createBot } = require('./bot');
const { loadConfig } = require('./config');
const { createMonthlyReminder } = require('./services/monthly-reminder.service');
const { migrateAppStoreReceipts } = require('./services/transaction-store');

async function main() {
  const config = loadConfig();
  await migrateAppStoreReceipts();
  const bot = createBot(config);
  const commands = await bot.telegram.getMyCommands();
  await bot.telegram.setMyCommands([
    ...commands.filter(({ command }) => !['add_ruble', 'show_ruble', 'remove_chars', 'show_chars'].includes(command)),
    { command: 'add_ruble', description: 'Внести рублёвый доход' },
    { command: 'show_ruble', description: 'Показать рублёвые доходы' },
    { command: 'remove_chars', description: 'Потратить остаток по знакам' },
    { command: 'show_chars', description: 'Показать остаток по знакам' },
  ]);
  const reminder = createMonthlyReminder({ telegram: bot.telegram, ownerIds: config.ownerIds });
  process.once('SIGINT', () => { reminder.stop(); bot.stop('SIGINT'); });
  process.once('SIGTERM', () => { reminder.stop(); bot.stop('SIGTERM'); });
  await bot.launch({ allowedUpdates: ['message', 'callback_query'] }, () => {
    console.log('Connected to Telegram.');
    reminder.start();
    console.log('Monthly reminders scheduled for 12:00 Europe/Podgorica.');
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Bot stopped with an error:', error);
    process.exitCode = 1;
  });
}

module.exports = { main };
