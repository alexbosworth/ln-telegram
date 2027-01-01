const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const {rejects} = require('node:assert').strict;
const test = require('node:test');

const moveInvoiceNode = require('./../../buttons/move_invoice_node');
const {key} = require('./../fixtures/encoded');
const {otherRequest} = require('./../fixtures/encoded');
const {request} = require('./../fixtures/encoded');

const actions = {
  parse_mode: 'Markdown',
  reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
};
const id = Buffer.alloc(32).toString('hex');
const otherId = Buffer.alloc(32, 1).toString('hex');
const otherKey = Buffer.alloc(33, 3).toString('hex');
const title = 'Invoice: 0.00000001 “description”';

const afterSends = () => new Promise(resolve => setImmediate(resolve));
const retryMs = 1000;
const stillOpen = '⚠️ The replacement invoice could not be canceled and can still be paid. Cancel it from its message.';

// Make a move and wait for it, skipping the delays between lookup retries
const finish = async (context, move) => {
  const done = () => context.mock.timers.reset();
  let isMoving = true;

  context.mock.timers.enable({apis: ['setTimeout']});

  const moved = move();

  moved.then(() => isMoving = false, () => isMoving = false);

  while (isMoving) {
    await afterSends();

    context.mock.timers.tick(retryMs);
  }

  done();

  return await moved;
};

// The replies are the messages that the bot has posted and not removed
const makeCtx = ({answerErr, deleteErr, postErr, text}) => {
  const calls = {answered: 0, deleted: 0, replies: []};
  const posted = [];
  let sent = 0;

  return {
    calls,
    answerCallbackQuery: async () => {
      if (!!answerErr) {
        throw new Error(answerErr);
      }

      return calls.answered++;
    },
    deleteMessage: async () => {
      if (!!deleteErr) {
        throw new Error(deleteErr);
      }

      return calls.deleted++;
    },
    api: {
      deleteMessage: async (chat, id) => {
        const index = posted.indexOf(id);

        calls.replies.splice(index, 1);
        posted.splice(index, 1);

        return;
      },
    },
    reply: async (text, options) => {
      // Posting an invoice fails
      if (!!postErr && text.startsWith('Invoice')) {
        throw new Error(postErr);
      }

      calls.replies.push({options, text: text.split('\n')});
      posted.push(++sent);

      return {chat: {id: 1}, message_id: sent};
    },
    update: {
      callback_query: {
        data: 'switch-invoice-to-0303030303030303030303030303030303030303030303',
        message: {text},
      },
    },
  };
};

const makeInvoice = ({state}) => {
  const isSettled = state === 'SETTLED';

  return {
    add_index: '1',
    amt_paid_msat: !!isSettled ? '1000' : '0',
    amt_paid_sat: !!isSettled ? '1' : '0',
    cltv_expiry: '18',
    creation_date: '1',
    description_hash: Buffer.alloc(0),
    expiry: '1',
    features: {},
    htlcs: [],
    is_keysend: false,
    memo: 'description',
    payment_addr: Buffer.alloc(32),
    payment_request: request,
    private: true,
    r_hash: Buffer.alloc(32),
    r_preimage: Buffer.alloc(32),
    settle_date: !!isSettled ? '1' : '0',
    settle_index: !!isSettled ? '1' : '0',
    settled: !!isSettled,
    state,
    value: '1',
    value_msat: '1000',
  };
};

// The node records the invoices it cancels and how many invoices it creates
const makeLnd = args => {
  const {addErr, cancelErr, isCancelLost, isSlow, lookupErr} = args;
  const {isRecheckFlaky, newRequest, paidOnCancel} = args;
  const {recheckErr, settled, settling} = args;

  const calls = {canceled: [], created: 0};
  const expiries = [];
  let lookups = 0;
  let state = !!settled ? 'SETTLED' : 'OPEN';

  // LND is still settling the payment of the invoice
  if (!!settling) {
    state = 'PENDING_SETTLE';
  }

  return {
    calls,
    expiries,
    default: {
      addInvoice: ({expiry}, cbk) => {
        calls.created++;
        expiries.push(expiry);

        if (!!addErr) {
          return cbk(addErr);
        }

        return cbk(null, {
          payment_addr: Buffer.alloc(32),
          payment_request: newRequest || request,
        });
      },
      lookupInvoice: ({}, cbk) => {
        const lookup = lookups++;

        // A slow node answers after other pushes have started
        if (!!isSlow && !lookup) {
          return setImmediate(() => cbk(null, makeInvoice({state})));
        }

        if (!!lookupErr) {
          return cbk(lookupErr);
        }

        // An invoice that cannot be canceled is looked up a second time
        if (!!recheckErr && !!lookup) {
          return cbk(recheckErr);
        }

        // The second lookup fails and the lookup after it works
        if (!!isRecheckFlaky && lookup === 1) {
          return cbk('err');
        }

        return cbk(null, makeInvoice({state}));
      },
    },
    invoices: {
      cancelInvoice: ({payment_hash}, cbk) => {
        calls.canceled.push(payment_hash.toString('hex'));

        // The invoice is paid before it can be canceled
        if (!!paidOnCancel) {
          state = 'SETTLED';
        }

        // The invoice is canceled but the node does not answer in time
        if (!!isCancelLost) {
          state = 'CANCELED';

          return cbk('err');
        }

        if (!!cancelErr) {
          return cbk(cancelErr);
        }

        state = 'CANCELED';

        return cbk();
      },
    },
  };
};

