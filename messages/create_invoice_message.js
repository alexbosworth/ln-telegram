const {parsePaymentRequest} = require('ln-service');

const {formatDuration} = require('./../interface');
const {formatTokens} = require('./../interface');
const invoiceButtons = require('./invoice_buttons');
const {preventLinks} = require('./../interface');
const {titles} = require('./../interface');

const escape = text => text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\\$&');
const join = arr => arr.filter(n => !!n).join('\n');
const joinWords = arr => arr.filter(n => !!n).join(' ');
const mode = 'MarkdownV2';
const noLinks = text => preventLinks({text}).text;
const oneLine = text => text.replace(/[^\S ]+/g, ' ');
const validFor = n => `- valid for ${n}`;
const validMs = n => Date.parse(n.expires_at) - Date.parse(n.created_at);

/** Create an invoice message

  {
    [from]: <Invoice From Node String>
    request: <BOLT 11 Payment Request String>
  }

  @returns
  {
    markup: <Reply Markup Object>
    mode: <Message Parse Mode String>
    text: <Message Text String>
  }
*/
module.exports = ({from, request}) => {
  // An invoice that shows its node is one of several it can be moved between
  const {markup} = invoiceButtons({is_movable: !!from});

  const details = parsePaymentRequest({request});

  const {description, tokens} = details;

  // The payment request is read back from the second line of the message, so
  // a description must not add lines to the message
  const memo = !description ? '' : `“${oneLine(description)}”`;

  const title = escape(titles.createdInvoicePrefix);
  const amount = escape(formatTokens({tokens}).display);

  // How long the invoice is valid for, from when it was created
  const valid = formatDuration({ms: validMs(details)}).display;

  const text = join([
    joinWords([`${title}${amount}`, escape(memo), escape(validFor(valid))]),
    `\`${escape(request)}\``,
    `${escape(noLinks(from || ''))}`,
  ]);

  return {markup, mode, text};
};
