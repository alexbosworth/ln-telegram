const {deepEqual} = require('node:assert').strict;
const test = require('node:test');

const {attemptSend} = require('./../../interface');

const tests = [
  {
    args: {send: async () => 'sent'},
    description: 'The result of sending is returned',
    expected: 'sent',
  },
  {
    args: {send: () => 'sent'},
    description: 'A send that is not a promise is returned',
    expected: 'sent',
  },
  {
    args: {
      send: async () => {
        throw new Error('FailedToSend');
      },
    },
    description: 'A send that is rejected is ignored',
    expected: undefined,
  },
  {
    args: {
      send: () => {
        throw new Error('FailedToSend');
      },
    },
    description: 'A send that throws is ignored',
    expected: undefined,
  },
];

tests.forEach(({args, description, expected}) => {
  return test(description, async () => {
    deepEqual(await attemptSend(args), expected, 'Got expected result');

    return;
  });
});
