const { supabaseFetch, isSupabaseConfigured } = require('./supabase');

//   GET /api/project-suggest?q=cre
//     Up to 3 saved projects (id, name, area, developer) matching what the client typed
//     (name or aliases). The booking form prefills area and developer from the pick.
//
//   GET /api/project-suggest?q=cre&cards=1
//     Saved projects with property type and photo, for the project cards on /book. Newest completion
//     date first, undated last. The page shows a few at a time, so older buildings stay reachable.
//     Photos only from the public project-photos bucket (never inspection_photos).

// Only photos in our public project-photos bucket are shown on the booking cards.
function publicProjectPhoto(url) {
  const base = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const prefix = `${base}/storage/v1/object/public/project-photos/`;
  return base && typeof url === 'string' && url.startsWith(prefix) ? url : null;
}

const CARD_FIELDS = 'id,name,area,property_type,photo_url,completion_date,developers(name)';
const MAX_CARDS = 200;

// Newest completion date first, projects without a date last, then by name.
function newestFirst(a, b) {
  return (b.completion_date || '').localeCompare(a.completion_date || '') || a.name.localeCompare(b.name);
}
const PROPERTY_TYPES = new Set(['Apartment', 'Townhouse', 'Villa']);

// Project cards on /book: projects whose name contains the text, newest first, then the live
// search's other matches (aliases, misspellings), newest first.
async function projectCards(q, res) {
  const [fuzzy, contains] = await Promise.all([
    supabaseFetch('rpc/suggest_project_matches', { method: 'POST', body: JSON.stringify({ q }) })
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []),
    supabaseFetch(
      `projects?select=${CARD_FIELDS}&name=ilike.${encodeURIComponent(`*${q.replace(/[*(),]/g, ' ')}*`)}` +
        `&order=completion_date.desc.nullslast,name.asc&limit=${MAX_CARDS}`,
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
  const projects = [...contains.sort(newestFirst), ...others.sort(newestFirst)].map((p) => ({
    id: p.id,
    name: p.name,
    area: p.area || null,
    developer: p.developers?.name || null,
    propertyType: PROPERTY_TYPES.has(p.property_type) ? p.property_type : null,
    photoUrl: publicProjectPhoto(p.photo_url),
  }));
  res.setHeader('Cache-Control', 'private, max-age=300');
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
    project: {
      id: p.id,
      name: p.name,
      area: p.area || null,
      developer: p.developers?.name || null,
      propertyType: PROPERTY_TYPES.has(p.property_type) ? p.property_type : null,
      photoUrl: publicProjectPhoto(p.photo_url),
    },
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

  const q =String(req.query?.q || '').trim().slice(0, 80);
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
