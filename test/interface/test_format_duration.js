const {deepEqual} = require('node:assert').strict;
const test = require('node:test');

const {formatDuration} = require('./../../interface');

const hourMs = 1000 * 60 * 60;

const tests = [
  {
    args: {ms: hourMs * 3},
    description: 'A whole number of hours is shown as hours',
    expected: {display: '3 hours'},
  },
  {
    args: {ms: hourMs},
    description: 'A single hour is not shown as a plural',
    expected: {display: '1 hour'},
  },
  {
    args: {ms: hourMs * 36},
    description: 'Hours that are not whole days are shown as hours',
    expected: {display: '36 hours'},
  },
  {
    args: {ms: hourMs * 24},
    description: 'A whole day of hours is shown as a day',
    expected: {display: '1 day'},
  },
  {
    args: {ms: hourMs * 24 * 30},
    description: 'Days that are not whole weeks are shown as days',
    expected: {display: '30 days'},
  },
  {
    args: {ms: hourMs * 24 * 14},
    description: 'Whole weeks of days are shown as weeks',
    expected: {display: '2 weeks'},
  },
  {
    args: {ms: hourMs * 24 * 365},
    description: 'A year is shown as days',
    expected: {display: '365 days'},
  },
  {
    args: {ms: hourMs / 2},
    description: 'A time shorter than an hour is shown as minutes',
    expected: {display: '30 minutes'},
  },
  {
    args: {ms: hourMs * 1.5},
    description: 'Hours with a part of an hour are shown as minutes',
    expected: {display: '90 minutes'},
  },
  {
    args: {ms: 1000 * 61},
    description: 'A part of a minute is rounded up to a minute',
    expected: {display: '2 minutes'},
  },
  {
    args: {ms: 0},
    description: 'No time at all is shown as no minutes',
    expected: {display: '0 minutes'},
  },
];

tests.forEach(({args, description, expected}) => {
  return test(description, (context, end) => {
    const res = formatDuration(args);

    deepEqual(res, expected, 'Got expected result');

    return end();
  });
});
