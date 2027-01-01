const asyncAuto = require('async/auto');
const asyncReflect = require('async/reflect');
const {cancelHodlInvoice} = require('ln-service');
const {createInvoice} = require('ln-service');
const {getInvoice} = require('ln-service');
const {parsePaymentRequest} = require('ln-service');
const {returnResult} = require('asyncjs-util');

const {attemptSend} = require('./../interface');
const {callbackCommands} = require('./../interface');
const {checkAccess} = require('./../authentication');
const {createInvoiceMessage} = require('./../messages');
const {failureMessage} = require('./../messages');
const {getAmountAsTokens} = require('./../interface');
const interaction = require('./../interaction');
const invoiceActionType = require('./invoice_action_type');
const {timeUnits} = require('./../interface');

const byteLength = text => Buffer.byteLength(text, 'utf8');
const createFailed = msg => `⚠️ *Failed to create invoice: ${msg}*`;
const defaultValidMs = 1000 * 60 * 60 * 3;
const expiry = ms => new Date(Date.now() + ms).toISOString();
const expiryOf = n => /^(\d+) ?(days?|d|hours?|h|weeks?|w)$/i.exec(n.trim());
const grpcDetails = ([,, res]) => !!res && !!res.err && res.err.details;
const {isArray} = Array;
const isKeepingQuestion = ([code]) => [409, 503].includes(code);
const isMissing = n => /unable to locate invoice|no existing invoices/.test(n);
const isPaidInvoice = n => !!n.is_confirmed || !!n.is_confirming;
const {isSafeInteger} = Number;
const isUnit = (unit, n) => unit.named.startsWith(n.charAt(0).toLowerCase());
const maxDescriptionBytes = 639;
const maxTokens = 1e13;
const maxValidMs = 1000 * 60 * 60 * 24 * 365;
const {min} = Math;
const paidCode = 'InvoiceWasAlreadyPaid';
const split = n => n.split('\n');
const updating = new Set();
const validMs = n => Date.parse(n.expires_at) - Date.parse(n.created_at);

