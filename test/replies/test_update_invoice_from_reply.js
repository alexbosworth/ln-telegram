const {deepEqual} = require('node:assert').strict;
const {InlineKeyboard} = require('grammy');
const {rejects} = require('node:assert').strict;
const test = require('node:test');

const {getInfoResponse} = require('./../fixtures');
const method = require('./../../replies/update_invoice_from_reply');
const {key} = require('./../fixtures/encoded');
const {otherRequest} = require('./../fixtures/encoded');
const {request} = require('./../fixtures/encoded');

const getInfoRes = () => JSON.parse(JSON.stringify(getInfoResponse));
const id = Buffer.alloc(32).toString('hex');
const join = lines => lines.join('\n');
const notUnderstood = '⚠️ Expiry not understood, so this invoice was not changed. Try hours, days or weeks, like 12h, 30d or 2w.';
const notUpdated = '⚠️ Could not update the invoice, so it was not changed. Try again?';
const otherId = Buffer.alloc(32, 1).toString('hex');
const otherKey = Buffer.alloc(33, 2).toString('hex');
const otherTitle = 'Invoice: 0\\.00000001 “description” \\- valid for 1 hour';
const postedTitle = 'Invoice: 0\\.00000001 “description” \\- valid for 1 day';
const rates = {eur: {value: 50000}, usd: {value: 100000}};
const stillOpen = '⚠️ The replacement invoice could not be canceled and can still be paid. Cancel it from its message.';
const tooLong = '⚠️ An invoice can be valid for at most a year, so this invoice was not changed.';
const unconfirmed = '⚠️ Share the new invoice. The original may still be payable: cancel it from its message.';

const makeApi = ({err}) => {
  const deleted = [];

  return {
    deleted,
    deleteMessage: async (chat, id) => {
      deleted.push({chat, id});

      if (!!err) {
        throw new Error(err);
      }

      return;
    },
  };
};

// The answer is message 4, a reply to the question in message 3. The first
// invoice posts fail when there are post errors, and posts are messages 5 on
const makeCtx = args => {
  const {answer, attachment, deleteErr, postErrs, question, replyErr} = args;

  const deleted = [];
  const failed = [];
  const replies = [];

  const message = {
    chat: {id: 1},
    from: {id: 1},
    message_id: 4,
    reply_to_message: {
      chat: {id: 1},
      message_id: 3,
      text: join([
        'Invoice: 0.00000001 “description”',
        request,
        '',
        question || 'What is this invoice for?',
      ]),
    },
  };

  if (!!attachment) {
    message[attachment] = attachment === 'photo' ?
      [{file_id: 'file'}] : {file_id: 'file'};
  } else {
    message.text = answer || 'new description';
  }

  return {
    deleted,
    message,
    replies,
    deleteMessage: async () => {
      deleted.push({chat: message.chat.id, id: message.message_id});

      if (!!deleteErr) {
        throw new Error(deleteErr);
      }

      return;
    },
    reply: async (text, options) => {
      replies.push({options, text: text.split('\n')});

      if (!!replyErr) {
        throw new Error(replyErr);
      }

      if (text.startsWith('Invoice') && failed.length < (postErrs || 0)) {
        throw new Error(failed.push(text));
      }

      return {chat: {id: 1}, message_id: message.message_id + replies.length};
    },
    update: {message},
  };
};

