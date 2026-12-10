// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
process.env.BOOKING_TOKEN_SECRET = 'test-secret';

const fp = require('../api/_lib/floor-plan');
const { signBookingToken } = require('../api/_lib/supabase');
const handler = require('../api/floor-plan');

const bytes = (...a) => a;
const PDF = [...Buffer.from('%PDF-1.7\n')];
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const WEBP = [...Buffer.from('RIFF'), 1, 2, 3, 4, ...Buffer.from('WEBPVP8 ')];
const EXE = [...Buffer.from('MZ\x90\x00')];

test('sanitiseObjectName strips separators and odd characters, caps at 100', () => {
  assert.equal(fp.sanitiseObjectName('../../etc/passwd'), 'passwd');
  assert.equal(fp.sanitiseObjectName('C:\\Users\\a b\\Plan (1).pdf'), 'Plan__1_.pdf');
  assert.equal(fp.sanitiseObjectName('.hidden'), 'hidden');
  assert.equal(fp.sanitiseObjectName('???'), 'floor-plan');
  assert.equal(fp.sanitiseObjectName(''), 'floor-plan');
  const long = fp.sanitiseObjectName('a'.repeat(300) + '.pdf');
  assert.equal(long.length, 100);
  assert.ok(long.endsWith('.pdf'));
  assert.match(fp.withSuffix('plan.pdf', 'abc123'), /^plan-abc123\.pdf$/);
  assert.ok(fp.withSuffix(long, 'abc123').length <= 100);
});

test('detectKind reads the signatures', () => {
  assert.equal(fp.detectKind(PDF), 'pdf');
  assert.equal(fp.detectKind(JPEG), 'jpeg');
  assert.equal(fp.detectKind(PNG), 'png');
  assert.equal(fp.detectKind(WEBP), 'webp');
  assert.equal(fp.detectKind(EXE), null);
  assert.equal(fp.detectKind([]), null);
});

test('validateMeta: empty, over 15 MB and bad type are rejected', () => {
  assert.equal(fp.validateMeta({ size: 0, mimeType: 'application/pdf' }).code, 'empty');
  assert.equal(fp.validateMeta({ size: fp.MAX_BYTES + 1, mimeType: 'application/pdf' }).code, 'too_large');
  assert.equal(fp.validateMeta({ size: 10, mimeType: 'application/x-msdownload' }).code, 'bad_type');
  assert.equal(fp.validateMeta({ size: 10, mimeType: '' }).code, 'bad_type');
  assert.ok(fp.validateMeta({ size: fp.MAX_BYTES, mimeType: 'image/heic' }).ok);
});

test('validateStored: content must match the type; HEIC by type only', () => {
  assert.ok(fp.validateStored({ size: 9, mimeType: 'application/pdf', head: PDF }).ok);
  assert.ok(fp.validateStored({ size: 9, mimeType: 'image/jpeg', head: JPEG }).ok);
  assert.ok(fp.validateStored({ size: 9, mimeType: 'image/png', head: PNG }).ok);
  assert.ok(fp.validateStored({ size: 9, mimeType: 'image/webp', head: WEBP }).ok);
  assert.ok(fp.validateStored({ size: 9, mimeType: 'image/heic', head: EXE }).ok);
  assert.equal(fp.validateStored({ size: 4, mimeType: 'application/pdf', head: EXE }).code, 'bad_content');
  assert.equal(fp.validateStored({ size: 9, mimeType: 'image/png', head: PDF }).code, 'bad_content');
  assert.equal(fp.validateStored({ size: 0, mimeType: 'application/pdf', head: [] }).code, 'empty');
});

// ---------- handler, with fetch replaced ----------
const REF = 'VN-TEST-ABCD';
const BOOKING = { id: '11111111-1111-1111-1111-111111111111', status: 'confirmed', visit_type: 'inspection', floor_plan_path: null, created_at: new Date().toISOString() };
const token = (ref = REF) => signBookingToken({ bookingReference: ref });

function setup({ booking = BOOKING, stored = { size: 9, type: 'application/pdf', head: PDF }, patchOk = true, signOk = true } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url: String(url), method, body: opts.body });
    const u = String(url);
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (u.includes('/rest/v1/payment_events')) return new Response(null, { status: 201 });
    if (u.includes('/rest/v1/bookings') && method === 'GET') return json(booking ? [booking] : []);
    if (u.includes('/rest/v1/bookings') && method === 'PATCH') return patchOk ? json([{ ...booking }]) : json({ message: 'boom' }, 500);
    if (u.includes('/object/list/')) return json([]);
    if (u.includes('/object/upload/sign/')) return signOk ? json({ url: '/object/upload/sign/floor_plans/x?token=tok123' }) : json({ message: 'down' }, 500);
    if (u.includes('/object/authenticated/')) {
      if (!stored) return json({ error: 'not_found' }, 404);
      return new Response(Buffer.from(stored.head), { status: 206, headers: { 'content-range': `bytes 0-15/${stored.size}`, 'content-type': stored.type } });
    }
    if (u.includes('/storage/v1/object/floor_plans') && method === 'DELETE') return json([]);
    throw new Error(`unexpected fetch ${method} ${u}`);
  };
  return calls;
}

