const asyncAuto = require('async/auto');
const asyncMap = require('async/map');
const asyncReflect = require('async/reflect');
const asyncRetry = require('async/retry');
const {cancelHodlInvoice} = require('ln-service');
const {createAnchoredTrade} = require('paid-services');
const {decodeTrade} = require('paid-services');
const {getAnchoredTrade} = require('paid-services');
const {getInvoice} = require('ln-service');
const {getWalletInfo} = require('ln-service');
const {returnResult} = require('asyncjs-util');

const {attemptSend} = require('./../interface');
const {callbackCommands} = require('./../interface');
const {failureMessage} = require('./../messages');

const failure = msg => `⚠️ Unexpected error \`${msg}\`. Try again?`;
const {isArray} = Array;
const isBusy = ([code]) => code === 409;
const isGone = ([code]) => code === 410;
const isUnconfirmed = n => !!n.value && !!n.value.is_unconfirmed;
const lost = msg => `⚠️ Unexpected error \`${msg}\`. The trade is no longer for sale.`;
const lookups = {interval: 1000, times: 3};
const moving = new Set();
const partialNodeId = (command, data) => data.slice(command.length);
const split = n => n.split('\n');
const stale = '⚠️ This trade was already moved or canceled.';
const unconfirmed = '⚠️ The trade was moved, but its original may still be for sale. Cancel the original from its message.';

