const asyncAuto = require('async/auto');
const asyncReflect = require('async/reflect');
const asyncRetry = require('async/retry');
const {cancelHodlInvoice} = require('ln-service');
const {createInvoice} = require('ln-service');
const {getInvoice} = require('ln-service');
const {parsePaymentRequest} = require('ln-service');
const {returnResult} = require('asyncjs-util');

const {attemptSend} = require('./../interface');
const {callbackCommands} = require('./../interface');
const {createInvoiceMessage} = require('./../messages');
const {failureMessage} = require('./../messages');
const interaction = require('./../interaction');

const createFailed = msg => `⚠️ *Failed to create invoice: ${msg}*`;
const expiry = ms => new Date(Date.now() + ms).toISOString();
const grpcDetails = ([,, res]) => !!res && !!res.err && res.err.details;
const {isArray} = Array;
const isBusy = ([code]) => code === 409;
const isGone = ([code]) => code === 410;
const isMissing = n => /unable to locate invoice|no existing invoices/.test(n);
const isPaidInvoice = n => !!n.is_confirmed || !!n.is_confirming;
const lookups = {interval: 1000, times: 3};
const maxValidMs = 1000 * 60 * 60 * 24 * 365;
const {min} = Math;
const moving = new Set();
const paidCode = 'InvoiceWasAlreadyPaid';
const partialNodeId = (command, data) => data.slice(command.length);
const split = n => n.split('\n');
const validMs = n => Date.parse(n.expires_at) - Date.parse(n.created_at);