// Every invoice the node creates comes back as the 1 sat “description” request
// that is valid for a day, unless the node makes another request. A recheck
// is what the lookups after the first one find
const makeLnd = args => {
  const {addErr, cancelErr, cancelErrs, lookupErr, newRequest} = args;
  const {recheck} = args;

  const canceled = [];
  const created = [];
  const lookups = [];

  return {
    canceled,
    created,
    default: {
      addInvoice: ({expiry, memo, value_msat}, cbk) => {
        created.push({expiry, memo, value_msat});

        if (!!addErr) {
          return cbk(addErr);
        }

        return cbk(null, {
          payment_addr: Buffer.alloc(32),
          payment_request: newRequest || request,
        });
      },
      getInfo: ({}, cbk) => cbk(null, getInfoRes()),
      lookupInvoice: ({}, cbk) => {
        lookups.push(true);

        // The first lookup is the check that the invoice is open, and the
        // second is made by the node when it creates an invoice
        const [,, isRecheck] = lookups;

        const found = !!isRecheck && !!recheck ? recheck : args;

        const {settled, state} = found;

        if (!!lookupErr || !!found.err) {
          return cbk(lookupErr || found.err);
        }

        return cbk(null, {
          add_index: '1',
          amt_paid_msat: !!settled ? '1000' : '0',
          amt_paid_sat: !!settled ? '1' : '0',
          cltv_expiry: '18',
          creation_date: '1',
          description_hash: Buffer.alloc(0),
          expiry: '1',
          fallback_addr: '',
          features: {},
          htlcs: [],
          is_keysend: false,
          memo: 'description',
          payment_addr: Buffer.alloc(32),
          payment_request: request,
          private: true,
          r_hash: Buffer.alloc(32),
          r_preimage: Buffer.alloc(32),
          settle_date: !!settled ? '1' : '0',
          settle_index: !!settled ? '1' : '0',
          settled: !!settled,
          state: state || (!!settled ? 'SETTLED' : 'OPEN'),
          value: '1',
          value_msat: '1000',
        });
      },
    },
    invoices: {
      cancelInvoice: ({payment_hash}, cbk) => {
        canceled.push(payment_hash.toString('hex'));

        // Only the first cancels fail when there is a number of them to fail
        if (!!cancelErr && !(canceled.length > cancelErrs)) {
          return cbk(cancelErr);
        }

        return cbk();
      },
    },
  };
};

const makeArgs = overrides => {
  const args = {
    api: makeApi({}),
    ctx: makeCtx({}),
    id: 1,
    nodes: [{from: 'node1', lnd: makeLnd({}), public_key: key}],
    request: ({}, cbk) => cbk(null, {statusCode: 200}, {rates}),
  };

  Object.keys(overrides).forEach(k => args[k] = overrides[k]);

  return args;
};

