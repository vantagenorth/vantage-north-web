// Shared pieces for the generated pages (projects, compare) and the site-wide footer.
// The footer is also stamped into the hand-written pages between <!-- site-footer:start --> and
// <!-- site-footer:end --> by build.mjs, so edit it here, not in the pages.

export const SITE = 'https://vantagenorth.ae';

export const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function head({ title, description, path, image = `${SITE}/assets/og-image.jpg`, jsonLd = [], extraStyle = '', preloadImage = '' }) {
    const url = `${SITE}${path}`;
    const ld = jsonLd.map((o) => `    <script type="application/ld+json">\n${JSON.stringify(o, null, 2).replace(/</g, '\\u003c')}\n    </script>`).join('\n');
    return `<!DOCTYPE html>
<html lang="en" class="scroll-smooth">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(title)}</title>

    <meta name="description" content="${esc(description)}">
    <link rel="canonical" href="${esc(url)}">
    <meta name="theme-color" content="#FAFAFA">

    <meta property="og:type" content="website">
    <meta property="og:url" content="${esc(url)}">
    <meta property="og:site_name" content="Vantage North">
    <meta property="og:title" content="${esc(title)}">
    <meta property="og:description" content="${esc(description)}">
    <meta property="og:locale" content="en_AE">
    <meta property="og:image" content="${esc(image)}">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${esc(title)}">
    <meta name="twitter:description" content="${esc(description)}">
    <meta name="twitter:image" content="${esc(image)}">
${ld}
    <link rel="icon" type="image/x-icon" href="/favicon.ico">${preloadImage ? `\n    <link rel="preload" as="image" href="${esc(preloadImage)}">` : ''}
    <script src="https://unpkg.com/lucide@1.71.0/dist/umd/lucide.min.js"></script>
    <script src="/pricing.js"></script>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Epilogue:wght@300;400;500;600&family=Urbanist:wght@400;500;600;700&display=swap" rel="stylesheet">
    <style>
        body { background-color: #FAFAFA; color: #000000; font-family: 'Epilogue', sans-serif; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
        h1, h2, h3, h4, .font-heading { font-family: 'Urbanist', sans-serif; }
        @keyframes fadeUp { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
        .animate-fade-up { animation: fadeUp 0.7s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
        .delay-100 { animation-delay: 0.1s; opacity: 0; }
        .delay-200 { animation-delay: 0.2s; opacity: 0; }
        .card-lift { transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.25s ease, box-shadow 0.25s ease; }
        .card-lift:hover { transform: translateY(-2px); border-color: #a3a3a3; box-shadow: 0 12px 32px rgba(0,0,0,0.06); }
        .photo-fallback { background: linear-gradient(135deg, #f5f5f5, #e5e5e5); }
        @media (prefers-reduced-motion: reduce) { .animate-fade-up { animation: none; opacity: 1; } .card-lift:hover { transform: none; } }
${extraStyle}
    </style>
    <!-- Tailwind, prebuilt (see tailwind.config.js). Kept last so it overrides page styles. -->
    <link rel="stylesheet" href="/assets/site.css">
</head>`;
}

const NAV = [
    ['/projects', 'Projects'],
    ['/#what-we-check', 'What we check'],
    ['/#pricing', 'Pricing'],
    ['/compare', 'Why us'],
];

export function header(active = '') {
    const link = (cls) => ([href, label]) =>
        `<a href="${href}" class="${cls}${href === active ? ' text-vnBlack' : ''}"${href === active ? ' aria-current="page"' : ''}>${label}</a>`;
    return `    <header class="border-b border-neutral-200 bg-white sticky top-0 z-30">
        <div class="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
            <div class="flex items-center gap-8">
                <a href="/" class="flex items-center shrink-0">
                    <img src="/logo/vantage_north_logo_light.png" alt="Vantage North" class="h-6 sm:h-7 w-auto">
                </a>
                <nav aria-label="Main" class="hidden md:flex items-center gap-6 text-sm font-medium text-vnDarkGray">
                    ${NAV.map(link('hover:text-vnBlack transition')).join('\n                    ')}
                </nav>
            </div>
            <div class="flex items-center gap-2.5 sm:gap-3 text-sm shrink-0">
                <a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="hidden md:inline-flex px-4 py-2 rounded-full border border-neutral-300 text-vnBlack hover:border-vnBlack transition font-medium whitespace-nowrap">Let's chat</a>
                <a href="/book" class="px-4 py-2 rounded-full bg-vnBlack text-vnWhite hover:bg-neutral-800 transition font-medium whitespace-nowrap">Book now</a>
                <button id="mobileMenuBtn" type="button" aria-label="Toggle navigation menu" aria-expanded="false" aria-controls="mobileNavMenu"
                    class="md:hidden w-9 h-9 rounded-full border border-neutral-300 flex items-center justify-center text-vnBlack hover:border-vnBlack transition">
                    <i data-lucide="menu" class="w-4 h-4"></i>
                </button>
            </div>
        </div>
        <div id="mobileNavMenu" class="hidden md:hidden border-t border-neutral-200 bg-white px-4 py-4 space-y-2">
            <nav aria-label="Mobile" class="flex flex-col space-y-1 text-sm font-medium text-vnDarkGray">
                ${NAV.map(link('px-3 py-2 rounded-xl hover:bg-neutral-100 hover:text-vnBlack transition')).join('\n                ')}
            </nav>
            <div class="pt-2 border-t border-neutral-100">
                <a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="w-full inline-flex items-center justify-center px-4 py-2.5 rounded-full border border-neutral-300 text-vnBlack hover:border-vnBlack transition font-medium text-sm">Let's chat</a>
            </div>
        </div>
    </header>`;
}

