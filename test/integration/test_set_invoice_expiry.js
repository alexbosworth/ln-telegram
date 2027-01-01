const {deepEqual} = require('node:assert').strict;
const test = require('node:test');

const {getInvoice} = require('ln-service');
const {parsePaymentRequest} = require('ln-service');
const {spawnLightningCluster} = require('ln-docker-daemons');

const {actOnMessageReply} = require('./../../');
const {callbackCommands} = require('./../../interface');
const {handleButtonPush} = require('./../../');
const {handleInvoiceCommand} = require('./../../');

const asLines = text => text.replace(/[`_]/g, '').replace(/\\(.)/g, '$1');
const bot = {};
const botId = 2;
const dayMs = 1000 * 60 * 60 * 24;
const flatten = arr => [].concat(...arr);
const hourMs = 1000 * 60 * 60;
const id = 1;
const match = '100 integration test';
const request = ({}, cbk) => cbk([500, 'ExpectedNoFiatPriceRequest']);
const size = 2;
const tooLong = '⚠️ An invoice can be valid for at most a year, so this invoice was not changed.';
const validMs = n => Date.parse(n.expires_at) - Date.parse(n.created_at);

// The expiry button should set how long an invoice is valid for on the node
test(`Set invoice expiry`, async () => {
  const {kill, nodes} = await spawnLightningCluster({size});

  const [control, target] = nodes;

  // The chat, which has the messages that were posted and not removed
  const chat = [];

  const saved = [
    {from: 'control', lnd: control.lnd, public_key: control.id},
    {from: 'target', lnd: target.lnd, public_key: target.id},
  ];

  // Telegram shows a message as plain text, with the request on line 2
  const post = (text, options) => chat.push({options, text: asLines(text)});

  const remove = message => chat.splice(chat.indexOf(message), 1);

  // The invoice on the node for the last message in the chat
  const lookup = async () => {
    const [message] = chat.slice(-1);

    const [title, invoice, from] = message.text.split('\n');

    const details = parsePaymentRequest({request: invoice});

    const {lnd} = saved.find(n => n.public_key === details.destination);

    const found = await getInvoice({lnd, id: details.id});

    return {
      from,
      title,
      description: found.description,
      id: details.id,
      is_canceled: !!found.is_canceled,
      valid_ms: validMs(found),
    };
  };

  // Push a button on the last message in the chat
  const push = async command => {
    const [message] = chat.slice(-1);

    const buttons = flatten(message.options.reply_markup.inline_keyboard);

    const button = buttons.find(n => n.callback_data.startsWith(command));

    return await handleButtonPush({
      bot,
      id,
      ctx: {
        answerCallbackQuery: async () => {},
        api: {deleteMessage: async () => chat.pop()},
        deleteMessage: async () => remove(message),
        editMessageText: async (text, options) => message.options = options,
        reply: async (text, options) => post(text, options),
        update: {
          callback_query: {
            data: button.callback_data,
            from: {id},
            message: {text: message.text},
          },
        },
      },
      nodes: saved,
    });
  };

  // Answer the question that is the last message in the chat
  const answer = async text => {
    const [question] = chat.slice(-1);

    const message = {
      text,
      chat: {id},
      from: {id},
      reply_to_message: {chat: {id}, from: {id: botId}, text: question.text},
    };

    return await actOnMessageReply({
      id,
      request,
      api: {deleteMessage: async () => remove(question)},
      ctx: {
        message,
        deleteMessage: async () => {},
        me: {id: botId},
        reply: async (text, options) => post(text, options),
        update: {message},
      },
      nodes: saved,
    });
  };

  try {
    await handleInvoiceCommand({
      id,
      request,
      ctx: {
        match,
        deleteMessage: async () => {},
        message: {from: {id}},
        reply: async (text, options) => post(text, options),
      },
      nodes: saved,
    });

    const created = await lookup();

    deepEqual(created.valid_ms, hourMs * 3, 'Invoice is valid three hours');

    // The expiry button is one of the more buttons when there are two nodes
    await push(callbackCommands.moreInvoiceButtons);
    await push(callbackCommands.setInvoiceExpiry);
    await answer('30d');

    const extended = await lookup();

    deepEqual(extended.valid_ms, dayMs * 30, 'Invoice is valid thirty days');
    deepEqual(
      extended.title,
      'Invoice: 0.00000100 “integration test” - valid for 30 days',
      'The message says how long the invoice is valid for'
    );
    deepEqual(
      (await getInvoice({id: created.id, lnd: control.lnd})).is_canceled,
      true,
      'The invoice that was replaced is canceled'
    );

    // An edit of the memo keeps how long the invoice is valid for
    await push(callbackCommands.moreInvoiceButtons);
    await push(callbackCommands.setInvoiceDescription);
    await answer('edited memo');

    const edited = await lookup();

    deepEqual(edited.description, 'edited memo', 'The memo is changed');
    deepEqual(edited.valid_ms, dayMs * 30, 'The edit keeps thirty days');

    // An expiry over a year is refused before anything is changed
    await push(callbackCommands.moreInvoiceButtons);
    await push(callbackCommands.setInvoiceExpiry);
    await answer('100000h');

    const refused = await lookup();

    deepEqual(chat.map(n => n.text).slice(-2, -1), [tooLong], 'Too long');
    deepEqual(refused.id, edited.id, 'The same invoice is posted again');
    deepEqual(refused.is_canceled, false, 'The invoice is still open');
    deepEqual(chat.length, 2, 'The failure and the invoice are in the chat');

    // A year is the longest that an invoice can be valid for
    await push(callbackCommands.moreInvoiceButtons);
    await push(callbackCommands.setInvoiceExpiry);
    await answer('365 days');

    const longest = await lookup();

    deepEqual(longest.valid_ms, dayMs * 365, 'Invoice is valid for a year');

    // A move to the other node keeps how long the invoice is valid for
    await push(callbackCommands.setInvoiceNode);
    await push(`${callbackCommands.moveInvoiceNode}${target.id.slice(0, 46)}`);

    const moved = await lookup();

    deepEqual(moved.from, 'target', 'The invoice is on the other node');
    deepEqual(moved.valid_ms, dayMs * 365, 'The move keeps a year');
    deepEqual(
      (await getInvoice({id: longest.id, lnd: control.lnd})).is_canceled,
      true,
      'The invoice that was moved is canceled'
    );
  } catch (err) {
    deepEqual(err, null, 'Expected no error');
  } finally {
    await kill({});
  }

  return;
});
