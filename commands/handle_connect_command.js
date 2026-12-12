const interaction = require('./../interaction');

/** Handle connect command

  Syntax of command:

  /connect

  {
    from: <Message From User Id Number>
    [id]: <Connected User Id Number>
    reply: <Reply Function>
  }

  @returns via Promise
*/
module.exports = async ({from, id, reply}) => {
  // Anyone can send this command, so a reply that fails is ignored
  try {
    if (!!id) {
      return await reply(interaction.bot_is_connected);
    }

    return await reply(`🤖 Connection code is: \`${from}\``);
  } catch (err) {
    return;
  }
};
