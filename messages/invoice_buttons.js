const {InlineKeyboard} = require('grammy');

const {callbackCommands} = require('./../interface');
const {labels} = require('./../interface');

const {cancelInvoice} = callbackCommands;
const {invoiceMessageCancelButtonLabel} = labels;
const {invoiceMessageDescriptionButtonLabel} = labels;
const {invoiceMessageExpiryButtonLabel} = labels;
const {invoiceMessageLessButtonLabel} = labels;
const {invoiceMessageMoreButtonLabel} = labels;
const {invoiceMessageNodeButtonLabel} = labels;
const {invoiceMessageSetTokensButtonLabel} = labels;
const {lessInvoiceButtons} = callbackCommands;
const maxRowButtons = 4;
const {moreInvoiceButtons} = callbackCommands;
const nodeLabel = named => `Node: ${named}`;
const reserved = 2;
const {setInvoiceDescription} = callbackCommands;
const {setInvoiceExpiry} = callbackCommands;
const {setInvoiceNode} = callbackCommands;
const {setInvoiceTokens} = callbackCommands;
const shortId = key => key.slice(0, 46);
const switchNode = id => `${callbackCommands.moveInvoiceNode}${id}`;

/** Buttons for a created invoice message

  {
    [is_more]: <Show The Row Of More Buttons Bool>
    [is_movable]: <Invoice Can Be Moved To Another Node Bool>
    [nodes]: [{
      from: <Saved Node Name String>
      public_key: <Saved Node Identity Public Key Hex String>
    }]
  }

  @returns
  {
    markup: <Reply Markup Object>
  }
*/
module.exports = args => {
  const markup = new InlineKeyboard();

  // The node button opens the list of nodes, and closes a list that is open
  const node = !!args.nodes ? lessInvoiceButtons : setInvoiceNode;

  const hasNode = !!args.nodes || !!args.is_movable;

  const buttons = [
    [invoiceMessageSetTokensButtonLabel, setInvoiceTokens],
    hasNode ? [invoiceMessageNodeButtonLabel, node] : undefined,
    [invoiceMessageDescriptionButtonLabel, setInvoiceDescription],
    [invoiceMessageExpiryButtonLabel, setInvoiceExpiry],
  ];

  const actions = buttons.filter(n => !!n);

  // A more button is only needed when cancel and the rest do not fit a row
  const isFitting = actions.length < maxRowButtons;

  // Cancel and more take two places of a row that does not fit everything
  const count = isFitting ? actions.length : maxRowButtons - reserved;

  // The first row has the same buttons in the same places in every view, so
  // that a second push in the same place cannot land on a different action
  actions.slice(0, count).forEach(([label, command]) => {
    return markup.text(label, command);
  });

  // The more button opens the row of more buttons, and is how to close it
  if (!isFitting && !!args.is_more) {
    markup.text(invoiceMessageLessButtonLabel, lessInvoiceButtons);
  } else if (!isFitting) {
    markup.text(invoiceMessageMoreButtonLabel, moreInvoiceButtons);
  }

  // Cancel is last, where it was before there were more buttons
  markup.text(invoiceMessageCancelButtonLabel, cancelInvoice);

  // Buttons that are not on the first row are shown after a push on more
  if (!isFitting && !!args.is_more) {
    markup.row();

    actions.slice(count).forEach(([label, command]) => {
      return markup.text(label, command);
    });
  }

  // Each node that the invoice can be moved to has a row of its own
  (args.nodes || []).forEach(saved => {
    const move = switchNode(shortId(saved.public_key));

    markup.row();

    return markup.text(nodeLabel(saved.from), move);
  });

  return {markup};
};
