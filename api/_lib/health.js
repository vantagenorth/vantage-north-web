// GET /api/health: which settings the site has, without revealing any values.
module.exports = function handler(req, res) {
  const baseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  return res.status(200).json({
    vercelEnv: process.env.VERCEL_ENV || null,
    hasResendKey: Boolean(process.env.RESEND_API_KEY),
    hasSupabaseUrl: Boolean(baseUrl),
    hasSupabaseServiceKey: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    hasGoogleCalendar: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    hasTurnstileSecret: Boolean(process.env.TURNSTILE_SECRET_KEY),
    hasCronSecret: Boolean(process.env.CRON_SECRET),
  });
};