/** User pressed button to move invoice to a different node

  {
    ctx: <Telegram Context Object>
    nodes: [{
      from: <Saved Node Name String>
      lnd: <Authenticated LND API Object>
      public_key: <Public Key Hex String>
    }]
  }

  @returns via cbk or Promise
*/
module.exports = ({ctx, nodes}, cbk) => {
  return new Promise((resolve, reject) => {
    // The id of the invoice that this push is moving, once it is moving it
    let held;

    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!ctx) {
          return cbk([400, 'ExpectedTelegramContextToMoveInvoiceNode']);
        }

        if (!isArray(nodes)) {
          return cbk([400, 'ExpectedArrayOfNodesToMoveInvoiceNode']);
        }

        return cbk();
      },

      // Parse the message and get invoice details
      details: ['validate', asyncReflect(({}, cbk) => {
        const command = callbackCommands.moveInvoiceNode;
        const {data} = ctx.update.callback_query;
        const originalText = ctx.update.callback_query.message.text;

        const [, request] = split(originalText);

        // Make sure there is a payment request on the 2nd line
        if (!request) {
          return cbk([400, 'ExpectedPaymentRequestToMoveInvoiceNode']);
        }

        const node = nodes.find(node => {
          return node.public_key.startsWith(partialNodeId(command, data));
        });

        // Make sure the node that we are switching to is there
        if (!node) {
          return cbk([400, 'ExpectedKnownNodeToSwitchInvoiceTo']);
        }

        try {
          parsePaymentRequest({request});
        } catch (err) {
          return cbk([400, 'ExpectedValidPaymentRequestToMoveInvoiceNode']);
        }

        const details = parsePaymentRequest({request});

        const original = nodes.find(n => n.public_key === details.destination);

        // Make sure the node that created the invoice is there to cancel it
        if (!original) {
          return cbk([400, 'ExpectedKnownNodeToSwitchInvoiceFrom']);
        }

        const {id} = details;

        // Only one push at a time can move an invoice
        if (moving.has(id)) {
          return cbk([409, 'InvoiceMoveAlreadyInProgress']);
        }

        held = id;

        moving.add(id);

        // Check that the invoice was not already moved by an earlier push
        return getInvoice({id, lnd: original.lnd}, (err, res) => {
          // An invoice that is gone was canceled and then removed by LND
          if (!!err && isMissing(grpcDetails(err))) {
            return cbk([410, 'InvoiceWasAlreadyMovedOrCanceled']);
          }

          // Nothing is changed when the state of the invoice is unknown
          if (!!err) {
            return cbk([503, 'FailedToLookUpInvoiceToMove', {err}]);
          }

          if (!!res.is_canceled) {
            return cbk([410, 'InvoiceWasAlreadyMovedOrCanceled']);
          }

          // A paid invoice is not replaced, including one LND is settling
          if (isPaidInvoice(res)) {
            return cbk([400, paidCode]);
          }

          return cbk(null, {
            id,
            description: details.description,
            from: node.from,
            lnd: original.lnd,
            move_lnd: node.lnd,
            tokens: details.tokens,
            valid_ms: validMs(details),
          });
        });
      })],

      // Create the replacement first so the original is kept if this fails.
      // From here until the original is canceled both invoices can be paid:
      // nothing ties invoices on two nodes together, so this move does not
      // guarantee that only one of them settles. It keeps that time short
      // and, until the original is canceled, the replacement's payment
      // request is only in this chat.
      create: ['details', asyncReflect(({details}, cbk) => {
        // Exit early when there is no invoice to move
        if (!details.value) {
          return cbk();
        }

        // The replacement can be paid for as long as the original could
        // when it was created, which LND allows to be at most a year
        return createInvoice({
          description: details.value.description,
          expires_at: expiry(min(details.value.valid_ms, maxValidMs)),
          is_including_private_channels: true,
          lnd: details.value.move_lnd,
          tokens: details.value.tokens,
        },
        cbk);
      })],

      // Post the replacement before the original is canceled, so that the
      // invoice that can be paid always has a message
      post: ['create', 'details', asyncReflect(async ({create, details}) => {
        // Exit early when there is no replacement for the original invoice
        if (!create.value) {
          return;
        }

        const [, other] = nodes;

        // Make the invoice message text
        const message = createInvoiceMessage({
          from: !!other ? details.value.from : undefined,
          request: create.value.request,
        });

        return await ctx.reply(message.text, {
          parse_mode: message.mode,
          reply_markup: message.markup,
        });
      })],

      // Cancel the original invoice so that it can no longer be paid
      cancel: [
        'create',
        'details',
        'post',
        asyncReflect(({create, details, post}, cbk) =>
      {
        // Exit early when there is no posted replacement for the original
        if (!create.value || !!post.error) {
          return cbk();
        }

        return cancelHodlInvoice({
          id: details.value.id,
          lnd: details.value.lnd,
        },
        cbk);
      })],

      // Check if an invoice that could not be canceled was already paid
      getInvoice: [
        'cancel',
        'details',
        asyncReflect(({cancel, details}, cbk) =>
      {
        // Exit early when the invoice was canceled
        if (!cancel.error) {
          return cbk();
        }

        const {id, lnd} = details.value;

        // The lookup is tried more than once, since the cancel just failed
        return asyncRetry(lookups, cbk => getInvoice({id, lnd}, cbk), cbk);
      })],

      // Work out where the original invoice was left
      outcome: [
        'cancel',
        'create',
        'getInvoice',
        'post',
        ({cancel, create, getInvoice, post}, cbk) =>
      {
        // Exit early when there is no replacement for the original invoice
        if (!create.value) {
          return cbk(null, {});
        }

        // Exit early when the replacement could not be posted
        if (!!post.error) {
          return cbk(null, {is_unposted: true});
        }

        // Exit early when the original invoice was canceled
        if (!cancel.error) {
          return cbk(null, {is_moved: true});
        }

        // Exit early when the original invoice cannot be looked up. This is
        // the one outcome that leaves both invoices open for more than a
        // moment: both are kept so that one is sure to be payable, and the
        // seller is told to cancel the original
        if (!getInvoice.value) {
          return cbk(null, {is_unconfirmed: true});
        }

        // A cancel can take effect even though it returned an error
        return cbk(null, {is_moved: !!getInvoice.value.is_canceled});
      }],

      // Cancel the replacement when the original invoice is still in place.
      // If this cancel fails the replacement stays payable on its node until
      // it expires. A replacement that was posted may have been copied, so
      // its message is then kept to cancel it from, with a warning
      undo: [
        'create',
        'details',
        'outcome',
        asyncReflect(({create, details, outcome}, cbk) =>
      {
        // Exit early when there is no replacement to cancel
        if (!create.value) {
          return cbk();
        }

        // Exit early to keep the replacement when the original may be gone
        if (!!outcome.is_moved || !!outcome.is_unconfirmed) {
          return cbk();
        }

        return cancelHodlInvoice({
          id: create.value.id,
          lnd: details.value.move_lnd,
        },
        cbk);
      })],

      // Remove the message of a replacement that is not being kept
      unpost: [
        'create',
        'outcome',
        'post',
        'undo',
        async ({create, outcome, post, undo}) =>
      {
        // Exit early when there is no posted replacement
        if (!create.value || !!post.error) {
          return;
        }

        // Exit early to keep the replacement when the original may be gone
        if (!!outcome.is_moved || !!outcome.is_unconfirmed) {
          return;
        }

        // Exit early to keep the message of a replacement that is still open
        if (!!undo.error) {
          return;
        }

        // A message that cannot be removed must not stop the move
        return await attemptSend({
          send: () => {
            const {chat} = post.value;

            return ctx.api.deleteMessage(chat.id, post.value.message_id);
          },
        });
      }],

      // Remove the original message once the original invoice is canceled
      remove: ['details', 'outcome', async ({details, outcome}) => {
        // A message for an invoice that is already gone is removed
        const isStale = !!details.error && isGone(details.error);

        // Exit early to keep the message when the invoice is not moving
        if (!outcome.is_moved && !isStale) {
          return;
        }

        try {
          return await ctx.deleteMessage();
        } catch (err) {
          // A message that cannot be removed must not stop the move
          return;
        }
      }],

      // Stop the loading message, which must not stop the move if it fails
      respond: ['validate', async ({}) => {
        return await attemptSend({send: () => ctx.answerCallbackQuery()});
      }],

      // Post about a failure to parse, replace or cancel the invoice
      postFailure: [
        'cancel',
        'create',
        'details',
        'getInvoice',
        'outcome',
        'undo',
        'unpost',
        async ({cancel, create, details, getInvoice, outcome}) =>
      {
        // Exit early when the invoice was moved
        if (!!outcome.is_moved) {
          return;
        }

        // Exit early when the original invoice may still be payable
        if (!!outcome.is_unconfirmed) {
          return await ctx.reply(
            interaction.move_invoice_unconfirmed,
            failureMessage({}).actions
          );
        }

        // Exit early when the replacement invoice could not be posted
        if (!!outcome.is_unposted) {
          return await ctx.reply(
            interaction.move_invoice_failed,
            failureMessage({}).actions
          );
        }

        const error = details.error || create.error || cancel.error;

        // Exit early when another push is moving the invoice
        if (!!details.error && isBusy(details.error)) {
          return;
        }

        const [, code] = error;
        const isPaid = !!getInvoice.value && isPaidInvoice(getInvoice.value);

        // Exit early when the invoice cannot be moved because it was paid,
        // which includes being paid after the replacement was made
        if (isPaid || code === paidCode) {
          const paid = failureMessage({is_paid_invoice: true});

          return await ctx.reply(paid.message, paid.actions);
        }

        // Exit early when the replacement invoice could not be created
        if (!!create.error) {
          return await ctx.reply(
            createFailed(code),
            failureMessage({}).actions
          );
        }

        let text;

        // Trying again cannot help when a node is not connected
        switch (code) {
        case 'ExpectedKnownNodeToSwitchInvoiceFrom':
          text = interaction.move_invoice_missing_from_node;
          break;

        case 'ExpectedKnownNodeToSwitchInvoiceTo':
          text = interaction.move_invoice_missing_to_node;
          break;

        case 'InvoiceWasAlreadyMovedOrCanceled':
          text = interaction.move_invoice_stale;
          break;

        default:
          text = interaction.move_invoice_failed;
          break;
        }

        return await ctx.reply(text, failureMessage({}).actions);
      }],

      // Warn that a replacement that was posted is still open
      warn: ['post', 'postFailure', 'undo', async ({post, undo}) => {
        // Exit early when no replacement was left open after it was posted
        if (!post.value || !undo.error) {
          return;
        }

        return await attemptSend({
          send: () => ctx.reply(
            interaction.invoice_replacement_open,
            failureMessage({}).actions
          ),
        });
      }],
    },
    (err, res) => {
      // The invoice can be moved again when this push is finished
      if (!!held) {
        moving.delete(held);
      }

      return returnResult({reject, resolve}, cbk)(err, res);
    });
  });
};
