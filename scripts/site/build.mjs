// Builds the static Projects section, the /compare page and the site-wide footer. No serverless functions.
//
//   node scripts/site/build.mjs
//
// Then rebuild Tailwind (see tailwind.config.js) and commit the output.
// Project data comes from data/projects.json; refresh it with scripts/site/fetch-projects.mjs.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { SITE, esc, head, header, FOOTER, MENU_SCRIPT, PRICE_SYNC_SCRIPT } from './partials.mjs';
import { FAQ_ITEMS } from './sections/faq-items.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const write = (p, s) => { mkdirSync(dirname(join(ROOT, p)), { recursive: true }); writeFileSync(join(ROOT, p), s); };

// ---------- Rules for what gets published ----------
export const RULES = {
    minCompletion: 90,        // 90-100% complete
    maxAgeDays: 183,          // completion date no more than ~6 months ago
    maxPublished: 150,        // Andy: no more than 100-200 at once
    photoHost: 'supabase.co/storage/v1/object/public/project-photos/',
};

// ---------- Prices (from /pricing.js, the same table the homepage and /book use) ----------
const sandbox = { window: {} };
vm.runInNewContext(read('pricing.js'), sandbox);
const PRICING = sandbox.window.VN_PRICING;
const aed = (n) => Number(n).toLocaleString('en-US');

const TYPE_INFO = {
    Apartment: { plural: 'Apartments', noun: 'apartment', included: (c) => `up to ${c.includedBeds} bedroom and ${c.includedBaths} bathrooms` },
    Townhouse: { plural: 'Townhouses', noun: 'townhouse', included: (c) => `up to ${c.includedBeds} bedrooms and ${c.includedBaths} bathrooms` },
    Villa: { plural: 'Villas', noun: 'villa', included: (c) => `up to ${c.includedBeds} bedrooms and ${c.includedBaths} bathrooms` },
};

// ---------- Data ----------
// Some developer names are stored in capitals ("DUBAI HILLS ESTATE"); show them in title case.
const tidyDeveloper = (s) => {
    const v = String(s || '').replace(/\s+/g, ' ').trim();
    return v && v === v.toUpperCase() ? v.toLowerCase().replace(/\b(\p{L})/gu, (c) => c.toUpperCase()).replace(/\bL\.?l\.?c\b/gi, 'LLC') : v;
};
const cleanName = (s) => String(s || '').normalize('NFC').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim();
const slugify = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
const STOP = new Set(['by', 'the', 'at', 'residence', 'residences', 'tower', 'towers', 'and']);
const tokens = (s) => new Set(slugify(s).split('-').map((t) => ROMAN[t] || t).filter((t) => t && !STOP.has(t)));
const firstWord = (s) => slugify(s).split('-').find((t) => !['the', 'jumeirah'].includes(t)) || '';
const subset = (a, b) => [...a].every((t) => b.has(t));

function selectProjects(rows, today = new Date()) {
    const cutoff = new Date(today.getTime() - RULES.maxAgeDays * 864e5).toISOString().slice(0, 10);
    let list = rows
        .map((r) => ({ ...r, name: cleanName(r.name), developer: tidyDeveloper(r.developer), completion: Number(r.completion_percentage) }))
        .filter((r) => r.name && TYPE_INFO[r.property_type] && PRICING[r.property_type])
        .filter((r) => r.completion >= RULES.minCompletion && r.completion_date && r.completion_date >= cutoff)
        .filter((r) => (r.photo_url || '').includes(RULES.photoHost));

    // The project list holds some towers twice (one copy matched to DLD records, one not), e.g.
    // "Riviera 58" and "Azizi Riviera 58". Drop the unmatched copy when its name is contained in a matched one
    // with the same developer or area.
    const matched = list.filter((r) => r.dld_slug);
    list = list.filter((r) => r.dld_slug || !matched.some((m) => {
        const a = tokens(r.name), b = tokens(m.name);
        const near = firstWord(r.developer) === firstWord(m.developer) || firstWord(r.area) === firstWord(m.area);
        return near && (subset(a, b) || subset(b, a));
    }));

    // Nearly complete ("Pitch") first, most complete first; then handovers, most recent first.
    const soon = list.filter((r) => r.completion < 100).sort((a, b) => b.completion - a.completion || a.name.localeCompare(b.name));
    const handover = list.filter((r) => r.completion >= 100).sort((a, b) => b.completion_date.localeCompare(a.completion_date) || a.name.localeCompare(b.name));
    list = [...soon, ...handover].slice(0, RULES.maxPublished);

    const used = new Set();
    for (const r of list) {
        let slug = slugify(r.name);
        if (used.has(slug)) slug = `${slug}-${slugify(r.area)}`;
        while (used.has(slug)) slug += '-2';
        used.add(slug);
        r.slug = slug;
        r.stage = r.completion >= 100 ? 'handover' : 'soon';
    }
    return list;
}

// ---------- Small render helpers ----------
const icon = (name, cls = 'w-4 h-4') => `<i data-lucide="${name}" class="${cls}" aria-hidden="true"></i>`;
const pct = (n) => (n >= 100 ? '100' : n.toFixed(Number.isInteger(n) ? 0 : 1).replace(/\.0$/, ''));
const stageLabel = (r) => (r.stage === 'handover' ? 'Handing over' : 'Nearly complete');
const stageBadge = (r, extra = '') => r.stage === 'handover'
    ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-urbanist font-semibold ${extra}">${icon('key-round', 'w-3 h-3')}Handing over</span>`
    : `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white text-vnBlack border border-neutral-200 text-[11px] font-urbanist font-semibold ${extra}">${icon('hard-hat', 'w-3 h-3')}Nearly complete</span>`;
const bar = (r, h = 'h-1.5') => `<div class="${h} w-full rounded-full bg-neutral-100 overflow-hidden" role="presentation"><div class="h-full rounded-full ${r.stage === 'handover' ? 'bg-emerald-500' : 'bg-vnBlack'}" style="width:${Math.min(100, r.completion)}%"></div></div>`;
const priceSpan = (type, key = 'base') => `<span data-vn-price="${type}"${key !== 'base' ? ` data-vn-key="${key}"` : ''}>${aed(PRICING[type][key])}</span>`;
const bookHref = (r) => `/book?${new URLSearchParams({ project: r.id, type: r.property_type })}`;
const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const img = (r, cls, { eager = false, sizes = '(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw' } = {}) =>
    `<img src="${esc(r.photo_url)}" alt="${esc(r.name)}, ${esc(r.area)}" class="${cls}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" sizes="${sizes}" onerror="this.remove()">`;

