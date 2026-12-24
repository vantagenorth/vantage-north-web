const { supabaseFetch, isSupabaseConfigured } = require('./supabase');

//   GET /api/project-suggest?q=cre
//     Up to 3 saved projects (id, name, area, developer) matching what the client typed
//     (name or aliases). The booking form prefills area and developer from the pick.
//
//   GET /api/project-suggest?q=cre&cards=1
//     Saved projects with property type and photo, for the project cards on /book. Closest to
//     handover first (just handed over or about to), undated last. The page shows a few at a time, so older buildings stay reachable.
//     Photos only from the public project-photos bucket (never inspection_photos).
//
//   GET /api/project-suggest?recent=1
//     The projects that reached 100% most recently, newest first, shown on /book before a search.

// Only photos in our public project-photos bucket are shown on the booking cards.
function publicProjectPhoto(url) {
  const base = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const prefix = `${base}/storage/v1/object/public/project-photos/`;
  return base && typeof url === 'string' && url.startsWith(prefix) ? url : null;
}

const CARD_FIELDS = 'id,name,area,property_type,photo_url,completion_date,reached_100_on,estimated_100_on,developers(name)';
const MAX_MATCHES = 1000;   // read before sorting; more than any one search word matches today
const MAX_CARDS = 200;
const MAX_RECENT = 10;

// Days between today and handover, before or after. Handover is the day the project reached 100%, else our
// estimate of it, else the registered completion date (which often slips). No date at all sorts last.
function daysFromHandover(p, now) {
  const at = Date.parse(p.reached_100_on || p.estimated_100_on || p.completion_date || '');
  return Number.isNaN(at) ? Infinity : Math.abs(at - now) / 86400000;
}
function closestToHandover(projects, now = Date.now()) {
  return projects
    .map((p) => ({ p, days: daysFromHandover(p, now) }))
    .sort((a, b) => (a.days === b.days ? a.p.name.localeCompare(b.p.name) : a.days - b.days))
    .map(({ p }) => p);
}
const PROPERTY_TYPES = new Set(['Apartment', 'Townhouse', 'Villa']);
const toCard = (p) => ({
  id: p.id,
  name: p.name,
  area: p.area || null,
  developer: p.developers?.name || null,
  propertyType: PROPERTY_TYPES.has(p.property_type) ? p.property_type : null,
  photoUrl: publicProjectPhoto(p.photo_url),
});

// Project cards on /book: projects whose name contains the text, then the live search's
// other matches (aliases, misspellings). Each group closest to handover first.
async function projectCards(q, res) {
  const [fuzzy, contains] = await Promise.all([
    supabaseFetch('rpc/suggest_project_matches', { method: 'POST', body: JSON.stringify({ q }) })
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []),
    supabaseFetch(
      `projects?select=${CARD_FIELDS}&name=ilike.${encodeURIComponent(`*${q.replace(/[*(),]/g, ' ')}*`)}` +
        `&order=completion_date.desc.nullslast,name.asc&limit=${MAX_MATCHES}`,
      { method: 'GET' }
    )
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []),
  ]);
  const fuzzyIds = fuzzy.map((r) => r.id).filter((id) => /^[0-9a-f-]{36}$/i.test(String(id || '')));
  const containsIds = new Set(contains.map((p) => p.id));
  const missing = fuzzyIds.filter((id) => !containsIds.has(id));
  let others = [];
  if (missing.length) {
    others = await supabaseFetch(`projects?select=${CARD_FIELDS}&id=in.(${missing.join(',')})`, { method: 'GET' })
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []);
  }
  const projects = [...closestToHandover(contains), ...closestToHandover(others)].slice(0, MAX_CARDS).map(toCard);
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.status(200).json({ projects });
}

// The most recently finished projects, for /book before anything is typed. Only ones with a photo we can show.
async function recentProjects(res) {
  const today = new Date().toISOString().slice(0, 10);
  const r = await supabaseFetch(
    `projects?select=${CARD_FIELDS}&reached_100_on=lte.${today}&archived=not.is.true&photo_url=not.is.null` +
      `&order=reached_100_on.desc,name.asc&limit=${MAX_RECENT * 3}`,
    { method: 'GET' }
  );
  const projects = (Array.isArray(r.data) ? r.data : []).map(toCard).filter((p) => p.photoUrl).slice(0, MAX_RECENT);
  // Same list for everyone and it changes about daily, so the CDN can hold it for an hour.
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
  return res.status(200).json({ projects });
}

// GET /api/project-suggest?id=<uuid>: one project by id, archived or not, for booking links
// (/book?project=<id>). Booking is open for every saved project, so this has no age or archive rule.
async function projectById(id, res) {
  const r = await supabaseFetch(`projects?select=${CARD_FIELDS}&id=eq.${id}&limit=1`, { method: 'GET' });
  const p = Array.isArray(r.data) ? r.data[0] : null;
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (!p) return res.status(200).json({ project: null });
  return res.status(200).json({
    project: toCard(p),
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const id = String(req.query?.id || '').trim();
  if (id) {
    if (!/^[0-9a-f-]{36}$/i.test(id) || !isSupabaseConfigured()) return res.status(200).json({ project: null });
    try {
      return await projectById(id, res);
    } catch (err) {
      console.warn('project-suggest id failed:', err.message);
      return res.status(200).json({ project: null });
    }
  }

  if (req.query?.recent === '1') {
    if (!isSupabaseConfigured()) return res.status(200).json({ projects: [] });
    try {
      return await recentProjects(res);
    } catch (err) {
      console.warn('project-suggest recent failed:', err.message);
      return res.status(200).json({ projects: [] });
    }
  }

  const q = String(req.query?.q || '').trim().slice(0, 80);
  if (q.length < 3 || !isSupabaseConfigured()) {
    return res.status(200).json({ suggestions: [], projects: [] });
  }

  if (req.query?.cards === '1') {
    try {
      return await projectCards(q, res);
    } catch (err) {
      console.warn('project-suggest cards failed:', err.message);
      return res.status(200).json({ projects: [] });
    }
  }

  try {
    const result = await supabaseFetch('rpc/suggest_project_matches', {
      method: 'POST',
      body: JSON.stringify({ q }),
    });
    const rows = Array.isArray(result.data) ? result.data : [];
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(200).json({
      suggestions: rows.slice(0, 3).map((r) => ({
        id: r.id || null,
        name: r.name,
        area: r.area || null,
        developer: r.developer || null,
        source: r.source || 'saved',
      })),
    });
  } catch (err) {
    // Never block a booking because suggestions failed
    console.warn('project-suggest failed:', err.message);
    return res.status(200).json({ suggestions: [] });
  }
};
