const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const {rejects} = require('node:assert').strict;
const test = require('node:test');

const {getInfoResponse} = require('./../fixtures');
const moveTradeNode = require('./../../buttons/move_trade_node');
const {request} = require('./../fixtures/encoded');
const {swapTrade} = require('./../fixtures/encoded');
const {trade} = require('./../fixtures/encoded');
const {tradeWithoutId} = require('./../fixtures/encoded');

const actions = {
  parse_mode: 'Markdown',
  reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
};
const anchor = 'anchor-trade-secret:AAZzZWNyZXQBC2Rlc2NyaXB0aW9u';
const getInfoRes = () => JSON.parse(JSON.stringify(getInfoResponse));
const key = Buffer.alloc(33, 2).toString('hex');
const otherKey = Buffer.alloc(33, 3).toString('hex');
const title = 'Trade-Secret: 0.00000001 “description” expires 1/1/2026';

const afterSends = () => new Promise(resolve => setImmediate(resolve));
const retryMs = 1000;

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

const makeCtx = ({answerErr, deleteErr, text}) => {
  const calls = {answered: 0, deleted: 0, replies: []};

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
    reply: async (text, options) => {
      return calls.replies.push({options, text: text.split('\n')});
    },
    update: {
      callback_query: {
        data: 'switch-trade-to-0303030303030303030303030303030303030303030303',
        message: {text},
      },
    },
  };
};

const makeInvoice = overrides => {
  const invoice = {
    add_index: '1',
    amt_paid_msat: '0',
    amt_paid_sat: '0',
    cltv_expiry: '18',
    creation_date: '1',
    description_hash: Buffer.alloc(0),
    // The trade expires in 2100 so that it can be created again
    expiry: '4102444799',
    features: {},
    htlcs: [],
    is_keysend: false,
    memo: anchor,
    payment_addr: Buffer.alloc(32),
    payment_request: request,
    private: false,
    r_hash: Buffer.alloc(32),
    r_preimage: Buffer.alloc(32),
    settle_date: '0',
    settle_index: '0',
    settled: false,
    state: 'OPEN',
    value: '1',
    value_msat: '1000',
  };

  Object.keys(overrides).forEach(k => invoice[k] = overrides[k]);

  return invoice;
};

