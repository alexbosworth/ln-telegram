const asyncAuto = require('async/auto');
const asyncReflect = require('async/reflect');
const {createInvoice} = require('ln-service');
const {InlineKeyboard} = require('grammy');
const {returnResult} = require('asyncjs-util');

const {createInvoiceMessage} = require('./../messages');

const createFailedMessage = msg => `⚠️ *Failed to create invoice: ${msg}*`
const defaultValidMs = 1000 * 60 * 60 * 3;
const expiry = ms => new Date(Date.now() + ms).toISOString();
const {isArray} = Array;
const makeKeyboard = () => new InlineKeyboard();
const maxValidMs = 1000 * 60 * 60 * 24 * 365;
const {min} = Math;
const parseMode = 'Markdown';
const removeMessageKeyboard = kb => kb.text('OK', 'remove-message');

/** Create and post an invoice

  {
    ctx: <Telegram Context Object>
    [description]: <Invoice Description String>
    destination: <Invoice Destination Public Key Hex String>
    nodes: [{
      lnd: <Authenticated LND API Object>
      public_key: <Node Identity Public Key Hex String>
    }]
    [tokens]: <Invoice Tokens Number>
    [valid_ms]: <Invoice Valid For Milliseconds Number>
  }

  @returns via cbk or Promise
*/
module.exports = (args, cbk) => {
  return new Promise((resolve, reject) => {
    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!args.ctx) {
          return cbk([400, 'ExpectedTelegramContextToPostCreatedInvoice']);
        }

        if (!args.destination) {
          return cbk([400, 'ExpectedInvoiceDestinationToPostCreatedInvoice']);
        }

        if (!isArray(args.nodes)) {
          return cbk([400, 'ExpectedArrayOfNodesToPostCreatedInvoice']);
        }

        return cbk();
      },

      // Find the node associated with creating this invoice
      node: ['validate', ({}, cbk) => {
        const node = args.nodes.find(n => n.public_key === args.destination);

        return cbk(null, node);
      }],

      // Create the new invoice
      create: ['node', asyncReflect(({node}, cbk) => {
        // Invoices last three hours by default, LND allows at most a year
        const validMs = min(args.valid_ms || defaultValidMs, maxValidMs);

        return createInvoice({
          description: args.description,
          expires_at: expiry(validMs),
          is_including_private_channels: true,
          lnd: node.lnd,
          tokens: args.tokens,
        },
        cbk);
      })],

      // Post about a create invoice failure
      failed: ['create', async ({create}) => {
        // Exit early when create succeeded
        if (!create.error) {
          return;
        }

        const [, message] = create.error;

        try {
          return await args.ctx.reply(createFailedMessage(message), {
            parse_mode: parseMode,
            reply_markup: removeMessageKeyboard(makeKeyboard()),
          });
        } catch (err) {
          // Ignore errors
          return;
        }
      }],

      // Post the invoice as a reply
      post: ['create', 'node', async ({create, node}) => {
        // Exit early when there is no created invoice
        if (!create.value) {
          return;
        }

        const [, other] = args.nodes;

        // Make the invoice message text
        const message = createInvoiceMessage({
          from: !!other ? node.from : undefined,
          request: create.value.request,
        });

        // Post the new invoice as a message
        return await args.ctx.reply(message.text, {
          parse_mode: message.mode,
          reply_markup: message.markup,
        });
      }],
    },
    returnResult({reject, resolve}, cbk));
  });
};
