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
            function apply() {
                const words = state.text.toLowerCase().split(/\\s+/).filter(Boolean);
                let shown = 0;
                cards.forEach((c) => {
                    const t = c.dataset.type;
                    const ok = (state.stage === 'all' || c.dataset.stage === state.stage)
                        && (state.type === 'all' || (state.type === 'house' ? t !== 'Apartment' : t === state.type))
                        && words.every((w) => c.dataset.search.includes(w));
                    c.classList.toggle('hidden', !ok);
                    if (ok) shown++;
                });
                chips.forEach((b) => {
                    const on = state[b.dataset.group] === b.dataset.value;
                    b.setAttribute('aria-pressed', String(on));
                    b.classList.toggle('bg-vnBlack', on); b.classList.toggle('text-vnWhite', on); b.classList.toggle('border-vnBlack', on);
                    b.classList.toggle('bg-white', !on); b.classList.toggle('border-neutral-300', !on); b.classList.toggle('hover:border-vnBlack', !on);
                });
                count.textContent = shown === 1 ? '1 project' : shown + ' projects';
                empty.classList.toggle('hidden', shown > 0 && !words.length);
                const p = new URLSearchParams();
                if (state.stage !== 'all') p.set('stage', state.stage);
                if (state.type !== 'all') p.set('type', state.type);
                if (state.text) p.set('q', state.text);
                history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : ''));
            }
            chips.forEach((b) => b.addEventListener('click', () => { state[b.dataset.group] = b.dataset.value; apply(); }));
            input.addEventListener('input', () => { state.text = input.value.trim(); apply(); });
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
                            <li class="flex gap-2">${icon('check', 'w-4 h-4 mt-0.5 shrink-0 text-emerald-600')}<span>RERA certified, independent of developers</span></li>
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
    ['Report', 'Same day or 24–48h', 'Same day, as we leave the property', 'file-text'],
];

function comparePage() {
    const body = `    <main class="flex-grow pt-14 sm:pt-20 pb-24 px-4 sm:px-6">
        <section class="max-w-5xl mx-auto">
            <div class="max-w-3xl animate-fade-up">
                <span class="text-xs font-semibold uppercase tracking-wider text-vnGray font-urbanist">Why Vantage North</span>
                <h1 class="text-4xl sm:text-5xl font-bold tracking-tight mt-2">Snagging without the runaround</h1>
                <p class="text-base sm:text-lg text-vnDarkGray mt-4 leading-relaxed">How booking with us compares to the typical snagging company in Dubai.</p>
            </div>

            <!-- Desktop / tablet table -->
            <div class="hidden sm:block mt-12 bg-white border border-neutral-200 rounded-3xl overflow-hidden animate-fade-up delay-100">
                <table class="w-full text-left">
                    <caption class="sr-only">Typical Dubai snagging company compared with Vantage North</caption>
                    <thead>
                        <tr class="border-b border-neutral-200">
                            <th scope="col" class="w-1/4 px-6 py-5"><span class="sr-only">Compared on</span></th>
                            <th scope="col" class="w-[37.5%] px-6 py-5 text-sm font-semibold text-vnGray font-urbanist">Typical</th>
                            <th scope="col" class="w-[37.5%] px-6 py-5 bg-vnBlack text-vnWhite"><img src="/logo/vantage_north_logo_dark.png" alt="Vantage North" class="h-5 w-auto"></th>
                        </tr>
                    </thead>
                    <tbody>
${COMPARE_ROWS.map(([k, typ, vn, ic], i) => `                        <tr class="${i ? 'border-t border-neutral-100' : ''}">
                            <th scope="row" class="px-6 py-5 text-sm font-semibold text-vnBlack font-urbanist"><span class="inline-flex items-center gap-2.5">${icon(ic, 'w-4 h-4 text-vnGray')}${k}</span></th>
                            <td class="px-6 py-5 text-sm text-vnGray"><span class="inline-flex items-start gap-2">${icon('x', 'w-4 h-4 mt-0.5 shrink-0 text-neutral-400')}${typ}</span></td>
                            <td class="px-6 py-5 text-sm font-medium text-vnBlack bg-neutral-50"><span class="inline-flex items-start gap-2">${icon('check', 'w-4 h-4 mt-0.5 shrink-0 text-emerald-600')}${vn}</span></td>
                        </tr>`).join('\n')}
                    </tbody>
                </table>
            </div>

            <!-- Phone: one card per row -->
            <div class="sm:hidden mt-10 space-y-3">
${COMPARE_ROWS.map(([k, typ, vn, ic]) => `                <div class="bg-white border border-neutral-200 rounded-2xl p-5">
                    <h2 class="text-sm font-semibold font-urbanist inline-flex items-center gap-2">${icon(ic, 'w-4 h-4 text-vnGray')}${k}</h2>
                    <dl class="mt-3 grid grid-cols-[auto,1fr] gap-x-3 gap-y-2 text-sm">
                        <dt class="text-vnGray text-xs pt-0.5">Typical</dt><dd class="text-vnGray">${typ}</dd>
                        <dt class="text-vnBlack text-xs font-semibold pt-0.5">Us</dt><dd class="font-medium text-vnBlack">${vn}</dd>
                    </dl>
                </div>`).join('\n')}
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

// ---------- Footer in the hand-written pages ----------
const FOOTER_PAGES = ['index.html', 'savings-calculator.html', 'partners.html'];
const FOOTER_RE = /<!-- site-footer:start[\s\S]*?<!-- site-footer:end -->|<footer class="border-t border-neutral-200 bg-white">[\s\S]*?<\/footer>/;

function stampFooters() {
    for (const f of FOOTER_PAGES) {
        const html = read(f);
        if (!FOOTER_RE.test(html)) throw new Error(`No footer found in ${f}`);
        write(f, html.replace(FOOTER_RE, () => FOOTER));
    }
}

// ---------- Sitemap ----------
function sitemap(list, today) {
    let xml = read('sitemap.xml');
    xml = xml.replace(/\s*<!-- generated:start[\s\S]*?<!-- generated:end -->/g, '');
    const urls = [['/compare', '0.6'], ['/projects', '0.7'], ...list.map((r) => [`/projects/${r.slug}`, '0.5'])];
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
stampFooters();
sitemap(list, today);

console.log(`Published ${list.length} projects (${list.filter((r) => r.stage === 'soon').length} nearly complete, ${list.filter((r) => r.stage === 'handover').length} handing over) from ${data.rows.length} rows.`);