const tests = [
  {
    args: makeArgs({api: undefined}),
    description: 'A Telegram API object is expected',
    error: [400, 'ExpectedTelegramApiToUpdateInvoice'],
  },
  {
    args: makeArgs({ctx: undefined}),
    description: 'A Telegram context is expected',
    error: [400, 'ExpectedTelegramContextToUpdateInvoice'],
  },
  {
    args: makeArgs({id: undefined}),
    description: 'A connected user id is expected',
    error: [400, 'ExpectedConnectedUserIdToUpdateInvoice'],
  },
  {
    args: makeArgs({nodes: undefined}),
    description: 'An array of nodes is expected',
    error: [400, 'ExpectedArrayOfNodesToUpdateInvoice'],
  },
  {
    args: makeArgs({request: undefined}),
    description: 'A request function is expected',
    error: [400, 'ExpectedRequestFunctionToUpdateInvoice'],
  },
  {
    args: makeArgs({id: 2}),
    description: 'Only the connected user can update an invoice',
    error: [401, 'CommandRequiresConnectCode'],
  },
  {
    args: makeArgs({}),
    description: 'The invoice description is updated',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '2',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'The invoice amount is updated',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'description', value_msat: '2000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '1*USD',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'The invoice amount is updated with a fiat amount',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'description', value_msat: '1000000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: 'invalid',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'An invalid amount fails and the invoice is posted again',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['FailedToParseAmount'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '-1',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'A negative amount fails before the invoice is canceled',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['ExpectedValidAmountToUpdateInvoice'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '9007199254740993',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'A huge amount fails before the invoice is canceled',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['ExpectedValidAmountToUpdateInvoice'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '10000000000001',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'An amount above the LND limit leaves the invoice intact',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['ExpectedValidAmountToUpdateInvoice'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '10000000000000',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'The maximum LND invoice amount is accepted',
    expected: {
      canceled: [id],
      created: [{
        expiry: 86400,
        memo: 'description',
        value_msat: '10000000000000000',
      }],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: '0',
        question: 'How much should this invoice be for?',
      }),
    }),
    description: 'An amount of zero updates the invoice to any amount',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'description', value_msat: '0'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  ...[
    ['12h', 43200],
    ['30d', 2592000],
    ['2 Weeks', 1209600],
    ['365 days', 31536000],
  ].map(([answer, expiry]) => ({
    args: makeArgs({
      ctx: makeCtx({
        answer,
        question: 'How long should this invoice be valid for?',
      }),
    }),
    description: `An answer of ${answer} sets how long the invoice is valid`,
    expected: {
      canceled: [id],
      created: [{expiry, memo: 'description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  })),
  ...[
    ['100000h', tooLong],
    ['366d', tooLong],
    ['53 weeks', tooLong],
    ['0d', notUnderstood],
    ['1.5d', notUnderstood],
    ['30', notUnderstood],
    ['30 minutes', notUnderstood],
    ['soon', notUnderstood],
  ].map(([answer, failure]) => ({
    args: makeArgs({
      ctx: makeCtx({
        answer,
        question: 'How long should this invoice be valid for?',
      }),
    }),
    description: `An answer of ${answer} leaves the invoice as it is`,
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: [failure],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  })),
  ...['sticker', 'photo', 'voice'].flatMap(attachment => [
    {
      args: makeArgs({ctx: makeCtx({attachment})}),
      description: `A ${attachment} cannot update an invoice description`,
      expected: {
        canceled: [],
        created: [],
        deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
        replies: [
          {
            options: {
              parse_mode: 'Markdown',
              reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
            },
            text: ['ExpectedTextToUpdateInvoiceDescription'],
          },
          {
            options: {
              parse_mode: 'MarkdownV2',
              reply_markup: new InlineKeyboard()
                .text('Set Amount', 'set-invoice-tokens')
                .text('Set Memo', 'set-invoice-description')
                .text('Set Expiry', 'set-invoice-expiry')
                .text('🗑', 'cancel-invoice'),
            },
            text: [postedTitle, `\`${request}\``],
          },
        ],
      },
    },
    {
      args: makeArgs({
        ctx: makeCtx({
          attachment,
          question: 'How much should this invoice be for?',
        }),
      }),
      description: `A ${attachment} cannot update an invoice amount`,
      expected: {
        canceled: [],
        created: [],
        deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
        replies: [
          {
            options: {
              parse_mode: 'Markdown',
              reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
            },
            text: ['ExpectedTextToUpdateInvoiceAmount'],
          },
          {
            options: {
              parse_mode: 'MarkdownV2',
              reply_markup: new InlineKeyboard()
                .text('Set Amount', 'set-invoice-tokens')
                .text('Set Memo', 'set-invoice-description')
                .text('Set Expiry', 'set-invoice-expiry')
                .text('🗑', 'cancel-invoice'),
            },
            text: [postedTitle, `\`${request}\``],
          },
        ],
      },
    },
    {
      args: makeArgs({
        ctx: makeCtx({
          attachment,
          question: 'How long should this invoice be valid for?',
        }),
      }),
      description: `A ${attachment} cannot update an invoice expiry`,
      expected: {
        canceled: [],
        created: [],
        deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
        replies: [
          {
            options: {
              parse_mode: 'Markdown',
              reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
            },
            text: ['ExpectedTextToUpdateInvoiceExpiry'],
          },
          {
            options: {
              parse_mode: 'MarkdownV2',
              reply_markup: new InlineKeyboard()
                .text('Set Amount', 'set-invoice-tokens')
                .text('Set Memo', 'set-invoice-description')
                .text('Set Expiry', 'set-invoice-expiry')
                .text('🗑', 'cancel-invoice'),
            },
            text: [postedTitle, `\`${request}\``],
          },
        ],
      },
    },
  ]),
  {
    args: makeArgs({ctx: makeCtx({answer: 'a'.repeat(640)})}),
    description: 'A description over 639 bytes fails before canceling',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['ExpectedShorterDescriptionToUpdateInvoice'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({answer: '€'.repeat(214)})}),
    description: 'A description is limited by bytes, not characters',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['ExpectedShorterDescriptionToUpdateInvoice'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({ctx: makeCtx({answer: 'a'.repeat(639)})}),
    description: 'A description of 639 bytes updates the invoice',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'a'.repeat(639), value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{from: 'node1', lnd: makeLnd({}), public_key: otherKey}],
    }),
    description: 'A reply about an invoice from another node is ignored',
    expected: {canceled: [], created: [], deleted: [], replies: []},
  },
  {
    args: makeArgs({
      api: makeApi({err: 'err'}),
      ctx: makeCtx({deleteErr: 'err'}),
    }),
    description: 'Errors deleting the question and answer are ignored',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'MarkdownV2',
          reply_markup: new InlineKeyboard()
            .text('Set Amount', 'set-invoice-tokens')
            .text('Set Memo', 'set-invoice-description')
            .text('Set Expiry', 'set-invoice-expiry')
            .text('🗑', 'cancel-invoice'),
        },
        text: [postedTitle, `\`${request}\``],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({
        answer: 'invalid',
        question: 'How much should this invoice be for?',
        replyErr: 'err',
      }),
    }),
    description: 'Errors posting failures are ignored and keep the question',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['FailedToParseAmount'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: 'err',
            cancelErrs: 1,
            newRequest: otherRequest,
          }),
          public_key: key,
        },
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    description: 'A failure to cancel removes the replacement',
    expected: {
      canceled: [id, otherId],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 5}, {chat: 1, id: 3}],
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
          text: [otherTitle, `\`${otherRequest}\``, 'node1'],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['UnexpectedErrorCancelingHodlInvoice'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``, 'node1'],
        },
      ],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: 'err',
            newRequest: otherRequest,
          }),
          public_key: key,
        },
        {from: 'node2', lnd: makeLnd({}), public_key: otherKey},
      ],
    }),
    description: 'A replacement that cannot be canceled keeps its message',
    expected: {
      canceled: [id, otherId],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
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
          text: [otherTitle, `\`${otherRequest}\``, 'node1'],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['UnexpectedErrorCancelingHodlInvoice'],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: [stillOpen],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Node...', 'set-invoice-node')
              .text('More...', 'more-invoice-buttons')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``, 'node1'],
        },
      ],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: 'err',
            newRequest: otherRequest,
            recheck: {state: 'CANCELED'},
          }),
          public_key: key,
        },
      ],
    }),
    description: 'A cancel that only looks failed updates the invoice',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [otherTitle, `\`${otherRequest}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: 'err',
            newRequest: otherRequest,
            recheck: {err: 'err'},
          }),
          public_key: key,
        },
      ],
    }),
    description: 'An unconfirmed cancel keeps both invoices with a warning',
    expected: {
      canceled: [id],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [otherTitle, `\`${otherRequest}\``],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: [unconfirmed],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      api: makeApi({err: 'err'}),
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({
            cancelErr: 'err',
            cancelErrs: 1,
            newRequest: otherRequest,
            recheck: {settled: true},
          }),
          public_key: key,
        },
      ],
    }),
    description: 'An invoice paid while it is replaced keeps its payment',
    expected: {
      canceled: [id, otherId],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 5}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [otherTitle, `\`${otherRequest}\``],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['⚠️ _Invoice already paid, so it cannot be changed._'],
        },
      ],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({postErrs: 1}),
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({newRequest: otherRequest}),
          public_key: key,
        },
      ],
    }),
    description: 'A replacement that cannot be posted is canceled',
    expected: {
      canceled: [otherId],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [otherTitle, `\`${otherRequest}\``],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: [notUpdated],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({postErrs: 2}),
      nodes: [
        {
          from: 'node1',
          lnd: makeLnd({newRequest: otherRequest}),
          public_key: key,
        },
      ],
    }),
    description: 'The question is kept when no invoice can be posted',
    expected: {
      canceled: [otherId],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}],
      replies: [
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [otherTitle, `\`${otherRequest}\``],
        },
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: [notUpdated],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
  {
    args: makeArgs({
      nodes: [{
        from: 'node1',
        lnd: makeLnd({
          cancelErr: {details: 'invoice already settled'},
          settled: true,
        }),
        public_key: key,
      }],
    }),
    description: 'A paid invoice is not updated or posted again',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'Markdown',
          reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
        },
        text: ['⚠️ _Invoice already paid, so it cannot be changed._'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{
        from: 'node1',
        lnd: makeLnd({cancelErr: 'err', state: 'PENDING_SETTLE'}),
        public_key: key,
      }],
    }),
    description: 'An invoice that is settling is not updated or posted again',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'Markdown',
          reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
        },
        text: ['⚠️ _Invoice already paid, so it cannot be changed._'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{
        from: 'node1',
        lnd: makeLnd({cancelErr: 'err', lookupErr: 'err'}),
        public_key: key,
      }],
    }),
    description: 'A failure to look up the invoice keeps the question',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}],
      replies: [{
        options: {
          parse_mode: 'Markdown',
          reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
        },
        text: ['FailedToLookUpInvoiceToUpdate'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{
        from: 'node1',
        lnd: makeLnd({state: 'CANCELED'}),
        public_key: key,
      }],
    }),
    description: 'An invoice that was already updated is not updated again',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'Markdown',
          reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
        },
        text: ['InvoiceWasAlreadyUpdatedOrCanceled'],
      }],
    },
  },
  {
    args: makeArgs({
      ctx: makeCtx({answer: 'a'.repeat(640)}),
      nodes: [{
        from: 'node1',
        lnd: makeLnd({state: 'CANCELED'}),
        public_key: key,
      }],
    }),
    description: 'An invoice that was already updated is not posted again',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'Markdown',
          reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
        },
        text: ['InvoiceWasAlreadyUpdatedOrCanceled'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{
        from: 'node1',
        lnd: makeLnd({lookupErr: {details: 'unable to locate invoice'}}),
        public_key: key,
      }],
    }),
    description: 'An invoice that LND no longer has is not updated',
    expected: {
      canceled: [],
      created: [],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [{
        options: {
          parse_mode: 'Markdown',
          reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
        },
        text: ['InvoiceWasAlreadyUpdatedOrCanceled'],
      }],
    },
  },
  {
    args: makeArgs({
      nodes: [{from: 'node1', lnd: makeLnd({addErr: 'err'}), public_key: key}],
    }),
    description: 'A failure to create the updated invoice leaves the invoice',
    expected: {
      canceled: [],
      created: [{expiry: 86400, memo: 'new description', value_msat: '1000'}],
      deleted: [{chat: 1, id: 4}, {chat: 1, id: 3}],
      replies: [
        {
          options: {
            parse_mode: 'Markdown',
            reply_markup: new InlineKeyboard().text('OK', 'remove-message'),
          },
          text: ['⚠️ *Failed to create invoice: AddInvoiceError*'],
        },
        {
          options: {
            parse_mode: 'MarkdownV2',
            reply_markup: new InlineKeyboard()
              .text('Set Amount', 'set-invoice-tokens')
              .text('Set Memo', 'set-invoice-description')
              .text('Set Expiry', 'set-invoice-expiry')
              .text('🗑', 'cancel-invoice'),
          },
          text: [postedTitle, `\`${request}\``],
        },
      ],
    },
  },
];

