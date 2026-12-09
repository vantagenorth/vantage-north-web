// Retired pages (Vercel Routing Middleware, no dependencies).
//
// Direct client booking (/book, /pay, reschedule, cancel) and partner booking links
// (book.vantagenorth.ae/{code}) both run. Only the old homepages are retired: they go to /.

const TO_HOME = new Set(['/home-direct', '/true_north_landing_page']);

export const config = {
  // Listed in full: Vercel reads the matcher without running this file.
  matcher: [
    '/home-direct',
    '/home-direct.html',
    '/true_north_landing_page',
    '/true_north_landing_page.html',
  ],
};

export default function middleware(request) {
  const url = new URL(request.url);
  if (url.hostname === 'book.vantagenorth.ae') return;

  const path = url.pathname.replace(/\.html$/, '');
  if (TO_HOME.has(path)) return Response.redirect(new URL('/', url).toString(), 307);
}
