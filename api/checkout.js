const { normalizeReportReason } = require('./_lib/report-reasons');
const { calculateQuote, getSiteUrl } = require('./_lib/config');
const {
  signBookingToken,
  getActiveCheckoutHolds,
  createCheckoutHold,
  getCheckoutHoldByRef,
  expireCheckoutHold,
  extendCheckoutHold,
  getBookingByReference,
  verifyBookingToken,
} = require('./_lib/supabase');
const { isSlotOpen } = require('./_lib/availability');
const { domainAcceptsEmail } = require('./_lib/email-domain');
const { checkName, checkEmail, checkPhone } = require('../contact-rules');
const { logPaymentEvent, ziinaSummary, errorMessageOf } = require('./_lib/payment-log');
const { loadDirectRates, pricingForClient } = require('./_lib/rates');
const { lookupDiscount, applyDiscount, normalizeCode, DISCOUNT_MESSAGES } = require('./_lib/discounts');

// GET /api/checkout?discount=CODE: checks a discount code for the booking summary.
// Answers with the percentage only; the price is always worked out again on POST.
async function checkDiscount(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const code = (req.query && req.query.discount) || '';
  const result = await lookupDiscount(code);
  if (!result.ok) {
    return res.status(200).json({ valid: false, reason: result.reason, message: DISCOUNT_MESSAGES[result.reason] });
  }
  const d = result.discount;
  if (d.type === 'agent') {
    return res.status(200).json({ valid: true, code: d.code, type: 'agent' });
  }
  return res.status(200).json({ valid: true, code: d.code, type: 'percent', percent: d.percent });
}

// Ziina statuses where no money is on its way. 'requires_user_action' is an unfinished
// 3-D Secure check: a customer back on the booking page has left it. 'pending' is processing.
const UNPAID_STATUSES = ['requires_payment_instrument', 'requires_user_action', 'failed', 'canceled'];

// POST /api/checkout?release=1 { bookingReference, token }: the customer came back from the
// payment page. If nothing was paid, their time goes back on the calendar now. /pay also
// sends this when it is closed. The signed token means only that browser can release the hold.
// Answers { released: nothing paid and their time is not held, paid: the booking went through }.
async function releaseHold(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  let bookingReference = null;
  let intentId = null;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const booking = verifyBookingToken(body.token);
    if (!booking || booking.bookingReference !== body.bookingReference) {
      return res.status(403).json({ released: false, paid: false });
    }
    bookingReference = booking.bookingReference;

    const hold = await getCheckoutHoldByRef(bookingReference);
    // A confirmed booking deletes its hold.
    if (!hold) return res.status(200).json({ released: false, paid: Boolean((await getBookingByReference(bookingReference)).data) });
    intentId = hold.ziina_payment_intent_id;
    if (hold.status === 'processing' || hold.status === 'paid_unconfirmed') {
      return res.status(200).json({ released: false, paid: true });
    }

    const ziinaRes = await fetch(`https://api-v2.ziina.com/api/payment_intent/${encodeURIComponent(intentId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${process.env.ZIINA_API_KEY}` },
    });
    const ziinaData = await ziinaRes.json().catch(() => ({}));
    if (!ziinaRes.ok || !UNPAID_STATUSES.includes(ziinaData.status)) {
      return res.status(200).json({ released: false, paid: ziinaData.status === 'completed' });
    }
    // Already run out, or marked failed by the webhook: nothing is holding the time.
    if (hold.status !== 'pending' || !(new Date(hold.expires_at).getTime() > Date.now())) {
      return res.status(200).json({ released: true, paid: false });
    }

    const released = await expireCheckoutHold(bookingReference);
    if (released) {
      await logPaymentEvent({
        source: 'checkout',
        event: 'hold.released',
        bookingReference,
        intentId,
        ziinaStatus: ziinaData.status,
        message: 'Customer left payment without paying; the time is open again',
      });
    }
    return res.status(200).json({ released, paid: false });
  } catch (err) {
    // The hold still runs out by itself.
    await logPaymentEvent({
      source: 'checkout',
      event: 'hold.release_failed',
      level: 'warn',
      bookingReference,
      intentId,
      message: errorMessageOf(err),
    });
    return res.status(200).json({ released: false, paid: false });
  }
}