const FOOTER_COLUMNS = [
    ['Inspections', [
        ['/book', 'Book an inspection'],
        ['/#pricing', 'Pricing'],
        ['/#what-we-check', 'What we check'],
        ['https://reports.vantagenorth.ae/sample', 'Sample report'],
        ['/savings-calculator', 'Savings calculator'],
    ]],
    ['Projects', [
        ['/projects', 'All projects'],
        ['/projects?stage=handover', 'Handing over now'],
        ['/projects?stage=soon', 'Nearly complete'],
        ['/projects?type=house', 'Villas and townhouses'],
    ]],
    ['Company', [
        ['/compare', 'Why Vantage North'],
        ['/partners', 'For agents and partners'],
        ['/reschedule', 'Reschedule a booking'],
        ['/cancel', 'Cancel a booking'],
        ['/terms', 'Terms'],
    ]],
];

// The year is filled in by the small script at the end, so pages need no script of their own for it.
export const FOOTER = `<!-- site-footer:start (generated by scripts/site/build.mjs; edit scripts/site/partials.mjs) -->
    <footer class="border-t border-neutral-200 bg-white">
        <div class="max-w-6xl mx-auto px-4 sm:px-6 pt-14 pb-8">
            <div class="grid grid-cols-2 md:grid-cols-12 gap-x-6 gap-y-10">
                <div class="col-span-2 md:col-span-4 space-y-4">
                    <a href="/" class="inline-flex"><img src="/logo/vantage_north_logo_light.png" alt="Vantage North" class="h-7 w-auto"></a>
                    <p class="text-sm text-vnDarkGray leading-relaxed max-w-xs">Independent, RERA certified snagging for Dubai apartments, townhouses and villas.</p>
                    <div class="flex flex-wrap items-center gap-2.5 pt-1">
                        <a href="/book" class="px-4 py-2 rounded-full bg-vnBlack text-vnWhite hover:bg-neutral-800 transition text-sm font-medium">Book an inspection</a>
                        <a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-full border border-neutral-300 text-vnBlack hover:border-vnBlack transition text-sm font-medium">Let's chat</a>
                    </div>
                </div>
${FOOTER_COLUMNS.map(([title, links]) => `                <nav aria-label="${title}" class="md:col-span-2">
                    <h2 class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">${title}</h2>
                    <ul class="mt-4 space-y-2.5 text-sm text-vnDarkGray">
${links.map(([href, label]) => `                        <li><a href="${href}" class="hover:text-vnBlack transition">${label}</a></li>`).join('\n')}
                    </ul>
                </nav>`).join('\n')}
                <div class="col-span-2 md:col-span-2">
                    <h2 class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Contact</h2>
                    <ul class="mt-4 space-y-2.5 text-sm text-vnDarkGray">
                        <li><a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="hover:text-vnBlack transition">+971 58 556 5311</a></li>
                        <li><a href="mailto:hello@vantagenorth.ae" class="hover:text-vnBlack transition">hello@vantagenorth.ae</a></li>
                        <li>Dubai, UAE</li>
                    </ul>
                </div>
            </div>
            <div class="mt-12 pt-6 border-t border-neutral-100 text-[11px] text-vnGray">
                <p>&copy; <span id="year">${new Date().getFullYear()}</span> Al Marsad Property Observer L.L.C S.O.C trading as Vantage North · RERA 65910. All rights reserved.</p>
            </div>
        </div>
        <script>document.getElementById('year').textContent = new Date().getFullYear();</script>
    </footer>
    <!-- site-footer:end -->`;

export const MENU_SCRIPT = `        (function () {
            const btn = document.getElementById('mobileMenuBtn');
            const menu = document.getElementById('mobileNavMenu');
            if (!btn || !menu) return;
            btn.addEventListener('click', () => {
                const open = !menu.classList.contains('hidden');
                menu.classList.toggle('hidden', open);
                btn.setAttribute('aria-expanded', String(!open));
            });
        })();`;

// Keeps any "from AED …" text in step with /pricing.js if prices change before the pages are rebuilt.
export const PRICE_SYNC_SCRIPT = `        (function () {
            const P = window.VN_PRICING || {};
            document.querySelectorAll('[data-vn-price]').forEach((el) => {
                const cfg = P[el.dataset.vnPrice];
                const key = el.dataset.vnKey || 'base';
                if (cfg && Number.isFinite(cfg[key])) el.textContent = cfg[key].toLocaleString('en-US');
            });
        })();`;
