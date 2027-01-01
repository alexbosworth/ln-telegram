const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const test = require('node:test');

const {createInvoiceMessage} = require('./../../messages');
const {multilineRequest} = require('./../fixtures/encoded');
const {request} = require('./../fixtures/encoded');
const {zeroRequest} = require('./../fixtures/encoded');


const tests = [
  {
    args: {request},
    description: 'A created invoice message is mapped',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Set Memo', 'set-invoice-description')
        .text('Set Expiry', 'set-invoice-expiry')
        .text('🗑', 'cancel-invoice'),
      mode: 'MarkdownV2',
      text: [
        'Invoice: 0\\.00000001 “description” \\- valid for 1 day',
        `\`${request}\``,
      ].join('\n'),
    },
  },
  {
    args: {request, from: 'node-1'},
    description: 'A created invoice message shows the node it is from',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Node...', 'set-invoice-node')
        .text('More...', 'more-invoice-buttons')
        .text('🗑', 'cancel-invoice'),
      mode: 'MarkdownV2',
      text: [
        'Invoice: 0\\.00000001 “description” \\- valid for 1 day',
        `\`${request}\``,
        'node\\-1',
      ].join('\n'),
    },
  },
  {
    args: {request: multilineRequest},
    description: 'A memo with a line break is shown on one line',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Set Memo', 'set-invoice-description')
        .text('Set Expiry', 'set-invoice-expiry')
        .text('🗑', 'cancel-invoice'),
      mode: 'MarkdownV2',
      text: [
        'Invoice: 0\\.00000001 “first line second line” \\- valid for 1 day',
        `\`${multilineRequest}\``,
      ].join('\n'),
    },
  },
  {
    args: {request: zeroRequest},
    description: 'A created invoice message without an amount or memo is mapped',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Set Memo', 'set-invoice-description')
        .text('Set Expiry', 'set-invoice-expiry')
        .text('🗑', 'cancel-invoice'),
      mode: 'MarkdownV2',
      text: [
        'Invoice: 0\\.00000000 \\- valid for 1 day',
        `\`${zeroRequest}\``,
      ].join('\n'),
    },
  },
];

tests.forEach(({args, description, expected}) => {
  return test(description, (context, end) => {
    const res = createInvoiceMessage(args);

    deepEqual(res, expected, 'Got expected result');

    return end();
  });
});
