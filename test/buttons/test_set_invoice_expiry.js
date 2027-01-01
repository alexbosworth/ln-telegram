const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const {rejects} = require('node:assert').strict;
const test = require('node:test');

const setInvoiceExpiry = require('./../../buttons/set_invoice_expiry');
const {key} = require('./../fixtures/encoded');
const {request} = require('./../fixtures/encoded');

const actions = {
  parse_mode: 'Markdown',
  reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
};
const otherKey = Buffer.alloc(33, 3).toString('hex');
const title = 'Invoice: 0.00000001 “description”';

const makeCtx = ({text}) => {
  const calls = {answered: 0, deleted: 0, replies: []};

  return {
    calls,
    answerCallbackQuery: async () => calls.answered++,
    deleteMessage: async () => calls.deleted++,
    reply: async (text, options) => {
      return calls.replies.push({options, text: text.split('\n')});
    },
    update: {callback_query: {message: {text}}},
  };
};

const makeArgs = overrides => {
  const args = {
    ctx: makeCtx({text: `${title}\n${request}`}),
    nodes: [{from: 'node1', public_key: key}],
  };

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return args;
};

const tests = [
  {
    args: makeArgs({ctx: undefined}),
    description: 'A Telegram context is expected',
    error: [400, 'ExpectedTelegramContextToSetInvoiceExpiry'],
  },
  {
    args: makeArgs({nodes: undefined}),
    description: 'An array of nodes is expected',
    error: [400, 'ExpectedArrayOfNodesToSetInvoiceExpiry'],
  },
  {
    args: makeArgs({}),
    description: 'How long the invoice is valid for is asked for',
    expected: {
      answered: 1,
      deleted: 1,
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: {
            force_reply: true,
            input_field_placeholder: 'Enter hours, days or weeks, like 30d...',
          },
        },
        text: [
          'Invoice: 0\\.00000001 “description”',
          `\`${request}\``,
          '',
          '_How long should this invoice be valid for?_',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: ''})}),
    description: 'An invoice title is expected on the invoice message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedInvoiceTitleOnInvoiceMessage`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: title})}),
    description: 'A payment request is expected on the invoice message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedPaymentRequestOnInvoiceMessage`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: `${title}\nrequest`})}),
    description: 'A valid payment request is expected on the invoice message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedValidPaymentRequestToSetInvoiceExpiry`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({nodes: [{from: 'node2', public_key: otherKey}]}),
    description: 'The invoice is expected to be from a known node',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `MissingNodeToUpdateInvoiceExpiryFor`. Try again?',
        ],
      }],
    },
  },
];

tests.forEach(({args, description, error, expected}) => {
  return test(description, async () => {
    if (!!error) {
      await rejects(setInvoiceExpiry(args), error, 'Got expected error');
    } else {
      await setInvoiceExpiry(args);

      deepEqual(args.ctx.calls, expected, 'Got expected Telegram calls');
    }

    return;
  });
});

test('An invoice message stays when its question is refused', async () => {
  const args = makeArgs({});

  // Telegram refuses the question
  args.ctx.reply = async () => {
    throw new Error('Refused');
  };

  await rejects(setInvoiceExpiry(args), new Error('Refused'), 'Refused');

  deepEqual(args.ctx.calls.deleted, 0, 'The invoice message is not removed');

  return;
});