/** Update the details of a created invoice from reply input

  {
    api: <Bot API Object>
    ctx: <Telegram Context Object>
    id: <Connected User Id Number>
    nodes: [{
      from: <Saved Node Name String>
      lnd: <Authenticated LND API Object>
      public_key: <Node Identity Public Key Hex String>
    }]
    request: <Request Function>
  }

  @returns via cbk or Promise
*/
module.exports = ({api, ctx, id, nodes, request}, cbk) => {
  return new Promise((resolve, reject) => {
    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!api) {
          return cbk([400, 'ExpectedTelegramApiToUpdateInvoice']);
        }

        if (!ctx) {
          return cbk([400, 'ExpectedTelegramContextToUpdateInvoice']);
        }

        if (!id) {
          return cbk([400, 'ExpectedConnectedUserIdToUpdateInvoice']);
        }

        if (!isArray(nodes)) {
          return cbk([400, 'ExpectedArrayOfNodesToUpdateInvoice']);
        }

        if (!request) {
          return cbk([400, 'ExpectedRequestFunctionToUpdateInvoice']);
        }

        return cbk();
      },

      // Confirm access authorization
      checkAccess: ['validate', ({}, cbk) => {
        return checkAccess({id, from: ctx.message.from.id}, cbk);
      }],

      // Parse the referenced payment request
      details: ['checkAccess', ({}, cbk) => {
        // The payment request is the 2nd line
        const [, request] = split(ctx.update.message.reply_to_message.text);

        const details = parsePaymentRequest({request});

        return cbk(null, details);
      }],

      // Find the node that created the invoice
      node: ['details', ({details}, cbk) => {
        return cbk(
          null, nodes.find(n => n.public_key === details.destination)
        );
      }],

      // Determine what type of edit message this is
      type: ['checkAccess', ({}, cbk) => {
        const {text} = ctx.update.message.reply_to_message;

        const {type} = invoiceActionType({nodes, text});

        return cbk(null, type);
      }],

      // Delete the answer message the user just entered
      deleteAnswer: ['type', async ({type}) => {
        try {
          return !!type ? await ctx.deleteMessage() : null;
        } catch (err) {
          // Ignore errors when deleting
          return;
        }
      }],

      // Check the new description fits before anything is changed
      checkDescription: ['type', asyncReflect(({type}, cbk) => {
        // Exit early when not updating the invoice description
        if (type !== callbackCommands.setInvoiceDescription) {
          return cbk();
        }

        const {text} = ctx.update.message;

        if (typeof text !== 'string') {
          return cbk([400, 'ExpectedTextToUpdateInvoiceDescription']);
        }

        // A payment request has room for a 639 byte description
        if (byteLength(text) > maxDescriptionBytes) {
          return cbk([400, 'ExpectedShorterDescriptionToUpdateInvoice']);
        }

        return cbk();
      })],

      // Check the new expiry is allowed before anything is changed
      checkExpiry: ['type', asyncReflect(({type}, cbk) => {
        // Exit early when not updating how long the invoice is valid for
        if (type !== callbackCommands.setInvoiceExpiry) {
          return cbk();
        }

        const {text} = ctx.update.message;

        if (typeof text !== 'string') {
          return cbk([400, 'ExpectedTextToUpdateInvoiceExpiry']);
        }

        const expiry = expiryOf(text);

        // An expiry is a number of hours, days or weeks, like 12h or 30 days
        if (!expiry) {
          return cbk([400, 'ExpectedHoursDaysOrWeeksToUpdateInvoiceExpiry']);
        }

        const [, count, named] = expiry;

        const unit = timeUnits.find(n => isUnit(n, named));

        const validFor = Number(count) * unit.ms;

        // An invoice has to be valid for some time
        if (!validFor) {
          return cbk([400, 'ExpectedHoursDaysOrWeeksToUpdateInvoiceExpiry']);
        }

        // LND does not make an invoice that is valid for more than a year
        if (validFor > maxValidMs) {
          return cbk([400, 'ExpectedExpiryOfAYearOrLessToUpdateInvoice']);
        }

        return cbk(null, {valid_ms: validFor});
      })],

      // Only one reply at a time can update an invoice
      lock: ['details', 'type', ({details, type}, cbk) => {
        // Exit early when this is not an invoice update
        if (!type) {
          return cbk(null, {});
        }

        // Exit early when another reply is updating the invoice
        if (updating.has(details.id)) {
          return cbk(null, {is_busy: true});
        }

        updating.add(details.id);

        return cbk(null, {id: details.id});
      }],

      // Check that the invoice was not replaced by an earlier reply
      checkOpen: [
        'details',
        'lock',
        'node',
        'type',
        asyncReflect(({details, lock, node, type}, cbk) =>
      {
        // Exit early when this is not an invoice update
        if (!type) {
          return cbk();
        }

        if (!!lock.is_busy) {
          return cbk([409, 'InvoiceUpdateAlreadyInProgress']);
        }

        return getInvoice({id: details.id, lnd: node.lnd}, (err, res) => {
          // An invoice that is gone was canceled and then removed by LND
          if (!!err && isMissing(grpcDetails(err))) {
            return cbk([400, 'InvoiceWasAlreadyUpdatedOrCanceled']);
          }

          // Nothing is changed when the state of the invoice is unknown
          if (!!err) {
            return cbk([503, 'FailedToLookUpInvoiceToUpdate', {err}]);
          }

          if (!!res.is_canceled) {
            return cbk([400, 'InvoiceWasAlreadyUpdatedOrCanceled']);
          }

          // A paid invoice is not replaced, including one LND is settling
          if (isPaidInvoice(res)) {
            return cbk([400, paidCode]);
          }

          return cbk();
        });
      })],

      // Get the amount as tokens for the invoice
      getTokens: ['details', 'type', asyncReflect(({details, type}, cbk) => {
        // Exit early when not updating the invoice amount
        if (type !== callbackCommands.setInvoiceTokens) {
          return cbk();
        }

        // Find the node that this invoice belongs to
        const node = nodes.find(n => n.public_key === details.destination);

        // Exit early when the invoicing node is unknown
        if (!node) {
          return cbk([400, 'InvoicingNodeNotFound']);
        }

        if (typeof ctx.update.message.text !== 'string') {
          return cbk([400, 'ExpectedTextToUpdateInvoiceAmount']);
        }

        return getAmountAsTokens({
          request,
          amount: ctx.update.message.text,
          lnd: node.lnd,
        },
        (err, res) => {
          if (!!err) {
            return cbk(err);
          }

          // LND caps invoices at 100k BTC; validate before replacing
          if (
            res.tokens < 0 ||
            res.tokens > maxTokens ||
            !isSafeInteger(res.tokens)
          ) {
            return cbk([400, 'ExpectedValidAmountToUpdateInvoice']);
          }

          return cbk(null, res);
        });
      })],

      // Details for the updated new invoice
      updated: [
        'checkDescription',
        'checkExpiry',
        'details',
        'getTokens',
        'type',
        ({checkDescription, checkExpiry, details, getTokens, type}, cbk) =>
      {
        // Exit early when the type of update is not known
        if (!type) {
          return cbk();
        }

        const {description} = details;
        const {text} = ctx.update.message;
        const {tokens} = details;

        // An invoice stays valid for as long as the original was when it was
        // created, unless that is what is being updated
        const kept = validMs(details);

        switch (type) {
        // Updating the invoice description
        case callbackCommands.setInvoiceDescription:
          // Exit early when the description is invalid
          if (!!checkDescription.error) {
            return cbk();
          }

          return cbk(null, {tokens, description: text, valid_ms: kept});

        // Updating how long the invoice is valid for
        case callbackCommands.setInvoiceExpiry:
          // Exit early when the expiry is not allowed
          if (!!checkExpiry.error) {
            return cbk();
          }

          return cbk(null, {
            description,
            tokens,
            valid_ms: checkExpiry.value.valid_ms,
          });

        // Updating the invoice amount
        case callbackCommands.setInvoiceTokens:
          // Exit early when the amount could not be understood
          if (!getTokens.value) {
            return cbk();
          }

          return cbk(null, {
            description,
            tokens: getTokens.value.tokens,
            valid_ms: kept,
          });

        default:
          return cbk();
        }
      }],

      // Create the replacement first so the original is kept if this fails.
      // From here until the original is canceled both invoices can be paid,
      // and the replacement's payment request is only in this chat
      create: [
        'checkOpen',
        'node',
        'updated',
        asyncReflect(({checkOpen, node, updated}, cbk) =>
      {
        // Exit early when there is no update to make
        if (!updated || !!checkOpen.error) {
          return cbk();
        }

        // Invoices last three hours by default, LND allows at most a year
        const validFor = min(updated.valid_ms || defaultValidMs, maxValidMs);

        // An update means that the invoice is from one of the nodes
        return createInvoice({
          description: updated.description,
          expires_at: expiry(validFor),
          is_including_private_channels: true,
          lnd: node.lnd,
          tokens: updated.tokens,
        },
        cbk);
      })],

      // Post the replacement before the original is canceled, so that the
      // invoice that can be paid always has a message
      post: ['create', 'node', asyncReflect(async ({create, node}) => {
        // Exit early when there is no replacement for the original invoice
        if (!create.value) {
          return;
        }

        const [, other] = nodes;

        // Make the invoice message text
        const message = createInvoiceMessage({
          from: !!other ? node.from : undefined,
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
        'node',
        'post',
        asyncReflect(({create, details, node, post}, cbk) =>
      {
        // Exit early when there is no posted replacement for the original
        if (!create.value || !!post.error) {
          return cbk();
        }

        return cancelHodlInvoice({id: details.id, lnd: node.lnd}, cbk);
      })],

      // Check where an invoice that could not be canceled was left
      getInvoice: [
        'cancel',
        'details',
        'node',
        asyncReflect(({cancel, details, node}, cbk) =>
      {
        // Exit early when the invoice was canceled
        if (!cancel.error) {
          return cbk();
        }

        return getInvoice({id: details.id, lnd: node.lnd}, cbk);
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
          return cbk(null, {is_updated: true});
        }

        // Exit early when the original invoice cannot be looked up: both
        // invoices are kept so that one is sure to be payable
        if (!getInvoice.value) {
          return cbk(null, {is_unconfirmed: true});
        }

        // A cancel can take effect even though it returned an error
        return cbk(null, {is_updated: !!getInvoice.value.is_canceled});
      }],

      // Cancel the replacement when the original invoice is still in place.
      // If this cancel fails the replacement stays payable on its node until
      // it expires. A replacement that was posted may have been copied, so
      // its message is then kept to cancel it from, with a warning
      undo: [
        'create',
        'node',
        'outcome',
        asyncReflect(({create, node, outcome}, cbk) =>
      {
        // Exit early when there is no replacement to cancel
        if (!create.value) {
          return cbk();
        }

        // Exit early to keep the replacement when the original may be gone
        if (!!outcome.is_updated || !!outcome.is_unconfirmed) {
          return cbk();
        }

        return cancelHodlInvoice({id: create.value.id, lnd: node.lnd}, cbk);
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
        if (!!outcome.is_updated || !!outcome.is_unconfirmed) {
          return;
        }

        // Exit early to keep the message of a replacement that is still open
        if (!!undo.error) {
          return;
        }

        try {
          await api.deleteMessage(post.value.chat.id, post.value.message_id);
        } catch (err) {
          // Ignore errors when deleting
          return;
        }
      }],

      // Post a failure message if necessary
      postFailure: [
        'cancel',
        'checkDescription',
        'checkExpiry',
        'checkOpen',
        'create',
        'getInvoice',
        'getTokens',
        'outcome',
        'undo',
        'unpost',
        async ({
          cancel,
          checkDescription,
          checkExpiry,
          checkOpen,
          create,
          getInvoice,
          getTokens,
          outcome,
        }) =>
      {
        const failed = checkOpen.error || checkDescription.error ||
          checkExpiry.error || getTokens.error;

        const [, code] = failed || create.error || cancel.error || [];
        const isPaid = !!getInvoice.value && isPaidInvoice(getInvoice.value);

        const failure = failureMessage({is_paid_invoice: true});

        // Exit early when the invoice was updated
        if (!!outcome.is_updated) {
          return;
        }

        let message = code;

        // A failure is explained when there is more to say than its code
        if (!!outcome.is_unconfirmed) {
          message = interaction.update_invoice_unconfirmed;
        } else if (!!outcome.is_unposted) {
          message = interaction.update_invoice_failed;
        } else if (isPaid || code === paidCode) {
          message = failure.message;
        } else if (code === 'ExpectedExpiryOfAYearOrLessToUpdateInvoice') {
          message = interaction.set_invoice_expiry_too_long;
        } else if (code === 'ExpectedHoursDaysOrWeeksToUpdateInvoiceExpiry') {
          message = interaction.set_invoice_expiry_unknown;
        } else if (!!create.error) {
          message = createFailed(code);
        }

        // Exit early when there is no failure
        if (!message) {
          return;
        }

        try {
          await ctx.reply(message, failure.actions);
        } catch (err) {
          // Ignore errors
        }
      }],

      // Warn that a replacement that was posted is still open
      warn: ['post', 'postFailure', 'undo', async ({post, undo}) => {
        // Exit early when no replacement was left open after it was posted
        if (!post.value || !undo.error) {
          return;
        }

        // A warning that cannot be posted must not stop the update
        return await attemptSend({
          send: () => ctx.reply(
            interaction.invoice_replacement_open,
            failureMessage({}).actions
          ),
        });
      }],

      // Post the original invoice again when it was not replaced
      restoreInvoice: [
        'checkOpen',
        'getInvoice',
        'node',
        'outcome',
        'postFailure',
        'type',
        'warn',
        async ({checkOpen, getInvoice, node, outcome, type}) =>
      {
        // Exit early when the invoice was replaced or this is not an update
        if (!type || !!outcome.is_updated) {
          return {};
        }

        // Exit early when the invoice is not known to still be open
        if (!!checkOpen.error) {
          return {};
        }

        // Exit early when the invoice was paid since it cannot be used again
        if (!!getInvoice.value && isPaidInvoice(getInvoice.value)) {
          return {};
        }

        const [, other] = nodes;
        const {text} = ctx.update.message.reply_to_message;

        const [, original] = split(text);

        // Make the message for the original invoice
        const message = createInvoiceMessage({
          from: !!other ? node.from : undefined,
          request: original,
        });

        try {
          await ctx.reply(message.text, {
            parse_mode: message.mode,
            reply_markup: message.markup,
          });

          return {};
        } catch (err) {
          // The question is the only message left with the original invoice
          return {is_unposted: true};
        }
      }],

      // Delete the edit message that had the question
      deleteQuestion: [
        'checkOpen',
        'restoreInvoice',
        'type',
        async ({checkOpen, restoreInvoice, type}) =>
      {
        if (!type) {
          return;
        }

        // The question is kept when the invoice lookup failed, to try again,
        // and when another reply is updating the invoice, which may fail
        if (!!checkOpen.error && isKeepingQuestion(checkOpen.error)) {
          return;
        }

        // The question is kept when the original invoice is still open and
        // could not be posted again, as it has the payment request to answer
        if (!!restoreInvoice.is_unposted) {
          return;
        }

        try {
          await api.deleteMessage(
            ctx.update.message.reply_to_message.chat.id,
            ctx.update.message.reply_to_message.message_id,
          );
        } catch (err) {
          // Ignore errors when deleting
          return;
        }
      }],
    },
    (err, res) => {
      // The invoice can be updated again when this reply is finished
      if (!!res && !!res.lock && !!res.lock.id) {
        updating.delete(res.lock.id);
      }

      return returnResult({reject, resolve}, cbk)(err, res);
    });
  });
};
