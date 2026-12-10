// POST /api/floor-plan: attach an optional floor plan to a booking that already exists.
//
// Bookings are created after payment (see api/_lib/confirm-core.js), so this runs from the
// confirmation page once the booking is saved. The 4.5 MB function body limit is below the 15 MB
// allowed, so the file does not pass through here: two steps instead.
//   action "init":     checks the booking and the file's size/type, then returns a one-time
//                      upload URL (made with the service role) for <booking id>/<safe name>.
//   action "complete": reads the stored object's size, type and first bytes. Valid: saves
//                      floor_plan_path / floor_plan_name on the booking. Not valid, or the save
//                      fails: the object is deleted, so no file is left without a saved path.
// The bucket stays private, no anon policy is involved, and the service role key never leaves the server.

const {
  isSupabaseConfigured,
  verifyBookingToken,
  getBookingByReference,
  updateBookingByReference,
} = require('./_lib/supabase');
const fp = require('./_lib/floor-plan');
const { logPaymentEvent, errorMessageOf } = require('./_lib/payment-log');

const ATTACH_WINDOW_MS = 24 * 60 * 60 * 1000;
const OBJECT_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// The caller must hold the signed booking token from checkout; only that browser has it.
// The plan goes on the inspection booking only, never on a Re-check row (<ref>-RC).
async function loadBooking(body) {
  const ref = String(body.bookingReference || '');
  const tokenData = verifyBookingToken(body.token);
  if (!tokenData || tokenData.bookingReference !== ref || /-RC$/i.test(ref)) {
    throw new HttpError(403, 'This booking could not be verified.', 'forbidden');
  }
  const { data: booking } = await getBookingByReference(ref);
  if (!booking || !['confirmed', 'needs_reschedule'].includes(booking.status)) {
    throw new HttpError(409, 'The booking is not confirmed yet.', 'not_ready');
  }
  if (booking.visit_type === 'recheck') {
    throw new HttpError(403, 'A floor plan cannot be added to a Re-check.', 'forbidden');
  }
  if (booking.floor_plan_path) {
    throw new HttpError(409, 'A floor plan is already attached to this booking.', 'already_attached');
  }
  if (Date.now() - new Date(booking.created_at).getTime() > ATTACH_WINDOW_MS) {
    throw new HttpError(409, 'This booking is too old to attach a file online.', 'too_late');
  }
  return { ref, booking };
}

async function init(body) {
  const meta = fp.validateMeta({ size: body.fileSize, mimeType: body.mimeType });
  if (!meta.ok) throw new HttpError(422, meta.error, meta.code);
  const { ref, booking } = await loadBooking(body);

  // No plan is saved on this booking, so anything already in its folder is left over from an
  // attempt that did not finish. Clear it before starting again.
  const leftovers = await fp.listFolder(booking.id);
  await fp.deleteObjects(leftovers.map((n) => `${booking.id}/${n}`));

  let name = fp.sanitiseObjectName(body.fileName);
  let signed;
  try {
    signed = await fp.createSignedUpload(`${booking.id}/${name}`);
  } catch (err) {
    if (err.status !== 409) throw err;
    name = fp.withSuffix(name, Math.random().toString(36).slice(2, 8));
    signed = await fp.createSignedUpload(`${booking.id}/${name}`);
  }
  await logPaymentEvent({ source: 'floor_plan', event: 'floor_plan.init', bookingReference: ref });
  return { uploadUrl: signed.uploadUrl, objectName: name };
}

async function complete(body) {
  const { ref, booking } = await loadBooking(body);
  const objectName = String(body.objectName || '');
  if (!OBJECT_NAME_RE.test(objectName) || objectName.startsWith('.')) {
    throw new HttpError(400, 'Invalid file reference.', 'bad_request');
  }
  const path = `${booking.id}/${objectName}`;

  const stored = await fp.readObjectHead(path);
  if (!stored) throw new HttpError(409, 'The file was not received.', 'missing');

  const check = fp.validateStored(stored);
  if (!check.ok) {
    await fp.deleteObjects([path]).catch(() => {});
    await logPaymentEvent({
      source: 'floor_plan',
      event: 'floor_plan.rejected',
      level: 'warn',
      bookingReference: ref,
      details: { code: check.code, size: stored.size, mime: stored.mimeType },
    });
    throw new HttpError(422, check.error, check.code);
  }

  const fileName = fp.cleanOriginalName(body.fileName);
  try {
    const updated = await updateBookingByReference(ref, { floor_plan_path: path, floor_plan_name: fileName });
    if (!updated || !updated.data) throw new Error('Booking row was not updated');
  } catch (err) {
    await fp.deleteObjects([path]).catch(() => {});
    throw err;
  }
  await logPaymentEvent({ source: 'floor_plan', event: 'floor_plan.attached', bookingReference: ref, details: { size: stored.size } });
  return { attached: true, fileName };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  let ref = null;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    ref = body.bookingReference || null;
    if (!isSupabaseConfigured()) throw new HttpError(503, 'File upload is not available right now.', 'unavailable');
    if (body.action === 'init') return res.status(200).json(await init(body));
    if (body.action === 'complete') return res.status(200).json(await complete(body));
    throw new HttpError(400, 'Unknown action.', 'bad_request');
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    // Never blocks the booking: it is already saved. Logged for the team; the client sees a short note.
    console.error('Error in /api/floor-plan:', errorMessageOf(err));
    await logPaymentEvent({
      source: 'floor_plan',
      event: 'floor_plan.failed',
      level: 'error',
      bookingReference: ref,
      message: errorMessageOf(err),
    });
    return res.status(502).json({ error: "We couldn't attach your floor plan.", code: 'failed' });
  }
};

module.exports.HttpError = HttpError;
module.exports._internals = { init, complete };
