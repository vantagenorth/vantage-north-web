// Refreshes data/projects.json from the `projects` table (the inspection app keeps it up to date).
//
//   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/site/fetch-projects.mjs
//   node scripts/site/build.mjs
//
// It pulls every candidate (90%+ complete, completion date in the last ~6 months or later, not archived);
// build.mjs applies the final rules (photo required, duplicates dropped, capped at RULES.maxPublished).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) {
    console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    process.exit(1);
}

const since = new Date(Date.now() - 183 * 864e5).toISOString().slice(0, 10);
const params = new URLSearchParams({
    select: 'id,name,area,completion_date,completion_percentage,property_type,photo_url,slug,data_through,developers(name)',
    completion_percentage: 'gte.90',
    completion_date: `gte.${since}`,
    archived: 'not.is.true',
    photo_url: 'not.is.null',
    property_type: 'not.is.null',
    order: 'completion_date.asc',
});
const res = await fetch(`${base}/rest/v1/projects?${params}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
if (!res.ok) {
    console.error(`Supabase ${res.status}: ${await res.text()}`);
    process.exit(1);
}
const rows = (await res.json()).map((p) => ({
    id: p.id,
    name: p.name,
    area: p.area,
    developer: p.developers?.name || null,
    property_type: p.property_type,
    completion_percentage: Number(p.completion_percentage),
    completion_date: p.completion_date,
    photo_url: p.photo_url,
    dld_slug: p.slug || null,
    data_through: p.data_through || null,
}));
const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'projects.json');
writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString().slice(0, 10), rows }, null, 1) + '\n');
console.log(`Wrote ${rows.length} rows to data/projects.json`);
