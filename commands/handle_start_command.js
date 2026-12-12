const interaction = require('./../interaction');

/** Handle start command

  Syntax of command:

  /start

  {
    from: <Message From User Id Number>
    [id]: <Connected User Id Number>
    reply: <Reply Function>
  }

  @returns via Promise
*/
module.exports = async ({id, reply}) => {
  // Anyone can send this command, so a reply that fails is ignored
  try {
    // Exit early when the bot is already connected
    if (!!id) {
      return await reply(interaction.bot_is_connected);
    }

    return await reply(interaction.start_message);
  } catch (err) {
    return;
  }
};