// The node that an invoice is moved to makes an invoice with its own id
const makeOther = overrides => {
  const args = {newRequest: otherRequest};

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return {from: 'node2', lnd: makeLnd(args), public_key: otherKey};
};

// The invoice was created on node1 and is moved to node2
const makeArgs = overrides => {
  const args = {
    ctx: makeCtx({text: `${title}\n${request}`}),
    nodes: [
      {from: 'node1', lnd: makeLnd({}), public_key: key},
      makeOther({}),
    ],
  };

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return args;
};

const tests = [
  {
    args: makeArgs({ctx: undefined}),
    description: 'A Telegram context is expected',
    error: [400, 'ExpectedTelegramContextToMoveInvoiceNode'],
  },
  {
    args: makeArgs({nodes: undefined}),
    description: 'An array of nodes is expected',
    error: [400, 'ExpectedArrayOfNodesToMoveInvoiceNode'],
  },
  {
    args: makeArgs({}),
    description: 'The invoice is canceled and created again on the new node',
    expected: {
      ctx: {
        answered: 1,
        deleted: 1,
        replies: [{
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [
            'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
            `\`${otherRequest}\``,
            'node2',
          ],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: title})}),
    description: 'A payment request is expected on the invoice message',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: [
            '⚠️ Could not move the invoice. Try again?',
          ],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      nodes: [{from: 'node1', lnd: makeLnd({}), public_key: key}],
    }),
    description: 'The selected node is expected to be a known node',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: [
            '⚠️ The node to move this invoice to is not connected.',
          ],
        }],
      },
      nodes: [{canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: `${title}\nrequest`})}),
    description: 'A valid payment request is expected on the invoice message',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: [
            '⚠️ Could not move the invoice. Try again?',
          ],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      nodes: [makeOther({})],
    }),
    description: 'The invoice is expected to be from a known node',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: [
            '⚠️ The node that made this invoice is not connected, so it cannot be moved.',
          ],
        }],
      },
      nodes: [{canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({cancelErr: 'err'}), public_key: key},
        makeOther({}),
      ],
    }),
    description: 'The replacement is removed when a cancel fails',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: [
            '⚠️ Could not move the invoice. Try again?',
          ],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [otherId], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({cancelErr: 'err'}), public_key: key},
        makeOther({cancelErr: 'err'}),
      ],
    }),
    description: 'A replacement that cannot be canceled keeps its message',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [
          {
            options: {
              parse_mode: 'MarkdownV2',
              reply_markup: new InlineKeyboard()
                .text('Set Amount', 'set-invoice-tokens')
                .text('Node...', 'set-invoice-node')
                .text('More...', 'more-invoice-buttons')
                .text('🗑', 'cancel-invoice'),
            },
            text: [
              'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
              `\`${otherRequest}\``,
              'node2',
            ],
          },
          {
            options: actions,
            text: ['⚠️ Could not move the invoice. Try again?'],
          },
          {options: actions, text: [stillOpen]},
        ],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [otherId], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: {details: 'invoice already settled'},
            settled: true,
          }),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'A paid invoice is not moved',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: ['⚠️ _Invoice already paid, so it cannot be changed._'],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({settling: true}),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'An invoice that is settling is not moved',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: ['⚠️ _Invoice already paid, so it cannot be changed._'],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: {details: 'invoice already settled'},
            paidOnCancel: true,
          }),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'An invoice that is paid during the move is not moved',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: ['⚠️ _Invoice already paid, so it cannot be changed._'],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [otherId], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({cancelErr: 'err', recheckErr: 'err'}),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'An unconfirmed cancel is replaced with a warning',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [
          {
            options: {
              parse_mode: 'MarkdownV2',
              reply_markup: new InlineKeyboard()
                .text('Set Amount', 'set-invoice-tokens')
                .text('Node...', 'set-invoice-node')
                .text('More...', 'more-invoice-buttons')
                .text('🗑', 'cancel-invoice'),
            },
            text: [
              'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
              `\`${otherRequest}\``,
              'node2',
            ],
          },
          {
            options: actions,
            text: [
              '⚠️ Share the new invoice. The original may still be payable: cancel it from its message.',
            ],
          },
        ],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({isCancelLost: true}),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'An invoice is moved when its cancel only looks failed',
    expected: {
      ctx: {
        answered: 1,
        deleted: 1,
        replies: [{
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [
            'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
            `\`${otherRequest}\``,
            'node2',
          ],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({isCancelLost: true, isRecheckFlaky: true}),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'A retried lookup after a cancel moves the invoice',
    expected: {
      ctx: {
        answered: 1,
        deleted: 1,
        replies: [{
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [
            'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
            `\`${otherRequest}\``,
            'node2',
          ],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({}), public_key: key},
        makeOther({addErr: 'err'}),
      ],
    }),
    description: 'An invoice is kept when the new node cannot create it',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: ['⚠️ *Failed to create invoice: AddInvoiceError*'],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({lookupErr: 'err'}), public_key: key},
        makeOther({}),
      ],
    }),
    description: 'An invoice that cannot be looked up is not moved',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: ['⚠️ Could not move the invoice. Try again?'],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({lookupErr: {details: 'unable to locate invoice'}}),
          public_key: key,
        },
        makeOther({}),
      ],
    }),
    description: 'An invoice that the node no longer has is not moved',
    expected: {
      ctx: {
        answered: 1,
        deleted: 1,
        replies: [{
          options: actions,
          text: ['⚠️ This invoice was already moved or canceled.'],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [], created: 0}],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({deleteErr: 'err', text: `${title}\n${request}`}),
    }),
    description: 'An invoice is moved when its message cannot be removed',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [
            'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
            `\`${otherRequest}\``,
            'node2',
          ],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({answerErr: 'err', text: `${title}\n${request}`}),
    }),
    description: 'An invoice is moved when the button push cannot be answered',
    expected: {
      ctx: {
        answered: 0,
        deleted: 1,
        replies: [{
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [
            'Invoice: 0\\.00000001 “description” \\- valid for 1 hour',
            `\`${otherRequest}\``,
            'node2',
          ],
        }],
      },
      nodes: [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({postErr: 'err', text: `${title}\n${request}`}),
    }),
    description: 'An invoice is kept when its replacement cannot be posted',
    expected: {
      ctx: {
        answered: 1,
        deleted: 0,
        replies: [{
          options: actions,
          text: ['⚠️ Could not move the invoice. Try again?'],
        }],
      },
      nodes: [{canceled: [], created: 0}, {canceled: [otherId], created: 1}],
    },
  },
];

