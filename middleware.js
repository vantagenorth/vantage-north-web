// Site mode switch (Vercel Routing Middleware, no dependencies).
//
// SITE_MODE (Vercel environment variable):
//   partner (default)  The partner homepage at /. All prices and self-service booking are hidden:
//                      the direct-booking pages below redirect to the homepage, and /api/checkout
//                      refuses new payments. Reschedule, cancel, the payment webhook and the
//                      confirmation page keep working for bookings already made.
//   direct             The old direct-to-client site: / shows home-direct.html and every page is
//                      reachable again, exactly as before.
//
// book.vantagenorth.ae (partner booking links) is never touched here.

const DIRECT_ONLY = new Set([
  '/book',
  '/book.html',
  '/book-classic',
  '/book-classic.html',
  '/pay',
  '/pay.html',
  '/savings-calculator',
  '/savings-calculator.html',
  '/home-direct',
  '/home-direct.html',
  '/partners',
  '/partners.html',
  '/true_north_landing_page.html',
]);

export const config = {
  matcher: [
    '/',
    '/index.html',
    '/book',
    '/book.html',
    '/book-classic',
    '/book-classic.html',
    '/pay',
    '/pay.html',
    '/savings-calculator',
    '/savings-calculator.html',
    '/home-direct',
    '/home-direct.html',
    '/partners',
    '/partners.html',
    '/true_north_landing_page.html',
  ],
};

export default function middleware(request) {
  const url = new URL(request.url);
  if (url.hostname === 'book.vantagenorth.ae') return;

  const mode = (process.env.SITE_MODE || 'partner').toLowerCase();

  if (mode === 'direct') {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(null, {
        headers: { 'x-middleware-rewrite': new URL('/home-direct', url).toString() },
      });
    }
    return;
  }

  if (DIRECT_ONLY.has(url.pathname)) {
    return Response.redirect(new URL('/', url).toString(), 307);
  }
}