function card(r) {
    const search = [r.name, r.area, r.developer].join(' ').toLowerCase();
    return `                <a href="/projects/${r.slug}" class="project-card card-lift group bg-white border border-neutral-200 rounded-3xl overflow-hidden flex flex-col" data-stage="${r.stage}" data-type="${r.property_type}" data-search="${esc(search)}">
                    <div class="relative aspect-[4/3] photo-fallback overflow-hidden">
                        ${img(r, 'absolute inset-0 w-full h-full object-cover')}
                        <div class="absolute top-3 left-3">${stageBadge(r, 'shadow-sm')}</div>
                    </div>
                    <div class="p-5 flex flex-col gap-3 flex-grow">
                        <div>
                            <h3 class="text-lg font-bold leading-tight text-vnBlack group-hover:underline underline-offset-4">${esc(r.name)}</h3>
                            <p class="text-xs text-vnGray mt-1">${esc(r.area)} · ${esc(TYPE_INFO[r.property_type].plural)}</p>
                        </div>
                        <div class="space-y-1.5">
                            <div class="flex items-center justify-between text-xs"><span class="text-vnGray">Construction</span><span class="font-semibold text-vnBlack">${pct(r.completion)}% complete</span></div>
                            ${bar(r)}
                        </div>
                        <div class="mt-auto pt-3 border-t border-neutral-100 flex items-center justify-between">
                            <span class="text-sm text-vnDarkGray">Snagging from <strong class="text-vnBlack font-semibold">AED ${priceSpan(r.property_type)}</strong></span>
                            ${icon('arrow-right', 'w-4 h-4 text-vnGray group-hover:text-vnBlack transition')}
                        </div>
                    </div>
                </a>`;
}

function page({ title, description, path, active, jsonLd, body, script = '', extraStyle = '', preloadImage = '' }) {
    return `${head({ title, description, path, jsonLd, extraStyle, preloadImage })}
<body class="min-h-screen flex flex-col justify-between bg-vnBg text-vnBlack selection:bg-vnBlack selection:text-vnWhite">

${header(active)}

${body}

    ${FOOTER}

    <script>
        if (window.lucide) lucide.createIcons();
${MENU_SCRIPT}
${PRICE_SYNC_SCRIPT}
${script}
    </script>
</body>
</html>
`;
}

const BUSINESS = { '@type': 'ProfessionalService', '@id': `${SITE}/#business`, name: 'Vantage North', url: `${SITE}/` };

