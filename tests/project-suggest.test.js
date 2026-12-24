const test = require('node:test');
const assert = require('node:assert');

process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
const handler = require('../api/_lib/project-suggest');

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const project = (n, name, dates) => ({ id: id(n), name, area: null, property_type: null, photo_url: null, developers: null, ...dates });

async function search(rows, fuzzy = []) {
  global.fetch = async (url) => {
    const data = url.includes('/rpc/') ? fuzzy : url.includes('&id=in.') ? fuzzy : rows;
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  let body;
  const res = { setHeader() {}, status() { return this; }, json(b) { body = b; } };
  await handler({ method: 'GET', query: { q: 'sobha', cards: '1' } }, res);
  return body.projects.map((p) => p.name);
}

test('project cards: closest to handover first, either side of today, undated last', async () => {
  const names = await search([
    project(1, 'Far future', { completion_date: day(1800) }),
    project(2, 'Undated', {}),
    project(3, 'Old', { completion_date: day(-3000) }),
    project(4, 'Due soon', { completion_date: day(60) }),
    project(5, 'Just finished', { completion_date: day(-20) }),
  ]);
  assert.deepStrictEqual(names, ['Just finished', 'Due soon', 'Far future', 'Old', 'Undated']);
});

test('project cards: the date it reached 100%, then our estimate, beat the registered date', async () => {
  const names = await search([
    project(1, 'Slipped', { completion_date: day(-5), estimated_100_on: day(200) }),
    project(2, 'Early', { completion_date: day(400), reached_100_on: day(-10) }),
    project(3, 'Registered', { completion_date: day(100) }),
  ]);
  assert.deepStrictEqual(names, ['Early', 'Registered', 'Slipped']);
});

test('project cards: other matches come after name matches, and long lists stop at 200', async () => {
  assert.deepStrictEqual(
    await search([project(1, 'Sobha One', { completion_date: day(900) })], [project(2, 'Alias', { completion_date: day(1) })]),
    ['Sobha One', 'Alias']
  );
  const many = Array.from({ length: 300 }, (_, i) => project(i, `P${i}`, { completion_date: day(i + 1) }));
  const names = await search(many);
  assert.strictEqual(names.length, 200);
  assert.strictEqual(names[0], 'P0');
});

test('recent projects: newest finished with a public photo, at most 10', async () => {
  const photo = 'https://db.test/storage/v1/object/public/project-photos/a.jpg';
  const rows = Array.from({ length: 12 }, (_, i) => project(i, `R${i}`, { reached_100_on: day(-i), photo_url: photo }));
  rows[1].photo_url = 'https://db.test/storage/v1/object/public/inspection_photos/a.jpg';
  let asked, body;
  global.fetch = async (url) => { asked = url; return { ok: true, status: 200, text: async () => JSON.stringify(rows) }; };
  const res = { setHeader() {}, status() { return this; }, json(b) { body = b; } };
  await handler({ method: 'GET', query: { recent: '1' } }, res);
  assert.match(asked, /reached_100_on=lte\./);
  assert.match(asked, /archived=not\.is\.true/);
  assert.match(asked, /order=reached_100_on\.desc/);
  assert.deepStrictEqual(body.projects.map((p) => p.name), ['R0', ...Array.from({ length: 9 }, (_, i) => `R${i + 2}`)]);
});
