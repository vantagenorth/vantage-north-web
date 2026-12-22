const {
  isSupabaseConfigured,
  upsertClient,
  upsertDeveloper,
  findOrCreateProject,
  getProjectById,
  insertUnit,
  updateUnitRooms,
  findOrCreateAgent,
  getAgentById,
  getAgentContact,
  insertReport,
  insertBooking,
  insertPayment,
  updatePaymentByIntentId,
  getBookingByReference,
  deleteCheckoutHold,
  claimCheckoutHold,
  updateBookingByReference,
  isOverlapError,
} = require('./supabase');
const { createBookingEvent } = require('./google-calendar');
const { logPaymentEvent, errorMessageOf } = require('./payment-log');
const { manageButtonsHtml, emailShell, detailRows, escapeHtml } = require('./manage');

function formatDubaiTime(iso) {
  try {
    return new Intl.DateTimeFormat('en-AE', {
      timeZone: 'Asia/Dubai',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

async function sendResendEmail({ to, subject, html }) {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey || !to) {
    return { sent: false, reason: 'RESEND_API_KEY or recipient missing' };
  }
  const from = process.env.RESEND_FROM_EMAIL || 'Vantage North <bookings@vantagenorth.ae>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: Array.isArray(to) ? to : [to], subject, html }),
  });
  const data = await res.json();
  if (!res.ok) {
    return { sent: false, reason: data?.message || JSON.stringify(data) };
  }
  return { sent: true, id: data.id };
}

// What the payment bought, for payments.pricing_breakdown.
function paymentBreakdown(b) {
  const pb = b.pricingBreakdown;
  return {
    propertyType: b.propertyType || null,
    bedrooms: b.bedrooms ?? null,
    bathrooms: b.bathrooms ?? null,
    packageType: b.packageType || null,
    recheck: Boolean(b.recheck),
    ...(Array.isArray(pb) ? { lines: pb } : pb && typeof pb === 'object' ? pb : {}),
    totalAed: b.priceAed ?? (pb && pb.totalAed) ?? null,
  };
}

function buildItemizedRowsHtml(b) {
  const pb = b.pricingBreakdown;
  if (!pb) {
    return `<tr><td style="padding:6px 0; color:#646464;">${b.packageLabel}</td><td style="padding:6px 0; text-align:right;">${Number(b.priceAed).toLocaleString()} AED</td></tr>`;
  }
  const rows = [
    `<tr><td style="padding:4px 0; color:#646464;">Base Inspection (${b.propertyType}${pb.discountType === 'partner' ? ', partner rate' : ''})</td><td style="padding:4px 0; text-align:right;">${Number(pb.baseRateAed).toLocaleString()} AED</td></tr>`,
  ];
  // Per-room rate: stored on new bookings, derived for older ones.
  const roomRate = (count, amount) => Number(pb.extraRoomRateAed) || Math.round(Number(amount) / count);
  if (pb.extraBedrooms > 0) {
    rows.push(`<tr><td style="padding:4px 0; color:#646464;">Extra Bedrooms (${pb.extraBedrooms} × ${roomRate(pb.extraBedrooms, pb.extraBedroomAed)} AED)</td><td style="padding:4px 0; text-align:right;">${Number(pb.extraBedroomAed).toLocaleString()} AED</td></tr>`);
  }
  if (pb.extraBathrooms > 0) {
    rows.push(`<tr><td style="padding:4px 0; color:#646464;">Extra Bathrooms (${pb.extraBathrooms} × ${roomRate(pb.extraBathrooms, pb.extraBathroomAed)} AED)</td><td style="padding:4px 0; text-align:right;">${Number(pb.extraBathroomAed).toLocaleString()} AED</td></tr>`);
  }
  if (pb.recheckAed > 0) {
    rows.push(`<tr><td style="padding:4px 0; color:#646464;">Re-Check (one return visit within 90 days)</td><td style="padding:4px 0; text-align:right;">${Number(pb.recheckAed).toLocaleString()} AED</td></tr>`);
  }
  // Partner codes change the rates themselves, so the rows above already show the partner prices.
  if (pb.discountAed > 0 && pb.discountType !== 'partner') {
    rows.push(`<tr><td style="padding:4px 0; color:#047857;">Discount (${pb.discountCode}, ${pb.discountPercent}% off)</td><td style="padding:4px 0; text-align:right; color:#047857;">-${Number(pb.discountAed).toLocaleString()} AED</td></tr>`);
  }
  return rows.join('');
}

// When an agent pays, the client's confirmation carries no prices or payment details
// and the agent gets the receipt instead.
function buildConfirmationHtml(b, paymentStatus, slotTaken, { hidePrices = false } = {}) {
  const dubaiTime = formatDubaiTime(b.scheduledStart);
  const collisionBanner = slotTaken
    ? `
      <div style="margin:0 0 20px; padding:14px 16px; background:#FEF3C7; border:1px solid #F59E0B; border-radius:8px; font-size:13px; color:#92400E;">
        <strong>Schedule Notice:</strong> ${hidePrices ? 'Your booking was received' : 'Your payment succeeded'}, but your selected time slot was reserved by another client moments earlier. Our team will contact you shortly (or WhatsApp <strong>+971 58 556 5311</strong>) to confirm an alternate time at no extra cost.
      </div>`
    : '';
  const manageButtons = manageButtonsHtml(b.bookingReference, b.scheduledStart);
  return `
  <div style="font-family: 'Helvetica Neue', Arial, sans-serif; background:#FAFAFA; padding:32px 16px; color:#000000;">
    <div style="max-width:600px; margin:0 auto; background:#FFFFFF; border:1px solid #E5E5E5; border-radius:12px; padding:32px;">
      <img src="https://vantagenorth.ae/logo/vantage_north_logo_email_footer.png" alt="Vantage North" style="height:28px; width:auto; display:block; margin-bottom:20px;">
      <p style="font-size:12px; letter-spacing:0.08em; text-transform:uppercase; color:#646464; margin:0 0 8px;">Vantage North — ${hidePrices ? 'Booking Confirmed' : 'Booking Confirmed &amp; Payment Receipt'}</p>
      <h1 style="font-size:24px; margin:0 0 16px; font-weight:600;">Your Property Inspection is Booked</h1>
      <p style="font-size:15px; line-height:1.6; color:#2B2B2B; margin:0 0 20px;">
        Hi ${b.fullName}, thank you for booking with Vantage North. ${hidePrices ? 'Your inspection is confirmed and the details are below.' : 'Your payment has been confirmed and your receipt is below.'}
      </p>
      ${collisionBanner}
      <div style="background:#FAFAFA; border:1px solid #E5E5E5; border-radius:8px; padding:20px; margin-bottom:20px;">
        <table style="width:100%; border-collapse:collapse; font-size:14px;">
          <tr><td style="padding:6px 0; color:#646464;">Booking Reference</td><td style="padding:6px 0; text-align:right; font-weight:600;">${b.bookingReference}</td></tr>
          ${hidePrices ? '' : `<tr><td style="padding:6px 0; color:#646464;">Payment ID</td><td style="padding:6px 0; text-align:right; font-size:12px; color:#646464;">${b.intentId}</td></tr>`}
          <tr><td style="padding:6px 0; color:#646464;">Inspection Date &amp; Time</td><td style="padding:6px 0; text-align:right; font-weight:600;">${dubaiTime} (Dubai)</td></tr>
          <tr><td style="padding:6px 0; color:#646464;">Property</td><td style="padding:6px 0; text-align:right;">${b.propertyType} — ${b.bedroomTier}</td></tr>
          <tr><td style="padding:6px 0; color:#646464;">Unit / Project</td><td style="padding:6px 0; text-align:right;">${b.unitNumber}, ${b.projectName} (${b.areaCommunity})</td></tr>
          <tr><td style="padding:6px 0; color:#646464;">Reason for report</td><td style="padding:6px 0; text-align:right;">${b.inspectionPurpose}</td></tr>
        </table>
      </div>

      ${hidePrices ? '' : `<div style="background:#FAFAFA; border:1px solid #E5E5E5; border-radius:8px; padding:20px; margin-bottom:24px;">
        <p style="font-size:11px; letter-spacing:0.08em; text-transform:uppercase; color:#646464; margin:0 0 10px; font-weight:600;">Itemized Receipt</p>
        <table style="width:100%; border-collapse:collapse; font-size:14px;">
          ${buildItemizedRowsHtml(b)}
          <tr><td style="padding:10px 0 0; border-top:1px solid #E5E5E5; font-weight:600;">Total Paid</td><td style="padding:10px 0 0; border-top:1px solid #E5E5E5; text-align:right; font-weight:600;">${Number(b.priceAed).toLocaleString()} AED (${paymentStatus})</td></tr>
        </table>
      </div>`}

      ${b.recheck ? `
      <p style="font-size:13px; line-height:1.6; color:#2B2B2B; margin:0 0 16px;">
        <strong>Your Re-Check:</strong> it has no date yet. Once the developer has finished the repairs from your report, we will arrange the return visit with you.
      </p>` : ''}
      <p style="font-size:13px; line-height:1.6; color:#646464; margin:0 0 16px;">
        Please ensure DEWA (electricity &amp; water) and site access are arranged prior to the inspection. Your interactive digital report will be delivered on the same day as your inspection.
      </p>
      <p style="font-size:13px; color:#646464; margin:0 0 16px;">
        Questions? Reply to this email or WhatsApp us on <strong>+971 58 556 5311</strong>.
      </p>
      <p style="font-size:11px; color:#888888; margin:0;">
        Issued by <strong>Al Marsad Property Observer L.L.C S.O.C</strong> trading as <strong>Vantage North</strong> · Dubai, UAE
      </p>
      ${manageButtons}
    </div>
  </div>`;
}

// The paying agent's receipt. No reschedule or cancel buttons: those stay with the client.
function buildAgentReceiptHtml(b, agentName, paymentStatus, slotTaken) {
  return emailShell(`
      <p style="font-size:12px; letter-spacing:0.08em; text-transform:uppercase; color:#646464; margin:0 0 8px;">Vantage North — Payment Receipt</p>
      <h1 style="font-size:24px; margin:0 0 16px; font-weight:600;">Your payment receipt</h1>
      <p style="font-size:15px; line-height:1.6; color:#2B2B2B; margin:0 0 20px;">Hi ${escapeHtml(String(agentName || '').split(/\s+/)[0] || 'there')}, thank you. Your payment for ${escapeHtml(b.fullName)}'s inspection has been received.${slotTaken ? ' The chosen time was taken moments earlier, so we will be in touch to arrange another.' : ''}</p>
      ${detailRows([
        ['Booking Reference', b.bookingReference, true],
        ['Payment ID', b.intentId],
        ['Client', b.fullName],
        ['Inspection Date & Time', `${formatDubaiTime(b.scheduledStart)} (Dubai)`],
        ['Unit / Project', `${b.unitNumber}, ${b.projectName} (${b.areaCommunity})`],
      ])}
      <table style="width:100%; border-collapse:collapse; font-size:14px;">
        ${buildItemizedRowsHtml(b)}
        <tr><td style="padding:10px 0 0; border-top:1px solid #E5E5E5; font-weight:600;">Total Paid</td><td style="padding:10px 0 0; border-top:1px solid #E5E5E5; text-align:right; font-weight:600;">${Number(b.priceAed).toLocaleString()} AED (${paymentStatus})</td></tr>
      </table>`);
}

async function finalizeBooking(args) {
  const { bookingReference, paymentIntentId, trigger = null } = args;
  try {
    return await finalizeBookingInner(args);
  } catch (err) {
    await logPaymentEvent({
      source: 'finalize',
      event: 'finalize.failed',
      level: 'error',
      bookingReference,
      intentId: paymentIntentId,
      message: errorMessageOf(err),
      details: { trigger },
    });
    throw err;
  }
}

async function finalizeBookingInner({ bookingReference, paymentIntentId, tokenData, ziinaData, trigger = null }) {
  const logBase = { source: 'finalize', bookingReference, intentId: paymentIntentId };
  // 1. Idempotency check if booking already persisted in Supabase
  let existingBooking = null;
  if (isSupabaseConfigured()) {
    const dbRes = await getBookingByReference(bookingReference);
    existingBooking = dbRes.data;
  }

  if (existingBooking && (existingBooking.status === 'confirmed' || existingBooking.status === 'needs_reschedule')) {
    return {
      alreadyConfirmed: true,
      booking: {
        bookingReference: existingBooking.booking_reference,
        status: existingBooking.status,
        propertyType: tokenData?.propertyType || 'Property',
        bedroomTier: tokenData?.bedroomTier || '',
        packageLabel: tokenData?.packageLabel || 'Initial Inspection',
        priceAed: tokenData?.priceAed || existingBooking.payments?.[0]?.amount_aed || 0,
        pricingBreakdown: tokenData?.pricingBreakdown || null,
        scheduledStart: existingBooking.scheduled_start,
        scheduledEnd: existingBooking.scheduled_end,
        fullName: existingBooking.clients?.name || tokenData?.fullName,
        email: existingBooking.clients?.email || tokenData?.email,
        projectName: tokenData?.projectName || 'Dubai Property',
        areaCommunity: tokenData?.areaCommunity || 'Dubai',
        unitNumber: tokenData?.unitNumber || 'TBD',
        inspectionPurpose: tokenData?.inspectionPurpose || 'Handover',
        slotTaken: existingBooking.status === 'needs_reschedule',
        intentId: existingBooking.payments?.[0]?.ziina_payment_intent_id || paymentIntentId,
      },
      supabaseSynced: true,
    };
  }

  // Atomic lock: ensure webhook and redirect don't both run finalizeBooking simultaneously
  const claim = await claimCheckoutHold(bookingReference);
  await logPaymentEvent({
    ...logBase,
    event: claim.claimed ? 'finalize.started' : 'finalize.claim_busy',
    message: claim.claimed ? null : 'Another request is already confirming this booking; waiting for it',
    details: { trigger, hold_lock_available: claim.available },
  });
  if (claim.available && !claim.claimed) {
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const retryDb = await getBookingByReference(bookingReference);
      const found = retryDb.data;
      if (found && (found.status === 'confirmed' || found.status === 'needs_reschedule')) {
        return {
          alreadyConfirmed: true,
          booking: {
            bookingReference: found.booking_reference,
            status: found.status,
            propertyType: tokenData?.propertyType || 'Property',
            bedroomTier: tokenData?.bedroomTier || '',
            packageLabel: tokenData?.packageLabel || 'Initial Inspection',
            priceAed: tokenData?.priceAed || found.payments?.[0]?.amount_aed || 0,
            pricingBreakdown: tokenData?.pricingBreakdown || null,
            scheduledStart: found.scheduled_start,
            scheduledEnd: found.scheduled_end,
            fullName: found.clients?.name || tokenData?.fullName,
            email: found.clients?.email || tokenData?.email,
            projectName: tokenData?.projectName || 'Dubai Property',
            areaCommunity: tokenData?.areaCommunity || 'Dubai',
            unitNumber: tokenData?.unitNumber || 'TBD',
            inspectionPurpose: tokenData?.inspectionPurpose || 'Handover',
            slotTaken: found.status === 'needs_reschedule',
            intentId: found.payments?.[0]?.ziina_payment_intent_id || paymentIntentId,
          },
          supabaseSynced: true,
        };
      }
    }
    await logPaymentEvent({
      ...logBase,
      event: 'finalize.claim_wait_timeout',
      level: 'warn',
      message: 'Other request did not finish within 6 seconds; continuing with this one',
      details: { trigger },
    });
  }

  const b = { ...tokenData, intentId: paymentIntentId };

  // Who gets the receipt and any refund notice. A typed-in address is the fallback.
  let payer = null;
  if (b.paidBy === 'agent') {
    const onFile = await getAgentContact(b.agentId).catch(() => null);
    payer = { name: onFile?.name || b.agentName || '', email: onFile?.email || b.agentEmail || null };
  }

  // 2. A clash with another booking is caught when the booking row is saved (database
  // rule bookings_no_overlap); the Google Calendar event is added after that.
  let slotTaken = false;
  let googleEventId = null;
  let googleWarning = null;

  let bookingStatus = 'confirmed';

  // 3. Create all Supabase records ONLY now that payment is verified
  let supabaseSynced = false;
  let reportId = null;
  let normWarning = null;
  let reportWarning = null;
  if (isSupabaseConfigured()) {
    try {
      const clientRes = await upsertClient({
        fullName: b.fullName,
        email: b.email,
        phone: b.phone,
      });
      const clientId = clientRes.data.id;

      let developerId = null;
      let projectId = null;
      let unitId = null;
      let agentId = null;

      try {
        if (b.developer && b.developer !== 'Not specified') {
          const dev = await upsertDeveloper(b.developer);
          developerId = dev?.id || null;
        }

        // Client picked a saved project from the search: link to it instead of matching by spelling
        const pickedProject = b.projectId ? await getProjectById(b.projectId) : null;
        const project = pickedProject || await findOrCreateProject({
          name: b.projectName,
          area: b.areaCommunity,
          developerId,
        });
        projectId = project?.id || null;
        if (pickedProject && !developerId) developerId = pickedProject.developer_id || null;

        const unit = await insertUnit({
          unitNo: b.unitNumber,
          type: b.propertyType,
          beds: b.bedrooms ?? b.bedroomTier,
          developer: developerId || (b.developer !== 'Not specified' ? b.developer : null),
          project: projectId || b.projectName,
          dewaActive: b.dewaConnected,
          accessNotes: b.accessInstructions,
        });
        unitId = unit?.id || null;
        if (unitId) {
          // Also refreshes a unit that was saved before, so the row matches what this client picked
          const rooms = await updateUnitRooms(unitId, { bedrooms: b.bedrooms, bathrooms: b.bathrooms });
          if (rooms.error) {
            await logPaymentEvent({
              ...logBase,
              event: 'finalize.unit_rooms_failed',
              level: 'warn',
              message: rooms.error,
            }).catch(() => {});
          }
        }

        // An agent the client picked from the suggestion wins; otherwise match/create by details
        const picked = b.agentId ? await getAgentById(b.agentId) : null;
        if (picked) {
          agentId = picked.id;
        } else if (b.agentName) {
          const agent = await findOrCreateAgent({
            fullName: b.agentName,
            agency: b.agentAgency,
            email: b.agentEmail,
            phone: b.agentPhone,
          });
          agentId = agent?.id || null;
        }
      } catch (normErr) {
        normWarning = normErr.message;
        console.warn('Normalized property/agent sync warning:', normErr.message);
      }

      try {
        const report = await insertReport({
          clientId,
          unitId,
          agentId,
          reportType: b.inspectionPurpose || 'Handover',
          status: 'draft',
        });
        reportId = report?.id || null;
      } catch (repErr) {
        reportWarning = repErr.message;
        console.warn('Report creation warning:', repErr.message);
      }

      const summaryNotesFor = (collided) =>
        [
          `Package: ${b.packageLabel} (${b.priceAed} AED)`,
          `Purpose: ${b.inspectionPurpose}`,
          collided ? 'SLOT_TAKEN: Slot taken during checkout — needs reschedule' : null,
          b.notes,
        ]
          .filter(Boolean)
          .join(' | ');

      const bookingRow = {
        booking_reference: b.bookingReference,
        client_id: clientId,
        unit_id: unitId,
        agent_id: agentId,
        report_id: reportId,
        status: bookingStatus,
        scheduled_date: b.scheduledStart.slice(0, 10),
        scheduled_start: b.scheduledStart,
        scheduled_end: b.scheduledEnd,
        timezone: 'Asia/Dubai',
        terms_accepted: true,
        terms_accepted_at: b.termsAcceptedAt,
        notes: summaryNotesFor(false),
      };
      let bookingRes;
      try {
        bookingRes = await insertBooking(bookingRow);
      } catch (insErr) {
        // Another booking already holds this time (database rule bookings_no_overlap).
        // Save it as needs_reschedule so the payment is never lost.
        if (!isOverlapError(insErr)) throw insErr;
        slotTaken = true;
        bookingStatus = 'needs_reschedule';
        await logPaymentEvent({
          ...logBase,
          source: 'calendar',
          event: 'booking.slot_collision',
          level: 'error',
          message: 'Slot was taken during checkout; booking saved as needs_reschedule',
          details: { start: b.scheduledStart },
        });
        bookingRes = await insertBooking({
          ...bookingRow,
          status: bookingStatus,
          notes: summaryNotesFor(true),
        });
      }

      await insertPayment({
        booking_id: bookingRes.data.id,
        client_id: clientId,
        report_id: null,
        provider: 'ziina',
        ziina_payment_intent_id: b.intentId,
        total: b.priceAed,
        amount_aed: b.priceAed,
        amount_fils: b.amountFils,
        currency: 'AED',
        status: 'paid',
        is_test: Boolean(ziinaData?.is_test),
        checkout_url: ziinaData?.redirect_url || null,
        paid_at: new Date().toISOString(),
        raw_response: ziinaData,
        package_label: b.packageLabel || null,
        pricing_breakdown: {
          ...paymentBreakdown(b),
          ...(payer ? { paidBy: 'agent', payerName: payer.name, payerEmail: payer.email } : {}),
        },
        // Only sent when a code was used, so payments without one never depend on these columns.
        ...(b.discountCode
          ? {
              discount_code: b.discountCode,
              discount_id: b.discountId ?? null,
              discount_percent: b.discountPercent ?? null,
              discount_aed: b.discountAed ?? null,
            }
          : {}),
      });

      if (reportId) {
        try {
          await updatePaymentByIntentId(b.intentId, { report_id: reportId });
        } catch (payRepErr) {
          console.warn('Payment report_id link warning:', payRepErr.message);
        }
      }

      // The Re-check add-on is its own booking with no date yet: it is arranged after the
      // inspection, once the developer has done the fixes. A failure here never undoes the
      // paid inspection booking; it is logged so the team can add the Re-check by hand.
      if (b.recheck) {
        try {
          await insertBooking({
            booking_reference: `${b.bookingReference}-RC`,
            client_id: clientId,
            unit_id: unitId,
            agent_id: agentId,
            report_id: reportId,
            status: 'confirmed',
            visit_type: 'recheck',
            parent_booking_id: bookingRes.data.id,
            scheduled_date: null,
            scheduled_start: null,
            scheduled_end: null,
            timezone: 'Asia/Dubai',
            terms_accepted: true,
            terms_accepted_at: b.termsAcceptedAt,
            notes: [
              `Package: Re-Check${b.pricingBreakdown?.recheckAed ? ` (${b.pricingBreakdown.recheckAed} AED)` : ''}`,
              `Bought with ${b.bookingReference}`,
            ].join(' | '),
          });
          await logPaymentEvent({ ...logBase, event: 'recheck.created' });
        } catch (recheckErr) {
          await logPaymentEvent({
            ...logBase,
            event: 'recheck.create_failed',
            level: 'error',
            message: errorMessageOf(recheckErr),
          });
        }
      }

      await deleteCheckoutHold(b.bookingReference);
      supabaseSynced = true;
    } catch (syncErr) {
      // The checkout hold stays in 'processing', which the health check alerts on.
      await logPaymentEvent({
        ...logBase,
        source: 'finalize',
        event: 'supabase.sync_failed',
        level: 'error',
        message: errorMessageOf(syncErr),
        details: { slot_taken: slotTaken },
      });
      throw syncErr;
    }
    await logPaymentEvent({
      ...logBase,
      event: 'supabase.synced',
      details: {
        booking_status: bookingStatus,
        report_id: reportId,
        warnings: [normWarning, reportWarning].filter(Boolean).map((w) => String(w).slice(0, 300)),
      },
    });
  }

  // 3b. Our own calendar: put the booking in Google Calendar (no attendees, so Google
  // emails nobody). A failure here does not undo the booking; Andy is told in his email.
  if (!slotTaken) {
    try {
      googleEventId = await createBookingEvent({
        ref: b.bookingReference,
        start: b.scheduledStart,
        end: b.scheduledEnd,
        title: `Inspection ${b.bookingReference} · ${b.propertyType} ${b.bedroomTier || ''}`.trim(),
        location: [b.unitNumber, b.projectName, b.areaCommunity].filter(Boolean).join(', '),
        clientName: b.fullName,
        clientEmail: b.email,
        clientPhone: b.phone,
        details: [
          `Package: ${b.packageLabel} (${b.priceAed} AED)`,
          `Purpose: ${b.inspectionPurpose || 'Handover'}`,
          `DEWA on: ${b.dewaConnected ? 'Yes' : 'No'}`,
          `Developer: ${b.developer || 'Not specified'}`,
          `Access: ${b.accessInstructions || 'N/A'}`,
          b.agentName ? `Agent: ${b.agentName}${b.agentPhone ? ` (${b.agentPhone})` : ''}` : null,
          b.notes ? `Notes: ${b.notes}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
      });
      if (supabaseSynced) {
        await updateBookingByReference(b.bookingReference, { google_event_id: googleEventId }).catch(async (e) => {
          await logPaymentEvent({ ...logBase, source: 'calendar', event: 'calendar.event_id_save_failed', level: 'warn', message: errorMessageOf(e) });
        });
      }
      await logPaymentEvent({ ...logBase, source: 'calendar', event: 'calendar.event_created', details: { google_event_id: googleEventId } });
    } catch (gErr) {
      googleWarning = errorMessageOf(gErr);
      await logPaymentEvent({
        ...logBase,
        source: 'calendar',
        event: 'calendar.event_create_failed',
        level: 'error',
        message: googleWarning,
      });
    }
  }

  // 4. Send confirmation / receipt email via Resend
  const paymentStatus = ziinaData?.is_test ? 'Paid (Test Mode)' : 'Paid';
  const emailHtml = buildConfirmationHtml(b, paymentStatus, slotTaken);
  const customerEmailResult = await sendResendEmail({
    to: b.email,
    subject: slotTaken
      ? `Vantage North Payment Received — Reschedule Needed (${b.bookingReference})`
      : `Vantage North Booking Confirmed${payer ? '' : ' & Receipt'} — ${b.bookingReference}`,
    html: payer ? buildConfirmationHtml(b, paymentStatus, slotTaken, { hidePrices: true }) : emailHtml,
  });

  if (payer) {
    const receipt = await sendResendEmail({
      to: payer.email,
      subject: `Vantage North Payment Receipt — ${b.bookingReference}`,
      html: buildAgentReceiptHtml(b, payer.name, paymentStatus, slotTaken),
    });
    await logPaymentEvent({
      ...logBase,
      event: receipt.sent ? 'email.payer_sent' : 'email.payer_failed',
      level: receipt.sent ? 'info' : 'error',
      message: receipt.sent ? null : receipt.reason,
    });
  }

  await logPaymentEvent({
    ...logBase,
    source: 'finalize',
    event: customerEmailResult.sent ? 'email.customer_sent' : 'email.customer_failed',
    level: customerEmailResult.sent ? 'info' : 'error',
    message: customerEmailResult.sent ? null : customerEmailResult.reason,
    details: customerEmailResult.sent ? { resend_id: customerEmailResult.id } : null,
  });

  const adminEmail = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (adminEmail && adminEmail.toLowerCase() !== b.email.toLowerCase()) {
    await sendResendEmail({
      to: adminEmail,
      subject: slotTaken
        ? `[ACTION REQUIRED: Slot Collision] ${b.bookingReference} — ${b.projectName}`
        : googleWarning
          ? `[ACTION REQUIRED: Add to Google Calendar] ${b.bookingReference} — ${b.projectName} (${b.priceAed} AED)`
          : `[New Paid Booking] ${b.bookingReference} — ${b.projectName} (${b.priceAed} AED)`,
      html: googleWarning
        ? `<p style="font-family:Arial,sans-serif;font-size:14px;color:#92400E;background:#FEF3C7;padding:12px;border-radius:8px;">This booking could not be added to your Google Calendar automatically (${googleWarning}). Please add it by hand.</p>${emailHtml}`
        : emailHtml,
    });
  }

  await logPaymentEvent({
    ...logBase,
    event: 'finalize.completed',
    details: { trigger, booking_status: bookingStatus, supabase_synced: supabaseSynced },
  });

  return {
    confirmed: true,
    booking: {
      ...b,
      status: bookingStatus,
      googleEventId,
      slotTaken,
      reportId,
    },
    isTest: Boolean(ziinaData?.is_test),
    supabaseSynced,
    googleWarning,
    normWarning,
    reportWarning,
    emailResult: customerEmailResult,
  };
}

module.exports = {
  finalizeBooking,
  sendResendEmail,
  buildConfirmationHtml,
  buildAgentReceiptHtml,
};