// ---------- /projects ----------
function projectsIndex(list) {
    const counts = { all: list.length, handover: list.filter((r) => r.stage === 'handover').length, soon: list.filter((r) => r.stage === 'soon').length };
    const chip = (group, value, label, n) => `<button type="button" class="filter-chip px-4 py-2 rounded-full border text-sm font-medium transition whitespace-nowrap" data-group="${group}" data-value="${value}">${label}${n != null ? ` <span class="chip-count opacity-60">${n}</span>` : ''}</button>`;
    const body = `    <main class="flex-grow pt-14 sm:pt-20 pb-24 px-4 sm:px-6">
        <section class="max-w-6xl mx-auto">
            <div class="max-w-3xl animate-fade-up">
                <span class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Projects</span>
                <h1 class="text-4xl sm:text-5xl font-bold tracking-tight text-vnBlack mt-2">Snagging for Dubai's newest handovers</h1>
                <p class="text-base sm:text-lg text-vnDarkGray mt-4 leading-relaxed">Off-plan projects that are handing over now or are 90% built. Find yours to see what we check and what your inspection costs.</p>
            </div>

            <div class="mt-10 space-y-4 animate-fade-up delay-100">
                <label class="relative block max-w-xl">
                    <span class="sr-only">Search projects</span>
                    ${icon('search', 'absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-vnGray')}
                    <input id="projectSearch" type="search" autocomplete="off" placeholder="Search project, area or developer"
                        class="w-full pl-11 pr-4 py-3 rounded-full border border-neutral-300 bg-white text-base focus:outline-none focus:border-vnBlack">
                </label>
                <div class="flex flex-wrap gap-2" role="group" aria-label="Stage">
                    ${chip('stage', 'all', 'All', counts.all)}
                    ${chip('stage', 'handover', 'Handing over', counts.handover)}
                    ${chip('stage', 'soon', 'Nearly complete', counts.soon)}
                    <span class="w-px bg-neutral-200 mx-1 hidden sm:block" aria-hidden="true"></span>
                    ${chip('type', 'all', 'All types')}
                    ${chip('type', 'Apartment', 'Apartments')}
                    ${chip('type', 'house', 'Villas and townhouses')}
                </div>
            </div>

            <p id="resultCount" class="mt-8 text-sm text-vnGray" aria-live="polite">${list.length} projects</p>
            <div id="projectGrid" class="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
${list.map(card).join('\n')}
            </div>

            <div id="moreWrap" class="mt-10 flex flex-col items-center gap-2">
                <button id="showMore" type="button" class="px-6 py-3 rounded-full border border-neutral-300 bg-white hover:border-vnBlack transition text-sm font-medium">Show more projects</button>
                <p id="shownCount" class="text-xs text-vnGray"></p>
            </div>

            <div id="emptyState" class="hidden mt-6 bg-white border border-neutral-200 rounded-3xl p-8 text-center">
                <h2 class="text-xl font-bold">Can't see your project?</h2>
                <p class="text-sm text-vnDarkGray mt-2 max-w-md mx-auto">We inspect every new build in Dubai, listed here or not. Book online and type your project in, or message us.</p>
                <div class="mt-5 flex flex-wrap justify-center gap-3">
                    <a href="/book" class="px-5 py-2.5 rounded-full bg-vnBlack text-vnWhite hover:bg-neutral-800 transition text-sm font-medium">Book now</a>
                    <a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="px-5 py-2.5 rounded-full border border-neutral-300 hover:border-vnBlack transition text-sm font-medium">Let's chat</a>
                </div>
            </div>

            <div class="mt-16 grid md:grid-cols-3 gap-5">
                ${['Apartment', 'Townhouse', 'Villa'].map((t) => `<div class="bg-white border border-neutral-200 rounded-3xl p-6">
                    <p class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">${TYPE_INFO[t].plural}</p>
                    <p class="text-3xl font-bold font-urbanist mt-2">AED ${priceSpan(t)}</p>
                    <p class="text-sm text-vnDarkGray mt-2">Covers ${TYPE_INFO[t].included(PRICING[t])}.${t === 'Apartment' ? ` Studios AED ${priceSpan('Studio')}.` : ''}</p>
                </div>`).join('\n                ')}
            </div>
            <p class="mt-6 text-xs text-vnGray max-w-3xl">Construction progress is from the Dubai Land Department project register (DLD open data) and can lag the site by a few weeks. Photos are the developers' marketing images. Not sure which project you're in? <a href="/book" class="underline hover:text-vnBlack">Book online</a> and type it in.</p>
        </section>
    </main>`;

    const script = `        (function () {
            const cards = Array.from(document.querySelectorAll('.project-card'));
            const chips = Array.from(document.querySelectorAll('.filter-chip'));
            const input = document.getElementById('projectSearch');
            const count = document.getElementById('resultCount');
            const empty = document.getElementById('emptyState');
            const q = new URLSearchParams(location.search);
            const state = { stage: ['handover', 'soon'].includes(q.get('stage')) ? q.get('stage') : 'all',
                            type: ['Apartment', 'house'].includes(q.get('type')) ? q.get('type') : 'all', text: q.get('q') || '' };
            input.value = state.text;
            // Shows the first PAGE matches, then the next PAGE each time "Show more" is tapped or scrolled into view.
            const PAGE = 24;
            let limit = PAGE;
            const moreWrap = document.getElementById('moreWrap');
            const moreBtn = document.getElementById('showMore');
            const shownCount = document.getElementById('shownCount');
            let matches = 0;
            function apply(resetPage = true) {
                if (resetPage) limit = PAGE;
                const words = state.text.toLowerCase().split(/\\s+/).filter(Boolean);
                let shown = 0;
                matches = 0;
                cards.forEach((c) => {
                    const t = c.dataset.type;
                    const ok = (state.stage === 'all' || c.dataset.stage === state.stage)
                        && (state.type === 'all' || (state.type === 'house' ? t !== 'Apartment' : t === state.type))
                        && words.every((w) => c.dataset.search.includes(w));
                    if (ok) matches++;
                    const visible = ok && matches <= limit;
                    c.classList.toggle('hidden', !visible);
                    if (visible) shown++;
                });
                moreWrap.classList.toggle('hidden', matches <= limit);
                shownCount.textContent = 'Showing ' + shown + ' of ' + matches;
                chips.forEach((b) => {
                    const on = state[b.dataset.group] === b.dataset.value;
                    b.setAttribute('aria-pressed', String(on));
                    b.classList.toggle('bg-vnBlack', on); b.classList.toggle('text-vnWhite', on); b.classList.toggle('border-vnBlack', on);
                    b.classList.toggle('bg-white', !on); b.classList.toggle('border-neutral-300', !on); b.classList.toggle('hover:border-vnBlack', !on);
                });
                count.textContent = matches === 1 ? '1 project' : matches + ' projects';
                empty.classList.toggle('hidden', matches > 0 && !words.length);
                const p = new URLSearchParams();
                if (state.stage !== 'all') p.set('stage', state.stage);
                if (state.type !== 'all') p.set('type', state.type);
                if (state.text) p.set('q', state.text);
                history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : ''));
            }
            chips.forEach((b) => b.addEventListener('click', () => { state[b.dataset.group] = b.dataset.value; apply(); }));
            input.addEventListener('input', () => { state.text = input.value.trim(); apply(); });
            const more = () => { if (matches > limit) { limit += PAGE; apply(false); } };
            moreBtn.addEventListener('click', more);
            // Load the next page when the button scrolls into view.
            if ('IntersectionObserver' in window) {
                new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) more(); }, { rootMargin: '400px 0px' }).observe(moreWrap);
            }
            apply();
        })();`;

    return page({
        title: 'New Dubai Projects Handing Over | Snagging Prices | Vantage North',
        description: `Snagging inspections for ${list.length} Dubai off-plan projects handing over now or over 90% built. See construction progress and your inspection price.`,
        path: '/projects',
        active: '/projects',
        jsonLd: [{
            '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Dubai projects handing over', url: `${SITE}/projects`,
            mainEntity: { '@type': 'ItemList', numberOfItems: list.length, itemListElement: list.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/projects/${r.slug}`, name: r.name })) },
        }],
        body, script,
    });
}

// ---------- /projects/<slug> ----------
const CHECKS = {
    Apartment: [
        ['droplets', 'Water and leaks', 'Bathrooms, kitchen, AC drain lines and balcony drainage, tested with water and a moisture meter.'],
        ['thermometer-sun', 'Thermal imaging', 'Hidden leaks, missing insulation and hot electrical points behind walls and ceilings.'],
        ['plug-zap', 'Electrical', 'Every socket, switch and light, plus the DB board, earthing and RCD tests.'],
        ['air-vent', 'AC and ventilation', 'Cooling, airflow, condensate drainage and noise in every room.'],
        ['door-open', 'Doors, windows and glazing', 'Alignment, seals, locks, balcony doors and scratches on glass and frames.'],
        ['paintbrush', 'Finishes', 'Tiles, grout, paint, joinery, kitchen cabinets and worktops.'],
    ],
    house: [
        ['droplets', 'Water and leaks', 'Every bathroom, kitchen, roof terrace, AC drains and garden irrigation points.'],
        ['thermometer-sun', 'Thermal imaging', 'Roofs, walls and ceilings for hidden moisture, missing insulation and hot spots.'],
        ['plug-zap', 'Electrical', 'Sockets, switches, lighting, DB boards, earthing and outdoor power.'],
        ['air-vent', 'AC and ventilation', 'Each AC zone for cooling, airflow, drainage and noise.'],
        ['house', 'Outside and structure', 'Facade, boundary walls, paving, gates, roof and visible cracks.'],
        ['paintbrush', 'Finishes', 'Tiles, grout, paint, stairs, balustrades, joinery and fitted kitchen.'],
    ],
};

function projectPage(r, list) {
    const t = TYPE_INFO[r.property_type];
    const cfg = PRICING[r.property_type];
    const checks = CHECKS[r.property_type === 'Apartment' ? 'Apartment' : 'house'];
    const related = [
        ...list.filter((o) => o !== r && o.area === r.area),
        ...list.filter((o) => o !== r && o.area !== r.area && firstWord(o.area) === firstWord(r.area)),
        ...list.filter((o) => o !== r && o.property_type === r.property_type && o.stage === r.stage),
    ].filter((o, i, a) => a.indexOf(o) === i).slice(0, 3);
    const progressText = r.stage === 'handover'
        ? `Construction is complete and the developer is handing over. This is the time to snag, before you sign for the keys.`
        : `Construction is ${pct(r.completion)}% complete, so handover is close. Book now and we'll inspect as soon as the developer invites you to.`;
    const data = r.data_through ? `Dubai Land Department project register, data to ${fmtDate(r.data_through)}` : 'Dubai Land Department project register';

    const body = `    <main class="flex-grow pt-8 sm:pt-12 pb-24 px-4 sm:px-6">
        <article class="max-w-6xl mx-auto">
            <nav aria-label="Breadcrumb" class="text-xs text-vnGray flex flex-wrap items-center gap-1.5">
                <a href="/projects" class="hover:text-vnBlack underline-offset-4 hover:underline">Projects</a>
                ${icon('chevron-right', 'w-3 h-3')}
                <span>${esc(r.area)}</span>
            </nav>

            <div class="mt-5 grid lg:grid-cols-12 gap-6 lg:gap-10 items-start">
                <div class="lg:col-span-7 space-y-6">
                    <div class="relative aspect-[16/10] rounded-3xl overflow-hidden photo-fallback border border-neutral-200">
                        ${img(r, 'absolute inset-0 w-full h-full object-cover', { eager: true, sizes: '(min-width: 1024px) 60vw, 100vw' })}
                        <div class="absolute top-4 left-4">${stageBadge(r, 'shadow-sm')}</div>
                    </div>
                    <div>
                        <h1 class="text-3xl sm:text-4xl font-bold tracking-tight">${esc(r.name)} snagging inspection</h1>
                        <p class="text-vnDarkGray mt-2">${esc(t.plural)} in ${esc(r.area)}${r.developer ? ` by ${esc(r.developer)}` : ''}</p>
                    </div>
                </div>

                <aside class="lg:col-span-5 space-y-5 lg:sticky lg:top-24">
                    <div class="bg-white border border-neutral-200 rounded-3xl p-6 sm:p-7">
                        <p class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">${esc(t.noun)} snagging from</p>
                        <p class="mt-1 font-urbanist"><span class="text-4xl font-bold">AED ${priceSpan(r.property_type)}</span></p>
                        <p class="text-sm text-vnDarkGray mt-2">Covers ${t.included(cfg)}. Each extra room AED ${priceSpan(r.property_type, 'extraRoom')}.${r.property_type === 'Apartment' ? ` Studios AED ${priceSpan('Studio')}.` : ''}</p>
                        <ul class="mt-4 space-y-2 text-sm text-vnDarkGray">
                            <li class="flex gap-2">${icon('check', 'w-4 h-4 mt-0.5 shrink-0 text-emerald-600')}<span>Digital report the same day, as we leave</span></li>
                            <li class="flex gap-2">${icon('check', 'w-4 h-4 mt-0.5 shrink-0 text-emerald-600')}<span>Re-check after the developer's fixes, AED ${priceSpan(r.property_type, 'recheck')} if added at booking</span></li>
                            <li class="flex gap-2">${icon('check', 'w-4 h-4 mt-0.5 shrink-0 text-emerald-600')}<span>Fully certified &amp; insured, independent of developers</span></li>
                        </ul>
                        <a href="${bookHref(r)}" class="mt-6 w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-full bg-vnBlack text-vnWhite hover:bg-neutral-800 transition font-medium">Book now ${icon('arrow-right', 'w-4 h-4')}</a>
                        <a href="https://wa.me/971585565311?text=${encodeURIComponent(`Hi, I'd like a snagging inspection at ${r.name}.`)}" target="_blank" rel="noopener noreferrer" class="mt-2.5 w-full inline-flex items-center justify-center px-5 py-3 rounded-full border border-neutral-300 hover:border-vnBlack transition font-medium text-sm">Ask a question on WhatsApp</a>
                    </div>

                    <div class="bg-white border border-neutral-200 rounded-3xl p-6 sm:p-7">
                        <div class="flex items-end justify-between">
                            <p class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Construction progress</p>
                            <p class="text-3xl font-bold font-urbanist">${pct(r.completion)}%</p>
                        </div>
                        <div class="mt-3">${bar(r, 'h-2')}</div>
                        <p class="text-sm text-vnDarkGray mt-4 leading-relaxed">${progressText}</p>
                        <p class="text-[11px] text-vnGray mt-3">Source: ${esc(data)}.</p>
                    </div>
                </aside>
            </div>

            <section class="mt-16" aria-labelledby="checks">
                <h2 id="checks" class="text-2xl sm:text-3xl font-bold tracking-tight">What we check in your ${esc(t.noun)}</h2>
                <p class="text-vnDarkGray mt-2 max-w-2xl">New builds in Dubai almost always have defects at handover. We find them before you accept the keys, and your report tells the developer exactly what to fix.</p>
                <div class="mt-8 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
${checks.map(([ic, h, p]) => `                    <div class="bg-white border border-neutral-200 rounded-2xl p-5">
                        <div class="w-10 h-10 rounded-xl bg-neutral-100 flex items-center justify-center">${icon(ic, 'w-5 h-5')}</div>
                        <h3 class="text-base font-bold mt-4">${h}</h3>
                        <p class="text-sm text-vnDarkGray mt-1.5 leading-relaxed">${p}</p>
                    </div>`).join('\n')}
                </div>
                <div class="mt-8 flex flex-wrap gap-3">
                    <a href="${bookHref(r)}" class="px-5 py-2.5 rounded-full bg-vnBlack text-vnWhite hover:bg-neutral-800 transition text-sm font-medium">Book your inspection</a>
                    <a href="https://reports.vantagenorth.ae/sample" target="_blank" rel="noopener" class="px-5 py-2.5 rounded-full border border-neutral-300 hover:border-vnBlack transition text-sm font-medium">View a sample report</a>
                </div>
            </section>
${related.length ? `
            <section class="mt-20" aria-labelledby="related">
                <div class="flex items-end justify-between gap-4">
                    <h2 id="related" class="text-2xl font-bold tracking-tight">More projects ${related.every((o) => o.area === r.area) ? `in ${esc(r.area)}` : 'handing over'}</h2>
                    <a href="/projects" class="text-sm font-medium underline underline-offset-4 hover:text-vnDarkGray whitespace-nowrap">All projects</a>
                </div>
                <div class="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
${related.map(card).join('\n')}
                </div>
            </section>` : ''}
        </article>
    </main>`;

    return page({
        title: `${r.name} Snagging Inspection | ${r.area} | Vantage North`,
        description: `Snagging for ${r.name}, ${r.area}${r.developer ? ` by ${r.developer}` : ''}. ${pct(r.completion)}% complete. ${t.plural} from AED ${aed(cfg.base)}, with a same-day digital report.`,
        path: `/projects/${r.slug}`,
        active: '/projects',
        preloadImage: r.photo_url,
        jsonLd: [
            {
                '@context': 'https://schema.org', '@type': 'Service', name: `${r.name} snagging inspection`, serviceType: 'Property snagging inspection',
                provider: BUSINESS, areaServed: { '@type': 'Place', name: `${r.area}, Dubai` }, image: r.photo_url, url: `${SITE}/projects/${r.slug}`,
                offers: { '@type': 'Offer', priceCurrency: 'AED', price: String(cfg.base), url: `${SITE}${bookHref(r)}` },
            },
            {
                '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'Projects', item: `${SITE}/projects` },
                    { '@type': 'ListItem', position: 2, name: r.name, item: `${SITE}/projects/${r.slug}` },
                ],
            },
        ],
        body,
    });
}

// ---------- /compare ----------
// Andy's table (2026-12-09). Report turnaround confirmed by Andy: same day, as we leave the property.
const COMPARE_ROWS = [
    ['Price', 'Quote by WhatsApp or email', 'Shown upfront, one click to book', 'badge-dollar-sign'],
    ['Discounts', 'Inflated price, then “discount”', 'One honest price', 'tag'],
    ['Booking', 'Days of back and forth', 'Booked in about a minute', 'calendar-check'],
    ['Re-check', 'AED 450+', `From AED ${aed(PRICING.Apartment.recheck)}, added at booking`, 'rotate-ccw'],
    ['Who inspects', 'Whoever’s on shift', 'The owner, every time', 'user-check'],
    ['Report', 'Same day or <span class="whitespace-nowrap">24–48h</span>', 'Same day, as we leave the property', 'file-text'],
];

function comparePage() {
    const body = `    <main class="flex-grow pt-14 sm:pt-20 pb-24 px-4 sm:px-6">
        <section class="max-w-5xl mx-auto">
            <div class="max-w-3xl animate-fade-up">
                <span class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Why Vantage North</span>
                <h1 class="text-4xl sm:text-5xl font-bold tracking-tight mt-2">Snagging without the runaround</h1>
                <p class="text-base sm:text-lg text-vnDarkGray mt-4 leading-relaxed">How booking with us compares to the typical snagging company in Dubai.</p>
            </div>

            <!-- One table on every screen size; on phones it tightens up and drops the icons. -->
            <div class="mt-10 sm:mt-12 bg-white border border-neutral-200 rounded-2xl sm:rounded-3xl overflow-hidden animate-fade-up delay-100">
                <table class="w-full table-fixed text-left">
                    <caption class="sr-only">Typical Dubai snagging company compared with Vantage North</caption>
                    <colgroup><col class="w-[24%] sm:w-1/4"><col class="w-[36%] sm:w-[37.5%]"><col class="w-[40%] sm:w-[37.5%]"></colgroup>
                    <thead>
                        <tr class="border-b border-neutral-200">
                            <th scope="col" class="px-3 sm:px-6 py-4 sm:py-5"><span class="sr-only">Compared on</span></th>
                            <th scope="col" class="px-3 sm:px-6 py-4 sm:py-5 text-[13px] sm:text-sm font-semibold text-vnGray font-urbanist">Typical</th>
                            <th scope="col" class="px-3 sm:px-6 py-4 sm:py-5 bg-vnBlack text-vnWhite"><img src="/logo/vantage_north_logo_dark.png" alt="Vantage North" class="h-3.5 sm:h-5 w-auto max-w-full"></th>
                        </tr>
                    </thead>
                    <tbody>
${COMPARE_ROWS.map(([k, typ, vn, ic], i) => `                        <tr class="${i ? 'border-t border-neutral-100' : ''} align-top">
                            <th scope="row" class="px-3 sm:px-6 py-4 sm:py-5 text-[13px] sm:text-sm font-semibold text-vnBlack font-urbanist"><span class="inline-flex items-start gap-2.5"><span class="hidden sm:inline-flex mt-0.5">${icon(ic, 'w-4 h-4 text-vnGray')}</span><span>${k}</span></span></th>
                            <td class="px-3 sm:px-6 py-4 sm:py-5 text-[13px] sm:text-sm text-vnGray leading-snug"><span class="inline-flex items-start gap-2"><span class="hidden sm:inline-flex mt-0.5">${icon('x', 'w-4 h-4 shrink-0 text-neutral-400')}</span><span>${typ}</span></span></td>
                            <td class="px-3 sm:px-6 py-4 sm:py-5 text-[13px] sm:text-sm font-medium text-vnBlack bg-neutral-50 leading-snug"><span class="inline-flex items-start gap-2"><span class="hidden sm:inline-flex mt-0.5">${icon('check', 'w-4 h-4 shrink-0 text-emerald-600')}</span><span>${vn}</span></span></td>
                        </tr>`).join('\n')}
                    </tbody>
                </table>
            </div>

            <div class="mt-12 bg-vnBlack text-vnWhite rounded-3xl p-8 sm:p-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div>
                    <h2 class="text-2xl sm:text-3xl font-bold">See your price in seconds</h2>
                    <p class="text-sm text-neutral-300 mt-2">Apartments from AED ${priceSpan('Apartment')}, townhouses from AED ${priceSpan('Townhouse')}, villas from AED ${priceSpan('Villa')}.</p>
                </div>
                <div class="flex flex-wrap gap-3 shrink-0">
                    <a href="/book" class="px-5 py-3 rounded-full bg-vnWhite text-vnBlack hover:bg-neutral-200 transition text-sm font-medium">Book now</a>
                    <a href="https://reports.vantagenorth.ae/sample" target="_blank" rel="noopener" class="px-5 py-3 rounded-full border border-neutral-600 hover:border-vnWhite transition text-sm font-medium">View a sample report</a>
                </div>
            </div>
            <p class="mt-6 text-sm text-vnDarkGray">Buying in a new project? <a href="/projects" class="underline underline-offset-4 hover:text-vnBlack">Find it in our projects list</a>.</p>
        </section>
    </main>`;
    return page({
        title: 'Vantage North vs Typical Snagging Companies in Dubai',
        description: 'Upfront prices, booking in a minute, a cheaper re-check and the owner inspecting every property. How Vantage North compares to typical Dubai snagging companies.',
        path: '/compare',
        active: '/compare',
        jsonLd: [],
        body,
    });
}

// ---------- /inspectors ----------
// Facts come from Andy (2026-12-09): Swiss-Australian, 10+ years renovating in Australia and Dubai, does every inspection.
const RENOVATIONS = [
    { title: 'Kitchen', before: 'kitchen-before', after: 'kitchen-after',
      beforeAlt: 'Kitchen before renovation: dated white cabinets, freestanding fridge and tiled floor',
      afterAlt: 'Kitchen after renovation: black lower cabinets, timber-look worktop, under-cabinet lighting and new flooring' },
    { title: 'Bathroom', before: 'bathroom-before', after: 'bathroom-after',
      beforeAlt: 'Bathroom before renovation: dim, dated beige tiles and an old toilet',
      afterAlt: 'Bathroom after renovation: floating timber vanity, vessel basin, black tapware and a round backlit mirror' },
];

function inspectorsPage() {
    const shot = (name, alt, label, dark) => `<figure class="relative rounded-2xl overflow-hidden bg-neutral-100 aspect-[3/4]">
                            <img src="/assets/inspectors/${name}.jpg" alt="${alt}" class="absolute inset-0 w-full h-full object-cover" loading="lazy" decoding="async" width="1000" height="1333">
                            <figcaption class="absolute top-3 left-3 px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wider font-urbanist ${dark ? 'bg-vnBlack text-vnWhite' : 'bg-white/90 text-vnBlack'}">${label}</figcaption>
                        </figure>`;
    const facts = [
        ['10+', 'years renovating homes'],
        ['2', 'countries: Australia and Dubai'],
        ['Every', 'inspection done by Andy'],
    ];
    const body = `    <main class="flex-grow pt-14 sm:pt-20 pb-24 px-4 sm:px-6 space-y-16 sm:space-y-20">
        <section class="max-w-5xl mx-auto">
            <div class="max-w-3xl animate-fade-up">
                <span class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Inspectors</span>
                <h1 class="text-4xl sm:text-5xl font-bold tracking-tight mt-2">Meet your inspector</h1>
                <p class="text-base sm:text-lg text-vnDarkGray mt-4 leading-relaxed">We don't hand your inspection to whoever is free that day. Every Vantage North inspection is done by Andy.</p>
            </div>

            <div class="mt-10 sm:mt-12 bg-white border border-neutral-200 rounded-3xl p-6 sm:p-10 grid md:grid-cols-12 gap-8 md:gap-10 items-center animate-fade-up delay-100">
                <div class="md:col-span-4">
                    <!-- Headshot placeholder: swap for /assets/inspectors/andy.jpg when Andy sends one. -->
                    <div class="aspect-square w-40 sm:w-48 md:w-full max-w-[260px] rounded-3xl bg-neutral-950 text-white flex flex-col items-center justify-center gap-2">
                        <span class="font-urbanist text-6xl font-bold tracking-tight">A</span>
                        <span class="text-[11px] uppercase tracking-widest text-neutral-400 font-urbanist font-semibold">Founder &amp; inspector</span>
                    </div>
                </div>
                <div class="md:col-span-8">
                    <h2 class="text-2xl sm:text-3xl font-bold tracking-tight">Andy</h2>
                    <p class="text-sm font-medium text-vnGray mt-1 font-urbanist">Founder and inspector · Swiss-Australian</p>
                    <div class="mt-5 space-y-4 text-sm sm:text-base text-vnDarkGray leading-relaxed">
                        <p>Andy has been renovating homes for more than 10 years, first in Australia and now in Dubai. He has stripped out and rebuilt kitchens and bathrooms, so he knows how they are put together and where builders cut corners.</p>
                        <p>That is what he brings to every inspection. He does each one himself, from the walkthrough to the report, so you deal with the same person from booking to handover.</p>
                    </div>
                    <ul class="mt-6 flex flex-wrap gap-2">
${['Swiss-Australian', '10+ years renovating', 'Australia and Dubai', 'Fully certified &amp; insured'].map((t) => `                        <li class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-neutral-100 text-xs sm:text-sm font-medium text-vnBlack">${icon('check', 'w-3.5 h-3.5 text-emerald-600')}${t}</li>`).join('\n')}
                    </ul>
                </div>
            </div>

            <div class="mt-4 grid grid-cols-3 gap-3 sm:gap-4">
${facts.map(([n, l]) => `                <div class="bg-white border border-neutral-200 rounded-2xl sm:rounded-3xl p-4 sm:p-6">
                    <div class="font-urbanist text-2xl sm:text-4xl font-bold tracking-tight">${n}</div>
                    <div class="text-xs sm:text-sm text-vnGray mt-1 leading-snug">${l}</div>
                </div>`).join('\n')}
            </div>
        </section>

        <section class="max-w-5xl mx-auto">
            <div class="max-w-2xl">
                <span class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Renovation work</span>
                <h2 class="text-3xl sm:text-4xl font-bold tracking-tight mt-2">Before and after</h2>
                <p class="text-base text-vnDarkGray mt-3 leading-relaxed">A few of Andy's own renovations. Knowing how a room is built is how you spot what's wrong with one.</p>
            </div>
            <div class="mt-8 grid md:grid-cols-2 gap-4 sm:gap-6">
${RENOVATIONS.map((r) => `                <div class="bg-white border border-neutral-200 rounded-3xl p-4 sm:p-6">
                    <h3 class="font-urbanist font-semibold text-lg mb-4 px-1">${r.title}</h3>
                    <div class="grid grid-cols-2 gap-3 sm:gap-4">
                        ${shot(r.before, r.beforeAlt, 'Before', false)}
                        ${shot(r.after, r.afterAlt, 'After', true)}
                    </div>
                </div>`).join('\n')}
            </div>
        </section>
${CTA_BANNER}
    </main>`;
    return page({
        title: 'Meet Your Inspector | Vantage North Snagging Dubai',
        description: 'Every Vantage North inspection is done by Andy, a Swiss-Australian renovator with 10+ years of experience in Australia and Dubai. See his before and after work.',
        path: '/inspectors', active: '/inspectors', jsonLd: [], body,
        preloadImage: '',
    });
}

// ---------- Pages moved off the homepage (2026-12-09) ----------
// Each section's markup, styles and script live in scripts/site/sections/<name>.html.
const CTA_BANNER = `        <section class="max-w-6xl mx-auto">
            <div class="bg-neutral-950 text-white rounded-3xl p-8 sm:p-12 flex flex-col md:flex-row items-start md:items-center justify-between gap-8">
                <div class="max-w-xl">
                    <h2 class="text-2xl sm:text-3xl font-bold tracking-tight">Ready to protect your property?</h2>
                    <p class="text-sm sm:text-base text-neutral-300 mt-2.5 leading-relaxed">Book online in 2 minutes with a fully certified &amp; insured inspector, or message us on WhatsApp.</p>
                </div>
                <div class="flex flex-col sm:flex-row gap-3.5 w-full md:w-auto">
                    <a href="/book" class="w-full sm:w-auto text-center whitespace-nowrap bg-white text-black font-urbanist text-sm font-semibold uppercase tracking-wider px-8 py-4 rounded-xl hover:bg-neutral-200 transition">Book now</a>
                    <a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="w-full sm:w-auto text-center whitespace-nowrap border border-white/25 text-white font-urbanist text-sm font-semibold uppercase tracking-wider px-8 py-4 rounded-xl hover:bg-white/10 transition">Let's chat</a>
                </div>
            </div>
        </section>`;

const SECTION_PAGES = [
    { file: 'who', path: '/who-its-for', out: 'who-its-for.html', icon: 'users',
      card: ['Who it\'s for', 'Handover, resale, renting or already moved in: what we look for at each stage.'],
      title: 'Who Property Snagging Is For | Handover, Resale, DLP | Vantage North',
      description: 'Buying off-plan, resale, renting or already moved in? See what a Vantage North snagging inspection looks for at each stage, and when to book.' },
    { file: 'what-we-check', path: '/what-we-check', out: 'what-we-check.html', icon: 'scan-search',
      card: ['What we check', 'Ten systems in every room, tested with thermal imaging, moisture meters and more.'],
      title: 'What a Snagging Inspection Checks in Dubai | Vantage North',
      description: 'Ten systems, every room: water and leaks, electrical, AC, finishes, doors and windows and more, tested with professional tools.' },
    { file: 'pricing', path: '/pricing', out: 'pricing.html', icon: 'receipt',
      card: ['Pricing', `Flat rates from AED ${aed(PRICING.Studio.base)}. Get an instant quote for your property.`],
      title: 'Snagging Inspection Prices Dubai | Instant Quote | Vantage North',
      description: `Flat-rate snagging prices in Dubai: studios from AED ${aed(PRICING.Studio.base)}, apartments from AED ${aed(PRICING.Apartment.base)}, townhouses from AED ${aed(PRICING.Townhouse.base)}, villas from AED ${aed(PRICING.Villa.base)}. Get an instant quote.` },
];
const FAQ_CARD = ['FAQ', 'DEWA, timings, reports, re-checks and more, answered.'];

function splitSection(src) {
    const style = (src.match(/<style>\n?([\s\S]*?)<\/style>/) || [])[1] || '';
    const script = (src.match(/<script>\n?([\s\S]*?)<\/script>\s*$/) || [])[1] || '';
    const markup = src.replace(/<!--[^]*?-->\n/, '').replace(/<style>[\s\S]*?<\/style>\n?/, '').replace(/<script>[\s\S]*?<\/script>\s*$/, '');
    return { style, script, markup };
}

function sectionPage(def) {
    const { style, script, markup } = splitSection(read(`scripts/site/sections/${def.file}.html`));
    return page({
        title: def.title, description: def.description, path: def.path, active: def.path, jsonLd: [], extraStyle: style,
        body: `    <main class="flex-grow pt-14 sm:pt-20 pb-24 px-4 sm:px-6 space-y-16 sm:space-y-20">
${markup}
${CTA_BANNER}
    </main>`,
        script,
    });
}

function faqPage() {
    const body = `    <main class="flex-grow pt-14 sm:pt-20 pb-24 px-4 sm:px-6 space-y-16 sm:space-y-20">
        <section class="max-w-3xl mx-auto">
            <span class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">FAQ</span>
            <h1 class="text-4xl sm:text-5xl font-bold tracking-tight mt-2">Common questions</h1>
            <p class="text-base text-vnDarkGray mt-3">Can't find your answer? <a href="https://wa.me/971585565311" target="_blank" rel="noopener noreferrer" class="underline underline-offset-4 hover:text-vnBlack">Message us on WhatsApp</a>.</p>
            <div class="mt-10 space-y-3">
${FAQ_ITEMS.map((f, i) => `                <details class="faq-item group bg-white border border-neutral-200 rounded-2xl open:border-vnBlack transition"${i === 0 ? ' open' : ''}>
                    <summary class="list-none cursor-pointer flex items-start justify-between gap-4 p-5 sm:p-6">
                        <h2 class="font-urbanist font-semibold text-base sm:text-lg text-vnBlack">${esc(f.q)}</h2>
                        <span class="w-7 h-7 rounded-full bg-neutral-100 group-open:bg-vnBlack group-open:text-white flex items-center justify-center shrink-0 transition">${icon('plus', 'w-4 h-4 group-open:rotate-45 transition')}</span>
                    </summary>
                    <p class="px-5 sm:px-6 pb-5 sm:pb-6 -mt-1 text-sm sm:text-base text-vnDarkGray leading-relaxed">${esc(f.a)}</p>
                </details>`).join('\n')}
            </div>
        </section>
${CTA_BANNER}
    </main>`;
    return page({
        title: 'Snagging FAQ Dubai | DEWA, Timings, Reports | Vantage North',
        description: 'Answers to common questions about property snagging in Dubai: DEWA, how long it takes, when you get the report, re-checks and DLP inspections.',
        path: '/faq', active: '/faq', body,
        extraStyle: '        details > summary::-webkit-details-marker { display: none; }',
        jsonLd: [{ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ_ITEMS.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) }],
    });
}

// Cards on the homepage linking to the pages above.
function exploreCards() {
    const cards = [...SECTION_PAGES.map((d) => [d.path, d.icon, ...d.card]), ['/faq', 'circle-help', ...FAQ_CARD]];
    return `<!-- explore-cards:start (generated by scripts/site/build.mjs) -->
        <section aria-label="Explore" class="max-w-6xl mx-auto">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
${cards.map(([href, ic, h, p]) => `                <a href="${href}" class="group bg-white border border-neutral-200 rounded-3xl p-6 flex flex-col hover:border-neutral-400 hover:-translate-y-0.5 hover:shadow-[0_12px_32px_rgba(0,0,0,0.06)] transition duration-300">
                    <span class="w-11 h-11 rounded-2xl bg-neutral-100 group-hover:bg-vnBlack group-hover:text-white flex items-center justify-center transition">${icon(ic, 'w-5 h-5')}</span>
                    <h2 class="text-xl font-bold mt-5">${h}</h2>
                    <p class="text-sm text-vnDarkGray mt-1.5 leading-relaxed flex-grow">${p}</p>
                    <span class="mt-5 inline-flex items-center gap-1.5 text-sm font-medium">Read more ${icon('arrow-right', 'w-4 h-4 group-hover:translate-x-0.5 transition')}</span>
                </a>`).join('\n')}
            </div>
        </section>
        <script>
            // Old links to homepage sections (e.g. /#pricing, /?type=Villa#pricing) go to the new pages.
            (function () {
                var to = { '#who': '/who-its-for', '#what-we-check': '/what-we-check', '#pricing': '/pricing', '#faq': '/faq' }[location.hash];
                if (to) location.replace(to + location.search);
            })();
        </script>
        <!-- explore-cards:end -->`;
}

// ---------- Footer in the hand-written pages ----------
const FOOTER_PAGES = ['index.html', 'savings-calculator.html', 'partners.html'];
const FOOTER_RE = /<!-- site-footer:start[\s\S]*?<!-- site-footer:end -->|<footer class="border-t border-neutral-200 bg-white">[\s\S]*?<\/footer>/;

const HEADER_PAGES = ['index.html', 'savings-calculator.html'];   // /partners keeps its own minimal header
const HEADER_RE = /<!-- site-header:start[\s\S]*?<!-- site-header:end -->|<header class="border-b border-neutral-200 bg-white sticky top-0 z-30">[\s\S]*?<\/header>/;
const CARDS_RE = /<!-- explore-cards:start[\s\S]*?<!-- explore-cards:end -->/;

function stampFooters() {
    for (const f of FOOTER_PAGES) {
        let html = read(f);
        if (!FOOTER_RE.test(html)) throw new Error(`No footer found in ${f}`);
        html = html.replace(FOOTER_RE, () => FOOTER);
        if (HEADER_PAGES.includes(f)) {
            if (!HEADER_RE.test(html)) throw new Error(`No header found in ${f}`);
            html = html.replace(HEADER_RE, () => header(f === 'index.html' ? '/' : '').trimStart());
        }
        if (f === 'index.html') {
            if (!CARDS_RE.test(html)) throw new Error('No explore cards marker in index.html');
            html = html.replace(CARDS_RE, () => exploreCards());
        }
        write(f, html);
    }
}

// ---------- Sitemap ----------
function sitemap(list, today) {
    let xml = read('sitemap.xml');
    xml = xml.replace(/\s*<!-- generated:start[\s\S]*?<!-- generated:end -->/g, '');
    const urls = [['/pricing', '0.9'], ['/what-we-check', '0.8'], ['/who-its-for', '0.7'], ['/faq', '0.7'], ['/compare', '0.6'], ['/inspectors', '0.6'], ['/projects', '0.7'], ...list.map((r) => [`/projects/${r.slug}`, '0.5'])];
    const block = `\n  <!-- generated:start (scripts/site/build.mjs) -->\n${urls.map(([p, pr]) => `  <url>\n    <loc>${SITE}${p}</loc>\n    <lastmod>${today}</lastmod>\n    <priority>${pr}</priority>\n  </url>`).join('\n')}\n  <!-- generated:end -->`;
    write('sitemap.xml', xml.replace(/\n?<\/urlset>/, `${block}\n</urlset>`));
}

// ---------- Run ----------
const data = JSON.parse(read('data/projects.json'));
const today = (process.env.BUILD_DATE || new Date().toISOString()).slice(0, 10);
const list = selectProjects(data.rows, new Date(`${today}T00:00:00Z`));

rmSync(join(ROOT, 'projects'), { recursive: true, force: true });
write('projects/index.html', projectsIndex(list));
for (const r of list) write(`projects/${r.slug}.html`, projectPage(r, list));
// /book reads this to preselect the project when Book now is tapped on a project page.
write('projects/booking.json', JSON.stringify(list.map((r) => ({
    id: r.id, name: r.name, area: r.area || null, developer: r.developer || null, propertyType: r.property_type, photoUrl: r.photo_url,
}))) + '\n');
write('compare.html', comparePage());
for (const d of SECTION_PAGES) write(d.out, sectionPage(d));
write('faq.html', faqPage());
write('inspectors.html', inspectorsPage());
stampFooters();
sitemap(list, today);

console.log(`Published ${list.length} projects (${list.filter((r) => r.stage === 'soon').length} nearly complete, ${list.filter((r) => r.stage === 'handover').length} handing over) from ${data.rows.length} rows.`);
