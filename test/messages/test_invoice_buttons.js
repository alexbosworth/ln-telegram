const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const test = require('node:test');

const {invoiceButtons} = require('./../../messages');

const key = Buffer.alloc(33, 2).toString('hex');
const otherKey = Buffer.alloc(33, 3).toString('hex');

const nodes = [
  {from: 'node1', public_key: key},
  {from: 'node2', public_key: otherKey},
];

const tests = [
  {
    args: {},
    description: 'Every button is on one row when there are four of them',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Set Memo', 'set-invoice-description')
        .text('Set Expiry', 'set-invoice-expiry')
        .text('🗑', 'cancel-invoice'),
    },
  },
  {
    args: {is_movable: true},
    description: 'A fifth button puts the memo and expiry under a more button',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Node...', 'set-invoice-node')
        .text('More...', 'more-invoice-buttons')
        .text('🗑', 'cancel-invoice'),
    },
  },
  {
    args: {is_more: true},
    description: 'There are no more buttons to show when every button fits',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Set Memo', 'set-invoice-description')
        .text('Set Expiry', 'set-invoice-expiry')
        .text('🗑', 'cancel-invoice'),
    },
  },
  {
    args: {is_more: true, is_movable: true},
    description: 'More buttons are a second row and the first row stays',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Node...', 'set-invoice-node')
        .text('Less', 'less-invoice-buttons')
        .text('🗑', 'cancel-invoice')
        .row()
        .text('Set Memo', 'set-invoice-description')
        .text('Set Expiry', 'set-invoice-expiry'),
    },
  },
  {
    args: {nodes},
    description: 'Listed nodes have a row each and the node button hides them',
    expected: {
      markup: new InlineKeyboard()
        .text('Set Amount', 'set-invoice-tokens')
        .text('Node...', 'less-invoice-buttons')
        .text('More...', 'more-invoice-buttons')
        .text('🗑', 'cancel-invoice')
        .row()
        .text(
          'Node: node1',
          'switch-invoice-to-0202020202020202020202020202020202020202020202'
        )
        .row()
        .text(
          'Node: node2',
          'switch-invoice-to-0303030303030303030303030303030303030303030303'
        ),
    },
  },
];

tests.forEach(({args, description, expected}) => {
  return test(description, (context, end) => {
    const res = invoiceButtons(args);

    deepEqual(res, expected, 'Got expected result');

    return end();
  });
});
