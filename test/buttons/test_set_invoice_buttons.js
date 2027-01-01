const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const {rejects} = require('node:assert').strict;
const test = require('node:test');

const {request} = require('./../fixtures/encoded');
const setInvoiceButtons = require('./../../buttons/set_invoice_buttons');

const entities = [{length: 267, offset: 34, type: 'code'}];
const key = Buffer.alloc(33, 2).toString('hex');
const otherKey = Buffer.alloc(33, 3).toString('hex');
const title = 'Invoice: 0.00000001 “description”';

const makeCtx = ({}) => {
  const calls = {answered: 0, edits: []};

  return {
    calls,
    answerCallbackQuery: async () => calls.answered++,
    editMessageText: async (text, options) => {
      return calls.edits.push({options, text: text.split('\n')});
    },
    update: {
      callback_query: {message: {entities, text: `${title}\n${request}`}},
    },
  };
};

const makeArgs = overrides => {
  const args = {
    ctx: makeCtx({}),
    is_more: true,
    nodes: [{from: 'node1', public_key: key}],
  };

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return args;
};

const tests = [
  {
    args: makeArgs({ctx: undefined}),
    description: 'A Telegram context is expected',
    error: [400, 'ExpectedTelegramContextToSetInvoiceButtons'],
  },
  {
    args: makeArgs({nodes: undefined}),
    description: 'An array of saved nodes is expected',
    error: [400, 'ExpectedArrayOfSavedNodesToSetInvoiceButtons'],
  },
  {
    args: makeArgs({}),
    description: 'Every button is shown when they fit on one row',
    expected: {
      answered: 1,
      edits: [{
        options: {
          entities,
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [title, request],
      }],
    },
  },
  {
    args: makeArgs({is_more: undefined}),
    description: 'A node list of an invoice that cannot move is hidden',
    expected: {
      answered: 1,
      edits: [{
        options: {
          entities,
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [title, request],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', public_key: key},
        {from: 'node2', public_key: otherKey},
      ],
    }),
    description: 'More buttons are shown under the buttons of the invoice',
    expected: {
      answered: 1,
      edits: [{
        options: {
          entities,
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Node...', 'set-invoice-node')
            .text('Less', 'less-invoice-buttons')
            .text('🗑', 'cancel-invoice')
            .row()
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry'),
        },
        text: [title, request],
      }],
    },
  },
  {
    args: makeArgs({
      is_more: undefined,
      nodes: [
        {from: 'node1', public_key: key},
        {from: 'node2', public_key: otherKey},
      ],
    }),
    description: 'The more buttons and a list of nodes are hidden again',
    expected: {
      answered: 1,
      edits: [{
        options: {
          entities,
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Node...', 'set-invoice-node')
            .text('More...', 'more-invoice-buttons')
            .text('🗑', 'cancel-invoice'),
        },
        text: [title, request],
      }],
    },
  },
];

tests.forEach(({args, description, error, expected}) => {
  return test(description, async () => {
    if (!!error) {
      await rejects(setInvoiceButtons(args), error, 'Got expected error');
    } else {
      await setInvoiceButtons(args);

      deepEqual(args.ctx.calls, expected, 'Got expected Telegram calls');
    }

    return;
  });
});
