/** Send to Telegram, ignoring a failure to send

  {
    send: <Send to Telegram Function>
  }

  @returns via Promise
*/
module.exports = async ({send}) => {
  try {
    return await send();
  } catch (err) {
    // A status or reply that Telegram refuses must not fail the caller
    return;
  }
};