// How long a time stays held. With the embedded form, /pay asks again every 30 seconds while it
// is open, so the hold is short: a closed browser gives the time back within 3 minutes.
// Ziina's own page cannot do that, so a customer sent there gets the full 15.
const OPEN_PAGE_HOLD_MS = 3 * 60 * 1000;
const HOSTED_HOLD_MS = 15 * 60 * 1000;
const MAX_HOLD_MS = 30 * 60 * 1000;

// POST /api/checkout?hold=1 { bookingReference, token, hosted }: /pay is still open.
// Answers { held, taken }. taken: the hold ran out and somebody else has the time now.
async function keepHold(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const booking = verifyBookingToken(body.token);
    if (!booking || booking.bookingReference !== body.bookingReference) {
      return res.status(403).json({ held: false, taken: false });
    }
    const hold = await getCheckoutHoldByRef(booking.bookingReference);
    if (!hold || !['pending', 'abandoned'].includes(hold.status)) {
      return res.status(200).json({ held: Boolean(hold) && hold.status !== 'expired', taken: false });
    }
    const now = Date.now();
    const limit = new Date(hold.created_at).getTime() + MAX_HOLD_MS;
    if (!(limit > now)) return res.status(200).json({ held: false, taken: false });

    if (hold.status !== 'pending' || !(new Date(hold.expires_at).getTime() > now)) {
      // It ran out (e.g. the phone was in the bank's app). Take it back only if still free.
      const check = await isSlotOpen({
        startIso: hold.scheduled_start,
        durationMinutes: (new Date(hold.scheduled_end) - new Date(hold.scheduled_start)) / 60000,
        excludeRef: hold.booking_reference,
      });
      if (!check.ok) return res.status(200).json({ held: false, taken: false });
      if (!check.open) {
        // Never tell someone to start again while their payment may be going through.
        const ziinaRes = await fetch(`https://api-v2.ziina.com/api/payment_intent/${encodeURIComponent(hold.ziina_payment_intent_id)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${process.env.ZIINA_API_KEY}` },
        });
        const ziinaData = await ziinaRes.json().catch(() => ({}));
        const idle = ziinaRes.ok && UNPAID_STATUSES.includes(ziinaData.status) && ziinaData.status !== 'requires_user_action';
        return res.status(200).json({ held: false, taken: idle });
      }
    }
    const until = Math.min(now + (body.hosted ? HOSTED_HOLD_MS : OPEN_PAGE_HOLD_MS), limit);
    const held = await extendCheckoutHold(hold.booking_reference, new Date(until).toISOString());
    return res.status(200).json({ held, taken: false });
  } catch (err) {
    console.error('Error keeping checkout hold:', err);
    return res.status(200).json({ held: false, taken: false });
  }
}

