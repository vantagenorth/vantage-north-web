const crypto = require('crypto');
const { supabaseFetch, isSupabaseConfigured } = require('./_lib/supabase');

// One function for both jobs (Vercel Hobby allows 12 functions and we're at the limit):
//
//   GET /api/project-suggest?q=cre
//     Up to 3 projects (id, name, area, developer) matching what the client typed, from our
//     saved projects and our copy of Reelly's Dubai list. The booking form prefills area and
//     developer from the pick. id is null for Reelly-only projects.
//
//   GET /api/project-suggest?q=cre&cards=1
//     Up to 6 saved projects with property type and photo, for the project cards on /new-booking.
//     Photos only from the public project-photos bucket (never inspection_photos).
//
//   GET /api/project-suggest?action=reelly-import   (daily Vercel cron, needs CRON_SECRET)
//     Copies Reelly's Dubai projects into reelly_projects. Needs REELLY_API_KEY in Vercel.
//     Picks up where it left off if a run runs out of time.
//
//   GET /api/project-suggest?action=dld-import   (daily Vercel cron, needs CRON_SECRET)
//     Copies Dubai Land Department's project list from https://datadubai.ae/projects.json
//     (CC BY 4.0, "Data Dubai", Dubai Land Department open data) into dld_projects.

const REELLY_BASE = (process.env.REELLY_API_BASE || 'https://api-reelly.up.railway.app/api/v2/clients').replace(/\/+$/, '');
const PAGE_SIZE = 100;
const TIME_BUDGET_MS = 50 * 1000;

function isAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(String(req.headers.authorization || ''));
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const clean = (v) => {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  return s || null;
};

function toRow(p) {
  const loc = p.location || {};
  const dev = typeof p.developer === 'string' ? p.developer : p.developer?.name;
  return {
    reelly_id: p.id,
    name: clean(p.name),
    area: clean(loc.district) || clean(loc.sector),
    developer: clean(dev),
    construction_status: clean(p.construction_status || p.status),
    completion_date: clean(p.completion_date),
    reelly_updated_at: p.updated_at || null,
    synced_at: new Date().toISOString(),
  };
}

