// Writes one event to the function log as a JSON line (visible in Vercel logs).
const MAX_MESSAGE_LENGTH = 1000;

function truncate(value, max = MAX_MESSAGE_LENGTH) {
  if (value === undefined || value === null) return null;
  const str = typeof value === 'string' ? value : String(value);
  return str.length > max ? `${str.slice(0, max)}…` : str;
}

function errorMessageOf(err) {
  if (!err) return null;
  return truncate(err.message || String(err));
}

async function logEvent({ source, event, level = 'info', bookingReference = null, message = null, details = null }) {
  const line = JSON.stringify({
    source,
    event,
    level,
    booking_reference: bookingReference || null,
    message: truncate(message),
    details: details || null,
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

module.exports = { logEvent, errorMessageOf };
