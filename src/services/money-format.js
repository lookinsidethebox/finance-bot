// Keep each message's decimal precision while grouping the integer part.
function groupAmount(value) {
  const text = String(value).replace(/[\u00a0\u202f]/g, ' ');
  return text.replace(/^(-?)(\d+)(?=[.,]|$)/, (_, sign, whole) =>
    sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' '));
}

module.exports = { groupAmount };