// The node has the trade until the trade is canceled
const makeLnd = args => {
  const {cancelErr, createErr, infoErr, invoice, isCancelLost} = args;
  const {isRecheckFlaky, isSlow, lookupErr, recheckErr, statusErr} = args;

  const calls = {created: 0, lookups: 0};
  let state = 'OPEN';

  return {
    calls,
    default: {
      addInvoice: ({}, cbk) => {
        if (!!createErr) {
          return cbk(createErr);
        }

        calls.created++;

        return cbk(null, {
          payment_addr: Buffer.alloc(32),
          payment_request: request,
        });
      },
      getInfo: ({}, cbk) => {
        if (!!infoErr) {
          return cbk(infoErr);
        }

        return cbk(null, getInfoRes());
      },
      lookupInvoice: ({}, cbk) => {
        const lookup = calls.lookups++;

        // A slow node answers after other pushes have started
        if (!!isSlow && !lookup) {
          return setImmediate(() => cbk(null, makeInvoice({state})));
        }

        if (!!lookupErr) {
          return cbk(lookupErr);
        }

        // The status of the trade is looked up after the trade is found
        if (!!statusErr && !!lookup) {
          return cbk(statusErr);
        }

        // A trade that cannot be canceled is looked up a third time
        if (!!recheckErr && lookup > 1) {
          return cbk(recheckErr);
        }

        // The third lookup fails and the lookup after it works
        if (!!isRecheckFlaky && lookup === 2) {
          return cbk('err');
        }

        return cbk(null, invoice || makeInvoice({state}));
      },
    },
    invoices: {
      cancelInvoice: ({}, cbk) => {
        // The trade is canceled but the node does not answer in time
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

const makeArgs = overrides => {
  const args = {
    ctx: makeCtx({text: `${title}\n${trade}`}),
    nodes: [
      {from: 'node1', lnd: makeLnd({}), public_key: key},
      {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
    ],
  };

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return args;
};

const tests = [
  {
    args: makeArgs({ctx: undefined}),
    description: 'A Telegram context is expected',
    error: [400, 'ExpectedTelegramContextToMoveTradeSecret'],
  },
  {
    args: makeArgs({nodes: undefined}),
    description: 'An array of nodes is expected',
    error: [400, 'ExpectedArrayOfNodesToMoveTradeSecret'],
  },
  {
    args: makeArgs({}),
    created: [0, 1],
    description: 'The trade is moved to the selected node',
    expected: {answered: 1, deleted: 1, replies: []},
  },
  {
    args: makeArgs({ctx: makeCtx({text: ''})}),
    description: 'A trade title is expected on the trade message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedTradeTitleToMoveTradeNode`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: title})}),
    description: 'An encoded trade is expected on the trade message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedEncodedTradeToMoveTradeNode`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: `${title}\ntrade`})}),
    description: 'A valid trade is expected on the trade message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedValidTradeToMoveTradeNode`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: `${title}\n${swapTrade}`})}),
    description: 'An open trade is expected on the trade message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedOpenTradeToMoveTradeNode`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({text: `${title}\n${tradeWithoutId}`})}),
    description: 'A trade id is expected on the trade message',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedTradeIdToMoveTradeNode`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{from: 'node1', lnd: makeLnd({}), public_key: key}],
    }),
    description: 'The selected node is expected to be a known node',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedKnownDestinationNodeToMoveTradeTo`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({invoice: makeInvoice({memo: 'memo'})}),
          public_key: key,
        },
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    description: 'A failure to get the trade details is posted',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: ['⚠️ Unexpected error `ExpectedAnchoredTradeData`. Try again?'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({lookupErr: 'err'}), public_key: key},
        {
          from: 'node2',
          lnd: makeLnd({lookupErr: 'err'}),
          public_key: otherKey,
        },
      ],
    }),
    description: 'A trade that is not found on a node cannot be moved',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `FailedToFindRelatedAnchoredTradeToMove`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({cancelErr: 'err'}), public_key: key},
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    description: 'A failure to cancel the trade on its node is posted',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `UnexpectedErrorCancelingHodlInvoice`. Try again?',
        ],
      }],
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
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    description: 'An unconfirmed cancel moves the trade with a warning',
    created: [0, 1],
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ The trade was moved, but its original may still be for sale. Cancel the original from its message.',
        ],
      }],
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
        {
          from: 'node2',
          lnd: makeLnd({createErr: 'err'}),
          public_key: otherKey,
        },
      ],
    }),
    created: [0, 0],
    description: 'An unconfirmed cancel that cannot be moved is not put back',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: ['⚠️ Unexpected error `AddInvoiceError`. Try again?'],
      }],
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
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    created: [0, 1],
    description: 'A retried lookup after a cancel moves the trade',
    expected: {answered: 1, deleted: 1, replies: []},
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({isCancelLost: true}), public_key: key},
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    created: [0, 1],
    description: 'A trade is moved when its cancel works but returns an error',
    expected: {answered: 1, deleted: 1, replies: []},
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({}), public_key: key},
        {
          from: 'node2',
          lnd: makeLnd({infoErr: 'err'}),
          public_key: otherKey,
        },
      ],
    }),
    created: [0, 0],
    description: 'A trade is kept when its new node cannot be reached',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `FailedToReachNodeToMoveTradeTo`. Try again?',
        ],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({}), public_key: key},
        {
          from: 'node2',
          lnd: makeLnd({createErr: 'err'}),
          public_key: otherKey,
        },
      ],
    }),
    created: [1, 0],
    description: 'A trade that cannot be created on its new node is put back',
    expected: {
      answered: 1,
      deleted: 1,
      replies: [{
        options: actions,
        text: ['⚠️ Unexpected error `AddInvoiceError`. Try again?'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({createErr: 'err'}), public_key: key},
        {
          from: 'node2',
          lnd: makeLnd({createErr: 'err'}),
          public_key: otherKey,
        },
      ],
    }),
    created: [0, 0],
    description: 'A trade that cannot be put back is reported as gone',
    expected: {
      answered: 1,
      deleted: 1,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `AddInvoiceError`. The trade is no longer for sale.',
        ],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({invoice: makeInvoice({expiry: '1'})}),
          public_key: key,
        },
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    description: 'An expired trade cannot be moved',
    expected: {
      answered: 1,
      deleted: 1,
      replies: [{
        options: actions,
        text: [
          '⚠️ Unexpected error `ExpectedLaterExpiresAtDateToCreateTrade`. The trade is no longer for sale.',
        ],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {from: 'node1', lnd: makeLnd({statusErr: 'err'}), public_key: key},
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    created: [0, 0],
    description: 'A failure to get the status of the trade is posted',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: ['⚠️ Unexpected error `UnexpectedLookupInvoiceErr`. Try again?'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({invoice: makeInvoice({state: 'CANCELED'})}),
          public_key: key,
        },
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    created: [0, 0],
    description: 'A trade that was already moved is not moved again',
    expected: {
      answered: 1,
      deleted: 1,
      replies: [{
        options: actions,
        text: ['⚠️ This trade was already moved or canceled.'],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({deleteErr: 'err', text: `${title}\n${trade}`}),
    }),
    created: [0, 1],
    description: 'A trade is moved when its message cannot be removed',
    expected: {answered: 1, deleted: 0, replies: []},
  },
  {
    args: makeArgs({
      ctx: makeCtx({answerErr: 'err', text: `${title}\n${trade}`}),
    }),
    created: [0, 1],
    description: 'A trade is moved when the button push cannot be answered',
    expected: {answered: 0, deleted: 1, replies: []},
  },
  {
    args: makeArgs({
      ctx: makeCtx({deleteErr: 'err', text: `${title}\n${trade}`}),
      nodes: [
        {from: 'node1', lnd: makeLnd({}), public_key: key},
        {
          from: 'node2',
          lnd: makeLnd({createErr: 'err'}),
          public_key: otherKey,
        },
      ],
    }),
    created: [1, 0],
    description: 'A trade is put back when its message cannot be removed',
    expected: {
      answered: 1,
      deleted: 0,
      replies: [{
        options: actions,
        text: ['⚠️ Unexpected error `AddInvoiceError`. Try again?'],
      }],
    },
  },
];

tests.forEach(({args, created, description, error, expected}) => {
  return test(description, async context => {
    if (!!error) {
      await rejects(moveTradeNode(args), error, 'Got expected error');
    } else {
      await finish(context, () => moveTradeNode(args));

      deepEqual(args.ctx.calls, expected, 'Got expected Telegram calls');
    }

    // Check which nodes the trade was created on, when that is expected
    if (!!created) {
      const got = args.nodes.map(n => n.lnd.calls.created);

      deepEqual(got, created, 'Got expected created trades');
    }

    return;
  });
});

test('A second push of a move button does not move again', async () => {
  const {nodes} = makeArgs({});

  // The message could not be removed, so its button can be pushed again
  const first = makeCtx({deleteErr: 'err', text: `${title}\n${trade}`});
  const second = makeCtx({text: `${title}\n${trade}`});

  await moveTradeNode({nodes, ctx: first});
  await moveTradeNode({nodes, ctx: second});

  const got = nodes.map(n => n.lnd.calls.created);

  deepEqual(got, [0, 1], 'The trade is on one node');
  deepEqual(first.calls, {answered: 1, deleted: 0, replies: []}, 'Moved');
  deepEqual(
    second.calls,
    {
      answered: 1,
      deleted: 1,
      replies: [{
        options: actions,
        text: ['⚠️ This trade was already moved or canceled.'],
      }],
    },
    'The second push is reported as already moved'
  );

  return;
});

test('Pushes that overlap move the trade once', async () => {
  const nodes = [
    {from: 'node1', lnd: makeLnd({isSlow: true}), public_key: key},
    {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
  ];

  const first = makeCtx({text: `${title}\n${trade}`});
  const second = makeCtx({text: `${title}\n${trade}`});
  const third = makeCtx({text: `${title}\n${trade}`});

  await Promise.all([
    moveTradeNode({nodes, ctx: first}),
    moveTradeNode({nodes, ctx: second}),
  ]);

  // The trade can be acted on again when the pushes are finished
  await moveTradeNode({nodes, ctx: third});

  const got = nodes.map(n => n.lnd.calls.created);

  deepEqual(got, [0, 1], 'The trade is created once');
  deepEqual(first.calls.deleted, 1, 'The first push moves the trade');
  deepEqual(
    second.calls,
    {answered: 1, deleted: 0, replies: []},
    'The overlapping push changes nothing'
  );
  deepEqual(
    third.calls.replies.map(n => n.text),
    [['⚠️ This trade was already moved or canceled.']],
    'A later push is reported as already moved'
  );

  return;
});