tests.forEach(({args, description, error, expected}) => {
  return test(description, async context => {
    if (!!error) {
      await rejects(moveInvoiceNode(args), error, 'Got expected error');
    } else {
      await finish(context, () => moveInvoiceNode(args));

      const res = {
        ctx: args.ctx.calls,
        nodes: args.nodes.map(({lnd}) => lnd.calls),
      };

      deepEqual(res, expected, 'Got expected result');
    }

    return;
  });
});

test('A second push of a move button does not move again', async () => {
  const {nodes} = makeArgs({});

  // The message could not be removed, so its button can be pushed again
  const first = makeCtx({deleteErr: 'err', text: `${title}\n${request}`});
  const second = makeCtx({text: `${title}\n${request}`});

  await moveInvoiceNode({nodes, ctx: first});
  await moveInvoiceNode({nodes, ctx: second});

  const got = nodes.map(({lnd}) => lnd.calls);

  deepEqual(
    got,
    [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    'The invoice is canceled once and created once'
  );
  deepEqual(
    second.calls,
    {
      answered: 1,
      deleted: 1,
      replies: [{
        options: actions,
        text: ['⚠️ This invoice was already moved or canceled.'],
      }],
    },
    'The second push is reported as already moved'
  );

  return;
});

test('Pushes that overlap move the invoice once', async () => {
  const nodes = [
    {from: 'node1', lnd: makeLnd({isSlow: true}), public_key: key},
    makeOther({}),
  ];

  const first = makeCtx({text: `${title}\n${request}`});
  const second = makeCtx({text: `${title}\n${request}`});
  const third = makeCtx({text: `${title}\n${request}`});

  await Promise.all([
    moveInvoiceNode({nodes, ctx: first}),
    moveInvoiceNode({nodes, ctx: second}),
  ]);

  // The invoice can be acted on again when the pushes are finished
  await moveInvoiceNode({nodes, ctx: third});

  const got = nodes.map(({lnd}) => lnd.calls);

  deepEqual(
    got,
    [{canceled: [id], created: 0}, {canceled: [], created: 1}],
    'The invoice is canceled once and created once'
  );
  deepEqual(first.calls.deleted, 1, 'The first push moves the invoice');
  deepEqual(
    second.calls,
    {answered: 1, deleted: 0, replies: []},
    'The overlapping push changes nothing'
  );
  deepEqual(
    third.calls.replies.map(n => n.text),
    [['⚠️ This invoice was already moved or canceled.']],
    'A later push is reported as already moved'
  );

  return;
});

test('A moved invoice is valid for as long as its original', async () => {
  const {ctx, nodes} = makeArgs({});

  await moveInvoiceNode({ctx, nodes});

  const [, {lnd}] = nodes;

  // The original invoice was made to be valid for a day
  deepEqual(lnd.expiries, [86400], 'Got expected expiry seconds');

  return;
});
