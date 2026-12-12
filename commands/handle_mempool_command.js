const asyncAuto = require('async/auto');
const {getBorderCharacters} = require('table');
const renderTable = require('table').table;
const {returnResult} = require('asyncjs-util');

const {attemptSend} = require('./../interface');
const {checkAccess} = require('./../authentication');
const interaction = require('./../interaction');

const border = getBorderCharacters('void');
const defaultUrl = 'https://mempool.space/api/v1/fees/mempool-blocks';
const feeAsRate = medianFee => `~${Math.ceil(medianFee)}/vByte`;
const fillRatio = vsize => Array(Math.ceil(vsize / 1e6 * 6)).fill('█');
const formatReport = n => `${interaction.mempool_report}\n\n\`\`\`${n}\`\`\``;
const header = ['Wait', 'Fee Rate', 'Filled'];
const {isArray} = Array;
const {isFinite} = Number;
const ok = 200;
const vbytesLimit = 1e6;
const virtualBlocksLimit = 6;
const waitTimeForBlock = n => `${n * 10} min`;

/** Handle the mempool command

  {
    from: <Command From User Id Number>
    id: <Connected User Id Number>
    reply: <Reply Function>
    request: <Request Function>
    [url]: <Mempool Blocks API URL String>
  }

  @returns via cbk or Promise
*/
module.exports = ({from, id, reply, request, url}, cbk) => {
  return new Promise((resolve, reject) => {
    return asyncAuto({
      // Check arguments
      validate: cbk => {
        if (!from) {
          return cbk([400, 'ExpectedFromUserIdNumberForMempoolCommand']);
        }

        if (!reply) {
          return cbk([400, 'ExpectedReplyFunctionToHandleMempoolCommand']);
        }

        if (!request) {
          return cbk([400, 'ExpectedRequestFunctionToHandleMempoolCommand']);
        }

        return cbk();
      },

      // Authenticate the command caller is authorized to this command
      checkAccess: ['validate', ({}, cbk) => checkAccess({from, id}, cbk)],

      // Get block data from mempool.space
      getMempool: ['checkAccess', ({}, cbk) => {
        attemptSend({send: () => reply(interaction.requesting_mempool)});

        return request({
          json: true,
          url: url || defaultUrl,
        },
        (err, response, mempool) => {
          if (
            !!err ||
            !response ||
            response.statusCode !== ok ||
            !isArray(mempool)
          ) {
            return cbk(null, {err: [503, 'ExpectedResponseFromMempoolSpace']});
          }

          return cbk(null, {mempool});
        });
      }],

      // Determine the reply to send to Telegram
      response: ['getMempool', ({getMempool}, cbk) => {
        if (getMempool.err) {
          return cbk(null, interaction.requesting_mempool_failed);
        }

        const blocks = getMempool.mempool
          // A block keeps its place in line when other rows are left out
          .map((block, index) => ({block, place: ++index}))
          // Rows that are not a block size and a fee rate are left out
          .filter(({block}) => !!block)
          .filter(({block}) => isFinite(block.blockVSize))
          .filter(({block}) => isFinite(block.medianFee))
          .filter(({block}) => block.blockVSize >= 0 && block.medianFee >= 0)
          .filter(({block}) => block.blockVSize <= vbytesLimit)
          .slice(Number(), virtualBlocksLimit)
          .map(({block, place}) => {
            return [
              waitTimeForBlock(place),
              feeAsRate(block.medianFee),
              fillRatio(block.blockVSize).join(String()),
            ];
          });

        const chart = renderTable([header].concat(blocks), {
          border,
          singleLine: true,
        });

        return cbk(null, formatReport(chart));
      }],

      // Send response to telegram
      reply: ['response', async ({response}) => await reply(response)],
    },
    returnResult({reject, resolve}, cbk));
  });
};