async function reellyPage(offset) {
  // No country/region filter: with them Reelly returned only 38 projects. We keep Dubai ones below.
  const url = `${REELLY_BASE}/projects?limit=${PAGE_SIZE}&offset=${offset}`;
  const res = await fetch(url, { headers: { 'X-API-Key': process.env.REELLY_API_KEY, Accept: 'application/json' } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Reelly ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function saveState(patch) {
  await supabaseFetch('reelly_sync_state?id=eq.1', {
    method: 'PATCH',
    body: JSON.stringify({ ...patch, last_run_at: new Date().toISOString() }),
  });
}

const DLD_URL = process.env.DLD_PROJECTS_URL || 'https://datadubai.ae/projects.json';

// "Azizi Developments L.L.C" -> "Azizi Developments", "Binghatti Developers Fze" -> "Binghatti Developers"
function cleanDeveloper(name) {
  let s = clean(name);
  if (!s) return null;
  const suffix = /[\s,.-]*\(?\s*(l\.?\s?l\.?\s?c\.?|f\.?z\.?e\.?|f\.?z\.?c\.?o\.?|fz[\s-]?llc|p\.?j\.?s\.?c\.?|p\.?s\.?c\.?|ltd\.?|limited|sole proprietorship|one person company)\s*\)?\s*$/i;
  for (let i = 0; i < 3 && suffix.test(s); i++) s = s.replace(suffix, '').trim();
  return s || null;
}

// "SOBHA HARTLAND" -> "Sobha Hartland". Only for names written fully in capitals; known
// acronyms and words with digits ("EZ2") stay as they are.
const KEEP_CAPS = new Set(['JVC', 'JVT', 'JLT', 'JBR', 'DIFC', 'DMCC', 'DAMAC', 'DSO', 'DIP', 'MBR', 'UAE', 'DWC', 'IMPZ', 'JGE', 'DHCC', 'RAK', 'II', 'III', 'IV']);
const SMALL_WORDS = new Set(['of', 'the', 'and', 'at', 'by', 'al', 'el', 'bin', 'in', 'on']);
function tidyCaps(value) {
  const s = clean(value);
  if (!s || s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s;
  return s.split(/(\s+|-)/).map((w, i) => {
    if (!/[A-Z]/.test(w) || KEEP_CAPS.has(w) || /\d/.test(w)) return w;
    const lower = w.toLowerCase();
    if (i > 0 && SMALL_WORDS.has(lower)) return lower === 'al' ? 'Al' : lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join('');
}

async function runDldImport(req, res) {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  if (!isSupabaseConfigured()) return res.status(200).json({ skipped: 'Supabase is not configured' });
  try {
    const r = await fetch(DLD_URL, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`datadubai ${r.status}`);
    const data = await r.json();
    const list = Array.isArray(data) ? data : Array.isArray(data.projects) ? data.projects : [];
    const now = new Date().toISOString();
    const rows = list
      .map((p) => ({
        pn: Number(p.pn),
        name: clean(p.name),
        slug: clean(p.slug),
        community: tidyCaps(p.community) || tidyCaps(p.area_name),
        developer: cleanDeveloper(p.developer),
        status: clean(p.status),
        completion_date: /^\d{4}-\d{2}-\d{2}$/.test(p.completion_date || '') ? p.completion_date : null,
        synced_at: now,
      }))
      .filter((x) => Number.isFinite(x.pn) && x.pn > 0 && x.name);
    for (let i = 0; i < rows.length; i += 500) {
      await supabaseFetch('dld_projects?on_conflict=pn', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(rows.slice(i, i + 500)),
      });
    }
    return res.status(200).json({ saved: rows.length, listed: list.length, through: data.through || null });
  } catch (err) {
    console.error('dld-import failed:', err.message);
    return res.status(502).json({ error: err.message });
  }
}

async function runImport(req, res) {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  if (!process.env.REELLY_API_KEY) return res.status(200).json({ skipped: 'REELLY_API_KEY is not set' });
  if (!isSupabaseConfigured()) return res.status(200).json({ skipped: 'Supabase is not configured' });

  const started = Date.now();
  const stateRes = await supabaseFetch('reelly_sync_state?id=eq.1&select=next_offset', { method: 'GET' });
  let offset = Number(stateRes.data?.[0]?.next_offset) || 0;
  let saved = 0;
  let total = null;
  let finished = false;

  try {
    while (Date.now() - started < TIME_BUDGET_MS) {
      const page = await reellyPage(offset);
      const results = Array.isArray(page.results) ? page.results : [];
      total = Number.isFinite(page.count) ? page.count : total;
      // Only Dubai projects
      const rows = results
        .filter((p) => /dubai/i.test(p.location?.region || ''))
        .map(toRow)
        .filter((r) => r.reelly_id && r.name);
      if (rows.length) {
        await supabaseFetch('reelly_projects?on_conflict=reelly_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(rows),
        });
        saved += rows.length;
      }
      offset += results.length;
      if (!page.next || !results.length) { finished = true; break; }
    }
    await saveState(finished
      ? { next_offset: 0, total, last_full_sync_at: new Date().toISOString(), last_error: null }
      : { next_offset: offset, total, last_error: null });
    return res.status(200).json({ saved, nextOffset: finished ? 0 : offset, total, finished });
  } catch (err) {
    console.error('reelly-import failed:', err.message);
    await saveState({ next_offset: offset, last_error: err.message.slice(0, 500) }).catch(() => {});
    return res.status(502).json({ error: err.message, saved, nextOffset: offset });
  }
}

// Only photos in our public project-photos bucket are shown on the booking cards.
function publicProjectPhoto(url) {
  const base = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const prefix = `${base}/storage/v1/object/public/project-photos/`;
  return base && typeof url === 'string' && url.startsWith(prefix) ? url : null;
}

const CARD_FIELDS = 'id,name,area,property_type,photo_url,developers(name)';
const PROPERTY_TYPES = new Set(['Apartment', 'Townhouse', 'Villa']);

// /new-booking project cards: the fuzzy matches from the live search first, then
// projects whose name contains the text, with each project's type and photo.
async function projectCards(q, res) {
  const [fuzzy, contains] = await Promise.all([
    supabaseFetch('rpc/suggest_project_matches', { method: 'POST', body: JSON.stringify({ q }) })
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []),
    supabaseFetch(
      `projects?select=${CARD_FIELDS}&name=ilike.${encodeURIComponent(`*${q.replace(/[*(),]/g, ' ')}*`)}` +
        '&order=archived.asc.nullsfirst,name.asc&limit=8',
      { method: 'GET' }
    )
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []),
  ]);
  const fuzzyIds = fuzzy.map((r) => r.id).filter((id) => /^[0-9a-f-]{36}$/i.test(String(id || '')));
  const byId = new Map(contains.map((p) => [p.id, p]));
  const missing = fuzzyIds.filter((id) => !byId.has(id));
  if (missing.length) {
    const extra = await supabaseFetch(`projects?select=${CARD_FIELDS}&id=in.(${missing.join(',')})`, { method: 'GET' })
      .then((r) => (Array.isArray(r.data) ? r.data : []))
      .catch(() => []);
    extra.forEach((p) => byId.set(p.id, p));
  }
  const ordered = [...fuzzyIds, ...contains.map((p) => p.id)];
  const seen = new Set();
  const projects = [];
  for (const id of ordered) {
    const p = byId.get(id);
    if (!p || seen.has(id)) continue;
    seen.add(id);
    projects.push({
      id: p.id,
      name: p.name,
      area: p.area || null,
      developer: p.developers?.name || null,
      propertyType: PROPERTY_TYPES.has(p.property_type) ? p.property_type : null,
      photoUrl: publicProjectPhoto(p.photo_url),
    });
    if (projects.length >= 6) break;
  }
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.status(200).json({ projects });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (req.query?.action === 'reelly-import') return runImport(req, res);
  if (req.query?.action === 'dld-import') return runDldImport(req, res);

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
