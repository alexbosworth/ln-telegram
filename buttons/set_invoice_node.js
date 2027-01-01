const asyncAuto = require('async/auto');
const {returnResult} = require('asyncjs-util');

const {invoiceButtons} = require('./../messages');

const {isArray} = Array;

/** User pressed a set node invoice button

  {
    ctx: <Telegram Context Object>
    nodes: [{
      from: <Saved Node Name String>
      public_key: <Saved Node Identity Public Key Hex String>
    }]
  }

  @returns via cbk or Promise
*/
module.exports = ({ctx, nodes}, cbk) => {
  return new Promise((resolve, reject) => {
    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!ctx) {
          return cbk([400, 'ExpectedTelegramContextToHandleInvoiceNodePress']);
        }

        if (!isArray(nodes)) {
          return cbk([400, 'ExpectedArrayOfSavedNodesToHandleSetInvoiceNode']);
        }

        return cbk();
      },

      // Add the saved nodes to the message
      edit: ['validate', async ({}) => {
        const {markup} = invoiceButtons({nodes});

        // Post the original message but with move node buttons
        return await ctx.editMessageText(
          ctx.update.callback_query.message.text,
          {
            entities: ctx.update.callback_query.message.entities,
            reply_markup: markup,
          },
        );
      }],

      // Stop the loading message
      respond: ['validate', async ({}) => await ctx.answerCallbackQuery()],
    },
    returnResult({reject, resolve}, cbk));
  });
};