tests.forEach(({args, description, error, expected}) => {
  return test(description, async () => {
    if (!!error) {
      await rejects(method(args), error, 'Got expected error');
    } else {
      await method(args);

      const [{lnd}] = args.nodes;

      const res = {
        canceled: lnd.canceled,
        created: lnd.created,
        deleted: [...args.ctx.deleted, ...args.api.deleted],
        replies: args.ctx.replies,
      };

      deepEqual(res, expected, 'Got expected result');
    }

    return;
  });
});

test('Replies at the same time update an invoice once', async () => {
  const lnd = makeLnd({});

  const nodes = [{lnd, from: 'node1', public_key: key}];

  const replies = [makeArgs({nodes}), makeArgs({nodes})];

  await Promise.all(replies.map(args => method(args)));

  const [, second] = replies;

  deepEqual(lnd.canceled, [id], 'The invoice is canceled once');
  deepEqual(lnd.created.length, 1, 'One updated invoice is created');

  deepEqual(
    second.ctx.replies.map(n => n.text),
    [['InvoiceUpdateAlreadyInProgress']],
    'The second reply fails'
  );

  deepEqual(second.api.deleted, [], 'The second reply keeps the question');

  // A later reply is not blocked by the finished replies
  await method(makeArgs({nodes}));

  deepEqual(lnd.created.length, 2, 'The invoice can be updated again');

  return;
});
