const { normalizeReportReason } = require('./_lib/report-reasons');
const { calculateQuote, getSiteUrl } = require('./_lib/config');
const {
  signBookingToken,
  getActiveCheckoutHolds,
  createCheckoutHold,
  getCheckoutHoldByRef,
  expireCheckoutHold,
  getBookingByReference,
  verifyBookingToken,
  getAgentContact,
} = require('./_lib/supabase');
const { isSlotOpen } = require('./_lib/availability');
const { logPaymentEvent, ziinaSummary, errorMessageOf } = require('./_lib/payment-log');
const { loadDirectRates, pricingForClient } = require('./_lib/rates');
const { lookupDiscount, applyDiscount, DISCOUNT_MESSAGES } = require('./_lib/discounts');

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
  if (d.type === 'partner') {
    // The booking form needs the partner price list to show the prices; the server still works out the real price on POST.
    return res.status(200).json({ valid: true, code: d.code, type: 'partner', rates: d.rates, agent: d.agent });
  }
  return res.status(200).json({ valid: true, code: d.code, type: 'percent', percent: d.percent });
}

// Ziina statuses where no money is on its way. 'requires_user_action' is an unfinished
// 3-D Secure check: a customer back on the booking page has left it. 'pending' is processing.
const UNPAID_STATUSES = ['requires_payment_instrument', 'requires_user_action', 'failed', 'canceled'];

// POST /api/checkout?release=1 { bookingReference, token }: the customer came back from the
// payment page. If nothing was paid, their time goes back on the calendar now instead of
// after 15 minutes. The signed token means only that browser can release the hold.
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
    // The hold still runs out by itself after 15 minutes.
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
      address,
      developer,
      dewaConnected = true,
      inspectionPurpose = 'Handover',
      accessInstructions,
      projectId,
      agentId,
      agentName,
      agentAgency,
      agentEmail,
      agentPhone,
      notes,
      termsAccepted,
      discountCode,
      paying,
    } = body;

    if (!termsAccepted) {
      return res.status(400).json({ error: 'You must accept the Vantage North Terms of Service.' });
    }
    if (!fullName || !email || !phone || !projectName || !areaCommunity || !unitNumber || !accessInstructions || !scheduledStart) {
      return res.status(400).json({ error: 'Please complete all required personal, unit, on-site access, and schedule fields.' });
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
    let partnerAgent = null;
    if (discountCode && String(discountCode).trim()) {
      const found = await lookupDiscount(discountCode);
      if (!found.ok) {
        return res.status(422).json({
          error: DISCOUNT_MESSAGES[found.reason],
          discountRejected: true,
          reason: found.reason,
        });
      }
      quote = applyDiscount(baseQuote, found.discount);
      if (found.discount.type === 'partner') partnerAgent = found.discount.agent;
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

    // Check temporary 15-minute checkout holds to prevent concurrent double-bookings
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

    // The client pays unless the booking link said paying=agent. Then payment emails go to the agent,
    // so we need an address for them before any money is taken.
    const paidBy = paying === 'agent' ? 'agent' : 'client';
    if (paidBy === 'agent') {
      const id = partnerAgent ? partnerAgent.id : agentId;
      const onFile = (await getAgentContact(id).catch(() => null))?.email;
      if (!onFile && !String(agentEmail || '').trim()) {
        return res.status(400).json({
          error: id
            ? "We don't have an email for this agent, so we can't send them the receipt. Please WhatsApp us on +971 58 556 5311."
            : "Please add the agent who is paying, with their email address.",
        });
      }
    }

    const bookingPayload = {
      paidBy,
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
      fullName: fullName.trim(),
      email: email.trim().toLowerCase(),
      phone: phone.trim(),
      projectId: projectId && /^[0-9a-f-]{36}$/i.test(String(projectId)) ? String(projectId) : null,
      projectName: projectName.trim(),
      areaCommunity: areaCommunity.trim(),
      unitNumber: unitNumber.trim(),
      address: address ? address.trim() : null,
      developer: developer ? developer.trim() : 'Not specified',
      dewaConnected: Boolean(dewaConnected),
      inspectionPurpose: normalizeReportReason(inspectionPurpose),
      accessInstructions: accessInstructions ? accessInstructions.trim() : 'Will coordinate prior to inspection',
      // A partner code belongs to its agent: the booking is attached to them whatever was picked on the form.
      agentId: partnerAgent
        ? partnerAgent.id
        : agentId && /^[0-9a-f-]{36}$/i.test(String(agentId)) ? String(agentId) : null,
      agentName: partnerAgent ? partnerAgent.name : agentName ? agentName.trim() : null,
      agentAgency: partnerAgent ? partnerAgent.agency : agentAgency ? agentAgency.trim() : null,
      agentEmail: partnerAgent ? null : agentEmail ? agentEmail.trim() : null,
      agentPhone: partnerAgent ? null : agentPhone ? agentPhone.trim() : null,
      notes: notes ? notes.trim() : null,
      termsAcceptedAt: new Date().toISOString(),
    };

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

    // Store temporary 15-minute slot hold + payload for webhook & confirmation lookup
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
      expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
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
      // Off until ZIINA_EMBEDDED_CHECKOUT=true (Ziina must approve the domain).
      embeddedUrl: process.env.ZIINA_EMBEDDED_CHECKOUT === 'true' ? ziinaData.embedded_url || null : null,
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