module.exports = async function handler(req, res) {
  // GET /api/checkout?pricing=1: the direct price table (from public.rates) for the booking form.
  if (req.method === 'GET' && req.query && 'pricing' in req.query) {
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({ pricing: await pricingForClient() });
  }
  if (req.method === 'GET' && req.query && 'discount' in req.query) {
    return checkDiscount(req, res);
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (req.query && 'release' in req.query) {
    return releaseHold(req, res);
  }
  if (req.query && 'hold' in req.query) {
    return keepHold(req, res);
  }

  let bookingReference = null;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};

    const {
      propertyType,
      bedrooms,
      bathrooms,
      bedroomTier,
      buaSqft,
      packageType,
      recheck,
      scheduledStart,
      fullName,
      email,
      phone,
      projectName,
      areaCommunity,
      unitNumber,
      parkingNumber,
      address,
      developer,
      dewaConnected = true,
      inspectionPurpose = 'Handover',
      accessInstructions,
      projectId,
      notes,
      termsAccepted,
      discountCode,
      agentCode,
    } = body;

    if (!termsAccepted) {
      return res.status(400).json({ error: 'You must accept the Vantage North Terms of Service.' });
    }
    if (!fullName || !email || !phone || !projectName || !areaCommunity || !unitNumber || !accessInstructions || !scheduledStart) {
      return res.status(400).json({ error: 'Please complete all required personal, unit, on-site access, and schedule fields.' });
    }

    // Same rules as the booking page. "field" tells the page which box to point at.
    const nameCheck = checkName(fullName);
    if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error, field: 'fullName' });
    const emailCheck = checkEmail(email);
    if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error, field: 'email' });
    const phoneCheck = checkPhone(phone);
    if (!phoneCheck.ok) return res.status(400).json({ error: phoneCheck.error, field: 'phone' });
    if (!(await domainAcceptsEmail(emailCheck.value))) {
      return res.status(400).json({
        error: `"${emailCheck.value.split('@')[1]}" cannot receive email. Please check the part after the @.`,
        field: 'email',
      });
    }

    const baseQuote = calculateQuote({ propertyType, bedrooms, bathrooms, bedroomTier, buaSqft, packageType, recheck, rates: await loadDirectRates() });
    if (baseQuote.error) {
      return res.status(400).json({ error: baseQuote.error });
    }
    if (baseQuote.isLuxuryQuote) {
      return res.status(400).json({
        error: 'Luxury Homes require a custom quote.',
      });
    }

    // A discount code is checked here again (never trust the price from the browser). If it no
    // longer works, say so and let the client pay full price or try another code: nothing is held yet.
    let quote = baseQuote;
    let linkedAgent = null;
    if (discountCode && String(discountCode).trim()) {
      const found = await lookupDiscount(discountCode);
      if (!found.ok) {
        return res.status(422).json({
          error: DISCOUNT_MESSAGES[found.reason],
          discountRejected: true,
          reason: found.reason,
        });
      }
      if (found.discount.type === 'agent') linkedAgent = found.discount.agent;
      else quote = applyDiscount(baseQuote, found.discount);
    }

    const ziinaKey = process.env.ZIINA_API_KEY;
    if (!ziinaKey) {
      return res.status(500).json({ error: 'ZIINA_API_KEY is not configured on the server' });
    }

    const startDt = new Date(scheduledStart);
    if (Number.isNaN(startDt.getTime())) {
      return res.status(400).json({ error: 'Invalid scheduledStart datetime' });
    }
    const endDt = new Date(startDt.getTime() + quote.durationMinutes * 60 * 1000);

    // Check temporary checkout holds to prevent concurrent double-bookings
    // Only accept a time that is open right now.
    const check = await isSlotOpen({ startIso: startDt.toISOString(), durationMinutes: quote.durationMinutes });
    if (!check.ok) {
      return res.status(502).json({ error: 'We could not check that time just now. Please try again or WhatsApp us.' });
    }
    if (!check.open) {
      return res.status(409).json({ error: 'Sorry, that time is no longer available. Please pick another.' });
    }

    const holdsRes = await getActiveCheckoutHolds(startDt.toISOString(), endDt.toISOString());
    if ((holdsRes.data || []).length > 0) {
      return res.status(409).json({
        error: 'This time slot is currently reserved by another customer completing checkout. Please select another slot.',
      });
    }

    bookingReference = `VN-${Date.now().toString(36).toUpperCase()}-${Math.random()
      .toString(36)
      .slice(2, 6)
      .toUpperCase()}`;

    // The code from an agent's booking link. A code we can't match never blocks the payment: it is
    // kept on the booking and logged, so the agent can still be linked by hand.
    const linkCode = normalizeCode(agentCode).replace(/[^A-Z0-9_-]/g, '').slice(0, 40);
    if (linkCode && !linkedAgent) {
      const found = await lookupDiscount(linkCode);
      if (found.ok && found.discount.type === 'agent') linkedAgent = found.discount.agent;
    }

    const bookingPayload = {
      bookingReference,
      propertyType: quote.propertyType,
      bedrooms: quote.bedrooms,
      bathrooms: quote.bathrooms,
      bedroomTier: quote.bedroomTier,
      tierLabel: quote.tierLabel,
      packageType: quote.packageType,
      packageLabel: quote.packageLabel,
      recheck: quote.recheck,
      priceAed: quote.priceAed,
      amountFils: quote.amountFils,
      pricingBreakdown: quote.pricingBreakdown,
      subtotalAed: quote.subtotalAed ?? quote.priceAed,
      discountCode: quote.discount ? quote.discount.code : null,
      discountId: quote.discount ? quote.discount.id : null,
      discountPercent: quote.discount ? quote.discount.percent : null,
      discountAed: quote.discount ? quote.discount.amountAed : null,
      durationMinutes: quote.durationMinutes,
      kindOfApartment: quote.kindOfApartment,
      scheduledStart: startDt.toISOString(),
      scheduledEnd: endDt.toISOString(),
      fullName: nameCheck.value,
      email: emailCheck.value,
      phone: phoneCheck.value,
      projectId: projectId && /^[0-9a-f-]{36}$/i.test(String(projectId)) ? String(projectId) : null,
      projectName: projectName.trim(),
      areaCommunity: areaCommunity.trim(),
      unitNumber: unitNumber.trim(),
      // Studios and apartments only: houses park on their own plot.
      parkingNumber: ['Studio', 'Apartment'].includes(quote.propertyType)
        ? String(parkingNumber ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || null
        : null,
      address: address ? address.trim() : null,
      developer: developer ? developer.trim() : 'Not specified',
      dewaConnected: Boolean(dewaConnected),
      inspectionPurpose: normalizeReportReason(inspectionPurpose),
      accessInstructions: accessInstructions ? accessInstructions.trim() : 'Will coordinate prior to inspection',
      agentCode: linkCode || null,
      agentId: linkedAgent ? linkedAgent.id : null,
      agentName: linkedAgent ? linkedAgent.name : null,
      notes: notes ? notes.trim() : null,
      termsAcceptedAt: new Date().toISOString(),
    };

    if (linkCode && !linkedAgent) {
      await logPaymentEvent({
        source: 'checkout',
        event: 'agent.code_not_linked',
        level: 'warn',
        bookingReference,
        message: `Agent code ${linkCode} did not match an agent`,
      });
    }

    const token = signBookingToken(bookingPayload);
    const siteUrl = getSiteUrl(req);
    const successUrl = `${siteUrl}/booking-confirmation?booking_ref=${encodeURIComponent(bookingReference)}`;
    const cancelUrl = `${siteUrl}/book?cancelled=1&booking_ref=${encodeURIComponent(bookingReference)}`;
    const isTest = process.env.ZIINA_TEST_MODE === 'true';

    // Create Ziina Payment Intent (no permanent Supabase records until payment is confirmed)
    const ziinaMessage = `Vantage North Booking ${bookingReference}`.slice(0, 60);
    let ziinaRes;
    try {
      ziinaRes = await fetch('https://api-v2.ziina.com/api/payment_intent', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ziinaKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: quote.amountFils,
          currency_code: 'AED',
          message: ziinaMessage,
          success_url: successUrl,
          cancel_url: cancelUrl,
          // A declined card on Ziina's page comes back to the form too. Not sent with the
          // embedded form: /pay shows the decline and offers a retry there.
          ...(process.env.ZIINA_EMBEDDED_CHECKOUT === 'true' ? {} : { failure_url: cancelUrl }),
          test: isTest,
        }),
      });
    } catch (fetchErr) {
      await logPaymentEvent({
        source: 'checkout',
        event: 'ziina.intent_request_failed',
        level: 'error',
        bookingReference,
        message: `Could not reach Ziina: ${errorMessageOf(fetchErr)}`,
        details: { amount_fils: quote.amountFils, is_test: isTest },
      });
      return res.status(502).json({ error: 'Could not reach the payment provider. Please try again.' });
    }

    const ziinaData = await ziinaRes.json().catch(() => ({}));
    if (!ziinaRes.ok || !ziinaData.redirect_url) {
      await logPaymentEvent({
        source: 'checkout',
        event: 'ziina.intent_create_failed',
        level: 'error',
        bookingReference,
        intentId: ziinaData?.id,
        httpStatus: ziinaRes.status,
        ziinaStatus: ziinaData?.status,
        message: ziinaData?.message || 'Ziina did not return a checkout URL',
        details: { ziina: ziinaSummary(ziinaData), amount_fils: quote.amountFils, is_test: isTest },
      });
      return res.status(ziinaRes.status || 502).json({
        error: ziinaData?.message || 'Failed to create Ziina payment intent',
        details: ziinaData,
      });
    }

    const embeddedUrl = process.env.ZIINA_EMBEDDED_CHECKOUT === 'true' ? ziinaData.embedded_url || null : null;

    // Store temporary slot hold (see OPEN_PAGE_HOLD_MS) + payload for webhook & confirmation lookup
    await logPaymentEvent({
      source: 'checkout',
      event: 'ziina.intent_created',
      bookingReference,
      intentId: ziinaData.id,
      httpStatus: ziinaRes.status,
      ziinaStatus: ziinaData.status,
      details: {
        ziina: ziinaSummary(ziinaData),
        price_aed: quote.priceAed,
        discount_code: quote.discount ? quote.discount.code : null,
        discount_aed: quote.discount ? quote.discount.amountAed : null,
        scheduled_start: startDt.toISOString(),
      },
    });

    const holdRes = await createCheckoutHold({
      booking_reference: bookingReference,
      ziina_payment_intent_id: ziinaData.id,
      scheduled_start: startDt.toISOString(),
      scheduled_end: endDt.toISOString(),
      expires_at: new Date(Date.now() + (embeddedUrl ? OPEN_PAGE_HOLD_MS : HOSTED_HOLD_MS)).toISOString(),
      status: 'pending',
      payload: bookingPayload,
    });
    if (!holdRes.available) {
      // The customer can still pay and the redirect page can still confirm the
      // booking from the signed token, but the webhook will have nothing to
      // work from and the slot is not reserved.
      await logPaymentEvent({
        source: 'checkout',
        event: 'hold.save_failed',
        level: 'error',
        bookingReference,
        intentId: ziinaData.id,
        message: holdRes.error || 'Supabase not configured; checkout hold not saved',
        details: { scheduled_start: startDt.toISOString() },
      });
    }

    return res.status(200).json({
      bookingReference,
      paymentIntentId: ziinaData.id,
      checkoutUrl: ziinaData.redirect_url,
      // Ziina's payment form for an iframe on /pay. Keeps the customer on our
      // site, so a phone with the Ziina app installed does not hand off to it.
      // Off until ZIINA_EMBEDDED_CHECKOUT=true. Ziina approved
      // vantagenorth.ae only: on www it answers 403, so vercel.json redirects www there.
      embeddedUrl,
      token,
      isTest,
      priceAed: quote.priceAed,
      discountAed: quote.discount ? quote.discount.amountAed : 0,
    });
  } catch (err) {
    console.error('Error in /api/checkout:', err);
    await logPaymentEvent({
      source: 'checkout',
      event: 'checkout.exception',
      level: 'error',
      bookingReference,
      message: errorMessageOf(err),
    });
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
};
