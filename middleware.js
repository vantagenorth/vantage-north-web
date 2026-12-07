// Old direct-to-client pages (Vercel Routing Middleware, no dependencies).
//
// Vantage North now takes bookings only through partner agents (book.vantagenorth.ae/{code}).
// The old client booking pages were removed. Anyone who still has one of their links is sent
// to a WhatsApp chat with a message ready to send; other old pages go to the homepage.
//
// book.vantagenorth.ae (partner booking links) is never touched here.

const WHATSAPP_BOOKING =
  'https://wa.me/971585565311?text=' +
  encodeURIComponent("Hi Vantage North, I'd like to book a snagging inspection.");

const TO_WHATSAPP = new Set([
  '/book',
  '/book-classic',
  '/pay',
  '/booking-confirmation',
  '/reschedule',
  '/cancel',
]);

const TO_HOME = new Set(['/savings-calculator', '/home-direct', '/partners', '/true_north_landing_page']);

export const config = {
  // Listed in full: Vercel reads the matcher without running this file.
  matcher: [
    '/book',
    '/book.html',
    '/book-classic',
    '/book-classic.html',
    '/pay',
    '/pay.html',
    '/booking-confirmation',
    '/booking-confirmation.html',
    '/reschedule',
    '/reschedule.html',
    '/cancel',
    '/cancel.html',
    '/savings-calculator',
    '/savings-calculator.html',
    '/home-direct',
    '/home-direct.html',
    '/partners',
    '/partners.html',
    '/true_north_landing_page',
    '/true_north_landing_page.html',
    '/reschedule/:ref*',
    '/cancel/:ref*',
  ],
};

export default function middleware(request) {
  const url = new URL(request.url);
  if (url.hostname === 'book.vantagenorth.ae') return;

  const path = url.pathname.replace(/\.html$/, '').replace(/^\/(reschedule|cancel)\/.*$/, '/$1');
  if (TO_WHATSAPP.has(path)) return Response.redirect(WHATSAPP_BOOKING, 307);
  if (TO_HOME.has(path)) return Response.redirect(new URL('/', url).toString(), 307);
}
