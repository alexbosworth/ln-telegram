const {deepEqual} = require('node:assert').strict;
const {rejects} = require('node:assert').strict;
const test = require('node:test');

const {handleBlocknotifyCommand} = require('./../../');

const afterSends = () => new Promise(resolve => setImmediate(resolve));
const tickMs = 20;

const failToSend = async () => {
  throw new Error('FailedToSend');
};

// The chain tip is at height 100
const request = ({url}, cbk) => {
  if (url.endsWith('/blocks/tip/hash')) {
    return cbk(null, {statusCode: 200}, 'hash');
  }

  return cbk(null, {statusCode: 200}, {height: 100});
};

const makeArgs = overrides => {
  const calls = {replies: []};

  const args = {
    calls,
    from: 1,
    id: 1,
    reply: async text => calls.replies.push(text),
    request: ({}, cbk) => cbk('err'),
  };

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return args;
};

const tests = [
  {
    args: makeArgs({from: undefined}),
    description: 'The id of the user sending the command is expected',
    error: [400, 'ExpectedFromUserIdToHandleBlockNotifyCommand'],
  },
  {
    args: makeArgs({reply: undefined}),
    description: 'A reply function is expected',
    error: [400, 'ExpectedReplyFunctionToHandleBlockNotifyCommand'],
  },
  {
    args: makeArgs({request: undefined}),
    description: 'A request function is expected',
    error: [400, 'ExpectedRequestFunctionToHandleBlocknotifyCmd'],
  },
  {
    args: makeArgs({from: 2}),
    description: 'Only the connected user can get block notifications',
    error: [401, 'CommandRequiresConnectCode'],
  },
  {
    args: makeArgs({request: ({}, cbk) => cbk('err')}),
    description: 'An error getting the chain tip is passed back',
    error: [
      503,
      'UnexpectedErrorGettingBlock',
      {err: [503, 'UnexpectedErrorGettingChainTipHash', {err: 'err'}]},
    ],
  },
];

tests.forEach(({args, description, error}) => {
  return test(description, async () => {
    await rejects(handleBlocknotifyCommand(args), error, 'Got expected error');

    return;
  });
});

const waiting = [
  {
    args: makeArgs({request}),
    description: 'The current height is posted while waiting for a block',
    expected: {replies: ['🤖 Waiting for next block. Chain height is now 100']},
  },
  {
    args: makeArgs({request, reply: failToSend}),
    description: 'A current height that fails to send is ignored',
    expected: {replies: []},
  },
];

waiting.forEach(({args, description, expected}) => {
  return test(description, async context => {
    // The chain tip is looked up on a timer
    context.mock.timers.enable({apis: ['setTimeout']});

    // The command does not finish until there is a later block
    handleBlocknotifyCommand(args, () => {});

    context.mock.timers.tick(tickMs);

    // A send that was not awaited fails after the height is posted
    await afterSends();

    deepEqual(args.calls, expected, 'Got expected result');

    return;
  });
});
