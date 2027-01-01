const timeUnits = require('./time_units');

const {ceil} = Math;
const plural = (n, unit) => `${n} ${unit}${n !== 1 ? 's' : ''}`;

/** Format a length of time for display

  {
    ms: <Length of Time Milliseconds Number>
  }

  @returns
  {
    display: <Formatted Length of Time String>
  }
*/
module.exports = ({ms}) => {
  const [smallest] = timeUnits.slice(-1);

  // The largest unit that fits a whole number of times is the one shown
  const whole = timeUnits.find(unit => ms >= unit.ms && !(ms % unit.ms));

  // A time that is not a whole number of any unit is rounded up to minutes
  const unit = whole || smallest;

  return {display: plural(ceil(ms / unit.ms), unit.named)};
};
