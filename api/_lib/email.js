// Sends one email through Resend. Never throws for a missing key or recipient.
async function sendResendEmail({ to, subject, html }) {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey || !to) {
    return { sent: false, reason: 'RESEND_API_KEY or recipient missing' };
  }
  const from = process.env.RESEND_FROM_EMAIL || 'Vantage North <bookings@vantagenorth.ae>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: Array.isArray(to) ? to : [to], subject, html }),
  });
  const data = await res.json();
  if (!res.ok) {
    return { sent: false, reason: data?.message || JSON.stringify(data) };
  }
  return { sent: true, id: data.id };
}

module.exports = { sendResendEmail };
