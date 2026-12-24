const dns = require('dns').promises;

const TIMEOUT_MS = 2500;
const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA']);

// False only when DNS says for certain that the domain cannot receive email.
// Any timeout or lookup fault returns true, so a DNS problem never blocks a booking.
async function domainAcceptsEmail(email, resolver = dns) {
  const domain = String(email).split('@').pop();

  const lookup = async () => {
    try {
      const mx = await resolver.resolveMx(domain);
      // A single blank host ("null MX") means the domain refuses all email
      if (mx.length) return mx.some((r) => r.exchange && r.exchange !== '.');
    } catch (err) {
      if (err.code === 'ENOTFOUND') return false;
      if (err.code !== 'ENODATA') return true;
    }
    // No MX record: mail falls back to the domain's own address
    const found = await Promise.all(
      [resolver.resolve4(domain), resolver.resolve6(domain)].map((p) =>
        p.then((r) => r.length > 0, (err) => !NO_RECORD.has(err.code))
      )
    );
    return found.some(Boolean);
  };

  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(true), TIMEOUT_MS); });
  try {
    return await Promise.race([lookup(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { domainAcceptsEmail };