/** User pressed button to update created trade

  {
    ctx: <Telegram Context Object>
    nodes: [{
      public_key: <Public Key Hex String>
    }]
  }

  @returns via cbk or Promise
*/
module.exports = ({ctx, nodes}, cbk) => {
  return new Promise((resolve, reject) => {
    // The id of the trade that this push is moving, once it is moving it
    let held;

    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!ctx) {
          return cbk([400, 'ExpectedTelegramContextToMoveTradeSecret']);
        }

        if (!isArray(nodes)) {
          return cbk([400, 'ExpectedArrayOfNodesToMoveTradeSecret']);
        }

        return cbk();
      },

      // Stop the loading message, which must not stop the move if it fails
      respond: ['validate', async ({}) => {
        return await attemptSend({send: () => ctx.answerCallbackQuery()});
      }],

      // Pull out the trade details
      trade: ['validate', asyncReflect(({}, cbk) => {
        const [title, trade] = split(ctx.update.callback_query.message.text);

        if (!title) {
          return cbk([400, 'ExpectedTradeTitleToMoveTradeNode']);
        }

        if (!trade) {
          return cbk([400, 'ExpectedEncodedTradeToMoveTradeNode']);
        }

        // Make sure the trade is a regular trade-secret
        try {
          decodeTrade({trade});
        } catch (err) {
          return cbk([400, 'ExpectedValidTradeToMoveTradeNode']);
        }

        const {connect} = decodeTrade({trade});

        if (!connect) {
          return cbk([400, 'ExpectedOpenTradeToMoveTradeNode']);
        }

        const {id} = connect;

        if (!id) {
          return cbk([400, 'ExpectedTradeIdToMoveTradeNode']);
        }

        const command = callbackCommands.moveTradeNode;
        const {data} = ctx.update.callback_query;

        const destination = nodes.find(node => {
          return node.public_key.startsWith(partialNodeId(command, data));
        });

        if (!destination) {
          return cbk([400, 'ExpectedKnownDestinationNodeToMoveTradeTo']);
        }

        // Only one push at a time can move a trade
        if (moving.has(id)) {
          return cbk([409, 'TradeMoveAlreadyInProgress']);
        }

        held = id;

        moving.add(id);

        // Fetch the full details of the trade
        return asyncMap(nodes, (node, cbk) => {
          return getAnchoredTrade({id, lnd: node.lnd}, (err, res) => {
            if (!!err) {
              return cbk(err);
            }

            // Exit early when there is no trade on this node
            if (!res.trade) {
              return cbk();
            }

            return cbk(null, {
              lnd: node.lnd,
              public_key: node.public_key,
              trade: res.trade,
            });
          });
        },
        (err, res) => {
          if (!!err) {
            return cbk(err);
          }

          const [found] = res.filter(n => !!n);

          if (!found) {
            return cbk([404, 'FailedToFindRelatedAnchoredTradeToMove']);
          }

          return getInvoice({id, lnd: found.lnd}, (err, res) => {
            if (!!err) {
              return cbk(err);
            }

            // A canceled trade was already moved by an earlier button push
            if (!!res.is_canceled) {
              return cbk([410, 'TradeWasAlreadyMovedOrCanceled']);
            }

            return cbk(null, {
              id,
              description: found.trade.description,
              destination: found.public_key,
              expires_at: found.trade.expires_at,
              lnd: found.lnd,
              move_lnd: destination.lnd,
              secret: found.trade.secret,
              tokens: found.trade.tokens,
            });
          });
        });
      })],

      // Check that the move-to node can be reached before the trade is removed
      checkDestination: ['trade', asyncReflect(({trade}, cbk) => {
        // Exit early when there is no trade to move
        if (!!trade.error) {
          return cbk();
        }

        return getWalletInfo({lnd: trade.value.move_lnd}, err => {
          if (!!err) {
            return cbk([503, 'FailedToReachNodeToMoveTradeTo', {err}]);
          }

          return cbk();
        });
      })],

      // Cancel the anchored invoice
      cancel: [
        'checkDestination',
        'trade',
        asyncReflect(({checkDestination, trade}, cbk) =>
      {
        // Exit early when the trade is not moving
        if (!!checkDestination.error || !!trade.error) {
          return cbk();
        }

        const {id, lnd} = trade.value;

        return cancelHodlInvoice({id, lnd}, err => {
          // Exit early when the trade was canceled
          if (!err) {
            return cbk();
          }

          // A cancel can take effect even though it returned an error, so
          // the trade is looked up again, more than once if that fails
          return asyncRetry(lookups, cbk => {
            return getInvoice({id, lnd}, cbk);
          },
          (error, res) => {
            // Exit early when it is not known if the trade was canceled.
            // The trade is still moved, so that it is sure to be for sale
            // somewhere, and the seller is told to cancel the original. Until
            // then the trade may be for sale on both nodes
            if (!!error) {
              return cbk(null, {is_unconfirmed: true});
            }

            if (!res.is_canceled) {
              return cbk(err);
            }

            return cbk();
          });
        });
      })],

      // Remove the referenced message once the original trade is canceled
      remove: [
        'cancel',
        'checkDestination',
        'trade',
        async ({cancel, checkDestination, trade}) =>
      {
        const isFailed = !!cancel.error || !!checkDestination.error;

        // The message is kept when its trade may still be for sale
        const isKept = isFailed || isUnconfirmed(cancel);

        // A message for a trade that is already gone is removed
        const isStale = !!trade.error && isGone(trade.error);

        // Exit early to keep the message when the trade is not moving
        if (isKept || (!!trade.error && !isStale)) {
          return;
        }

        try {
          return await ctx.deleteMessage();
        } catch (err) {
          // A message that cannot be removed must not stop the move
          return;
        }
      }],

      // Recreate the trade on the move-to node. The trade is canceled before
      // this, so between the two it is not for sale on either node. The
      // listing for the new trade is posted by the caller, not here
      move: [
        'cancel',
        'checkDestination',
        'trade',
        asyncReflect(({cancel, checkDestination, trade}, cbk) =>
      {
        // Exit early when the trade was not removed from its node
        if (!!cancel.error || !!checkDestination.error || !trade.value) {
          return cbk();
        }

        return createAnchoredTrade({
          description: trade.value.description,
          expires_at: trade.value.expires_at,
          lnd: trade.value.move_lnd,
          secret: trade.value.secret,
          tokens: trade.value.tokens,
        },
        cbk);
      })],

      // Put the trade back on its own node when it could not be recreated.
      // A trade that is put back has a new id, so an encoded trade that was
      // shared before the move no longer works
      restore: [
        'cancel',
        'move',
        'trade',
        asyncReflect(({cancel, move, trade}, cbk) =>
      {
        // Exit early when the trade was moved or was never removed
        if (!move.error) {
          return cbk();
        }

        // Exit early when the trade may still be for sale on its own node
        if (isUnconfirmed(cancel)) {
          return cbk();
        }

        return createAnchoredTrade({
          description: trade.value.description,
          expires_at: trade.value.expires_at,
          lnd: trade.value.lnd,
          secret: trade.value.secret,
          tokens: trade.value.tokens,
        },
        cbk);
      })],

      // Post about a failure to cancel, recreate, or get the trade
      failure: [
        'cancel',
        'checkDestination',
        'move',
        'restore',
        'trade',
        async ({cancel, checkDestination, move, restore, trade}) =>
      {
        const failed = cancel.error || checkDestination.error || move.error;

        const error = failed || trade.error;

        // Exit early when the original trade may still be for sale
        if (!error && isUnconfirmed(cancel)) {
          return await ctx.reply(unconfirmed, failureMessage({}).actions);
        }

        // Exit early when the trade was moved
        if (!error) {
          return;
        }

        // Exit early when another push is moving the trade
        if (!!trade.error && isBusy(trade.error)) {
          return;
        }

        // Exit early when the trade was already moved or canceled
        if (!!trade.error && isGone(trade.error)) {
          return await ctx.reply(stale, failureMessage({}).actions);
        }

        const [, message] = error;

        // A trade that could not be put back on its node is gone
        const text = !!restore.error ? lost(message) : failure(message);

        return await ctx.reply(text, failureMessage({}).actions);
      }],
    },
    (err, res) => {
      // The trade can be moved again when this push is finished
      if (!!held) {
        moving.delete(held);
      }

      return returnResult({reject, resolve}, cbk)(err, res);
    });
  });
};
