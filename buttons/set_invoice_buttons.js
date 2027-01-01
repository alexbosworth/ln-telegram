const asyncAuto = require('async/auto');
const {returnResult} = require('asyncjs-util');

const {invoiceButtons} = require('./../messages');

const {isArray} = Array;

/** User pressed a button to show more or fewer buttons on a created invoice

  {
    ctx: <Telegram Context Object>
    [is_more]: <Show The Row Of More Buttons Bool>
    nodes: [{
      from: <Saved Node Name String>
      public_key: <Saved Node Identity Public Key Hex String>
    }]
  }

  @returns via cbk or Promise
*/
module.exports = (args, cbk) => {
  return new Promise((resolve, reject) => {
    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!args.ctx) {
          return cbk([400, 'ExpectedTelegramContextToSetInvoiceButtons']);
        }

        if (!isArray(args.nodes)) {
          return cbk([400, 'ExpectedArrayOfSavedNodesToSetInvoiceButtons']);
        }

        return cbk();
      },

      // Change the buttons of the message
      edit: ['validate', async ({}) => {
        const {message} = args.ctx.update.callback_query;
        const [, other] = args.nodes;

        // An invoice can be moved when there is another node to move it to
        const {markup} = invoiceButtons({
          is_more: args.is_more,
          is_movable: !!other,
        });

        // Post the original message but with the changed buttons
        return await args.ctx.editMessageText(message.text, {
          entities: message.entities,
          reply_markup: markup,
        });
      }],

      // Stop the loading message
      respond: ['validate', async ({}) => {
        return await args.ctx.answerCallbackQuery();
      }],
    },
    returnResult({reject, resolve}, cbk));
  });
};