async function call(body) {
  let status; let payload;
  const res = { setHeader() {}, status(s) { status = s; return this; }, json(p) { payload = p; return this; } };
  await handler({ method: 'POST', body }, res);
  return { status, payload };
}
const storageCalls = (calls) => calls.filter((c) => c.url.includes('/storage/v1'));
const patches = (calls) => calls.filter((c) => c.method === 'PATCH' && c.url.includes('/bookings'));
const deletes = (calls) => calls.filter((c) => c.method === 'DELETE');

const initBody = (o = {}) => ({ action: 'init', bookingReference: REF, token: token(), fileName: 'plan.pdf', fileSize: 1000, mimeType: 'application/pdf', ...o });

test('init: rejects empty / oversize / bad type before touching storage', async () => {
  for (const o of [{ fileSize: 0 }, { fileSize: fp.MAX_BYTES + 1 }, { mimeType: 'application/x-msdownload' }]) {
    const calls = setup();
    const r = await call(initBody(o));
    assert.equal(r.status, 422);
    assert.equal(storageCalls(calls).length, 0);
  }
});

test('init: wrong token, other booking, and Re-check rows are refused', async () => {
  setup();
  assert.equal((await call(initBody({ token: 'bad.token' }))).status, 403);
  assert.equal((await call(initBody({ token: token('VN-OTHER') }))).status, 403);
  assert.equal((await call(initBody({ bookingReference: `${REF}-RC`, token: token(`${REF}-RC`) }))).status, 403);
  setup({ booking: { ...BOOKING, visit_type: 'recheck' } });
  assert.equal((await call(initBody())).status, 403);
});

test('init: already attached, unconfirmed and too-old bookings are refused', async () => {
  setup({ booking: { ...BOOKING, floor_plan_path: 'x/y.pdf' } });
  assert.equal((await call(initBody())).status, 409);
  setup({ booking: { ...BOOKING, status: 'pending_payment' } });
  assert.equal((await call(initBody())).status, 409);
  setup({ booking: { ...BOOKING, created_at: new Date(Date.now() - 48 * 3600e3).toISOString() } });
  assert.equal((await call(initBody())).status, 409);
});

test('init: returns an upload URL for <booking id>/<safe name>', async () => {
  const calls = setup();
  const r = await call(initBody({ fileName: '../my plan (v2).pdf' }));
  assert.equal(r.status, 200);
  assert.equal(r.payload.objectName, 'my_plan__v2_.pdf');
  assert.ok(r.payload.uploadUrl.includes(`/object/upload/sign/floor_plans/${BOOKING.id}/my_plan__v2_.pdf?token=tok123`));
  const sign = calls.find((c) => c.url.includes('/object/upload/sign/') && c.method === 'POST');
  assert.ok(sign.url.includes(`${BOOKING.id}/my_plan__v2_.pdf`));
  assert.ok(!JSON.stringify(r.payload).includes('service-role-test-key'));
});

test('init: a storage failure is a 502 with a short message, not a throw', async () => {
  setup({ signOk: false });
  const r = await call(initBody());
  assert.equal(r.status, 502);
  assert.equal(r.payload.code, 'failed');
});

const completeBody = (o = {}) => ({ action: 'complete', bookingReference: REF, token: token(), fileName: 'Plan.pdf', objectName: 'plan.pdf', ...o });

test('complete: valid PDF saves both columns (path has no bucket name)', async () => {
  const calls = setup();
  const r = await call(completeBody());
  assert.equal(r.status, 200);
  assert.deepEqual(r.payload, { attached: true, fileName: 'Plan.pdf' });
  const body = JSON.parse(patches(calls)[0].body);
  assert.equal(body.floor_plan_path, `${BOOKING.id}/plan.pdf`);
  assert.equal(body.floor_plan_name, 'Plan.pdf');
  assert.equal(deletes(calls).length, 0);
});

test('complete: an .exe renamed .pdf is rejected, deleted, and not saved', async () => {
  const calls = setup({ stored: { size: 4, type: 'application/pdf', head: EXE } });
  const r = await call(completeBody({ fileName: 'virus.pdf', objectName: 'virus.pdf' }));
  assert.equal(r.status, 422);
  assert.equal(r.payload.code, 'bad_content');
  assert.equal(patches(calls).length, 0);
  assert.equal(deletes(calls).length, 1);
});

test('complete: an empty stored file is rejected and deleted', async () => {
  const calls = setup({ stored: { size: 0, type: 'application/pdf', head: [] } });
  const r = await call(completeBody());
  assert.equal(r.status, 422);
  assert.equal(patches(calls).length, 0);
  assert.equal(deletes(calls).length, 1);
});

test('complete: when the booking update fails the stored file is deleted', async () => {
  const calls = setup({ patchOk: false });
  const r = await call(completeBody());
  assert.equal(r.status, 502);
  assert.equal(deletes(calls).length, 1);
});

test('complete: unsafe object names and missing uploads are refused', async () => {
  setup();
  assert.equal((await call(completeBody({ objectName: '../other/x.pdf' }))).status, 400);
  setup({ stored: null });
  assert.equal((await call(completeBody())).status, 409);
});
