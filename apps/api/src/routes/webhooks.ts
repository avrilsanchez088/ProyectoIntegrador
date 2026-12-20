import { Hono } from 'hono';
import { withTenantContext } from '../lib/tenant-db.js';
import { logger } from '../logger.js';
import { rateLimit } from '../middleware/rate-limit.js';

export const webhooksRouter = new Hono();

webhooksRouter.use('*', rateLimit({ windowMs: 60_000, max: 1_000 }));

// ─── WhatsApp Cloud API ─────────────────────────────────────────
webhooksRouter.get('/whatsapp', (c) => {
  const mode = c.req.query('hub.mode');
  const token = c.req.query('hub.verify_token');
  const challenge = c.req.query('hub.challenge');
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;

  if (mode === 'subscribe' && token && expected && token === expected) {
    return c.text(challenge ?? '', 200);
  }
  return c.text('forbidden', 403);
});

webhooksRouter.post('/whatsapp', async (c) => {
  const signature = c.req.header('x-hub-signature-256');
  const rawBody = await c.req.text();

  const secret = process.env.META_APP_SECRET;
  if (secret) {
    const ok = await verifyHmacSha256(rawBody, signature ?? '', secret);
    if (!ok) {
      logger.warn({ signature }, 'whatsapp webhook signature mismatch');
      return c.json({ error: 'invalid_signature' }, 401);
    }
  } else {
    logger.warn('META_APP_SECRET not set — accepting webhook unverified (demo mode only)');
  }

  try {
    const payload = JSON.parse(rawBody);
    logger.info({ entries: payload.entry?.length ?? 0 }, '📩 whatsapp webhook received');
  } catch {
    /* payload no JSON — ignorar */
  }

  return c.json({ received: true });
});

// ─── Mercado Pago ────────────────────────────────────────────────
webhooksRouter.post('/mercadopago', async (c) => {
  const expectedSecret = process.env.MP_WEBHOOK_SECRET;
  const givenSecret = c.req.query('secret') ?? c.req.header('x-mp-secret');

  if (expectedSecret && givenSecret !== expectedSecret) {
    return c.json({ error: 'invalid_secret' }, 401);
  }

  const payload = await c.req.json().catch(() => ({}));
  logger.info(
    { topic: payload.topic ?? payload.type, id: payload.data?.id ?? payload.id },
    '💳 mercadopago webhook received',
  );

  return c.json({ received: true });
});

// ─── Stripe ──────────────────────────────────────────────────────
webhooksRouter.post('/stripe', async (c) => {
  const sig = c.req.header('stripe-signature');
  const expected = process.env.STRIPE_WEBHOOK_SECRET;
  const rawBody = await c.req.text();

  if (!sig || !expected) {
    logger.warn('stripe webhook missing signature or secret not configured');
    return c.json({ error: 'invalid_signature' }, 401);
  }

  try {
    const event = JSON.parse(rawBody);
    logger.info({ type: event.type, id: event.id }, '💳 stripe webhook received (unverified)');
  } catch {
    /* ignore */
  }

  return c.json({ received: true });
});

// ─── Helpers ─────────────────────────────────────────────────────
async function verifyHmacSha256(body: string, headerSig: string, secret: string): Promise<boolean> {
  if (!headerSig.startsWith('sha256=')) return false;
  const expectedHex = headerSig.slice('sha256='.length);
  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
    const hex = Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return timingSafeEqual(hex, expectedHex);
  } catch {
    return false;
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// ─── Channex ─────────────────────────────────────────────────────
webhooksRouter.post('/channex', async (c) => {
  const secret = process.env.CHANNEX_WEBHOOK_SECRET;
  const givenSecret = c.req.header('x-channex-webhook-secret');

  if (!secret && process.env.NODE_ENV === 'production') {
    logger.error('CHANNEX_WEBHOOK_SECRET is required in production');
    return c.json({ error: 'webhook_secret_not_configured' }, 503);
  }

  if (secret && givenSecret !== secret) {
    logger.warn('channex webhook secret mismatch');
    return c.json({ error: 'invalid_secret' }, 401);
  }

  const payload = await c.req.json().catch(() => null);
  if (!payload) return c.json({ error: 'invalid_payload' }, 400);

  const event = payload.event as string;
  const propertyId = payload.property_id as string;

  logger.info({ event, propertyId }, '📩 [channex] webhook received');

  if (
    !['booking_new', 'booking_modification', 'booking_cancellation', 'non_acked_booking'].includes(
      event,
    )
  ) {
    return c.json({ received: true });
  }

  const revisionId = payload.payload?.revision_id ?? payload.payload?.booking_revision_id;
  if (typeof revisionId !== 'string' || !revisionId) {
    logger.warn({ event }, '⚠️ [channex] sin revision_id en payload');
    return c.json({ error: 'missing_revision_id' }, 400);
  }
  if (typeof propertyId !== 'string' || !propertyId) {
    return c.json({ error: 'missing_property_id' }, 400);
  }

  try {
    const { createDb, sql } = await import('@impacto/db');
    const { channexAdapter } = await import('../lib/sync-adapters/channex.js');
    const { syncAvailabilityToChannex } = await import('../lib/channex-availability.js');
    const rootDb = createDb(process.env.DATABASE_URL ?? '');

    const revision = await channexAdapter.getBookingRevision(revisionId);
    if (!revision?.booking_id) {
      throw new Error('Channex booking revision is missing booking_id');
    }

    const propertyMappings = (await rootDb.execute(sql`
      SELECT organization_id, property_id
      FROM channex_property_mappings
      WHERE channex_property_id = ${propertyId}
      LIMIT 2
    `)) as unknown as { organization_id: string; property_id: string }[];

    const propertyMapping = propertyMappings[0];
    if (propertyMappings.length !== 1 || !propertyMapping) {
      const error =
        propertyMappings.length === 0 ? 'property_mapping_not_found' : 'ambiguous_property_mapping';
      logger.warn({ propertyId, matches: propertyMappings.length }, error);
      return c.json({ error }, 409);
    }

    const { organization_id: organizationId } = propertyMapping;
    const isCancellation = event === 'booking_cancellation' || revision.status === 'cancelled';
    const existingBookingState = (await withTenantContext(organizationId, (tx) =>
      tx.execute(sql`
        SELECT id, status, unit_id, check_in, check_out
        FROM bookings
        WHERE organization_id = ${organizationId}
          AND source = 'channex'
          AND external_id = ${revision.booking_id}
        LIMIT 1
      `),
    )) as unknown as {
      id: string;
      status: string;
      unit_id: string;
      check_in: Date | string;
      check_out: Date | string;
    }[];

    // Channex provides an opaque revision ID, not an ordered version Impacto can compare.
    // Therefore cancellation is terminal unless a future reliable version signal is added.
    if (existingBookingState[0]?.status === 'cancelled') {
      if (isCancellation) {
        await syncAvailabilityToChannex({
          unitId: existingBookingState[0].unit_id,
          organizationId,
          checkIn: new Date(existingBookingState[0].check_in),
          checkOut: new Date(existingBookingState[0].check_out),
          availability: 1,
        });
      }
      await channexAdapter.ackBookingRevision(revisionId);
      return c.json({
        received: true,
        ignored: 'cancelled_booking',
        duplicate: isCancellation,
      });
    }

    const roomTypeId = revision.rooms?.[0]?.room_type_id;
    if (!roomTypeId) {
      logger.warn({ revisionId }, 'Channex revision has no room_type_id');
      return c.json({ error: 'missing_room_type_mapping' }, 409);
    }

    const unitMappings = (await withTenantContext(organizationId, (tx) =>
      tx.execute(sql`
        SELECT unit_id
        FROM channex_unit_mappings
        WHERE channex_room_type_id = ${roomTypeId}
          AND channex_property_id = ${propertyId}
          AND organization_id = ${organizationId}
        LIMIT 2
      `),
    )) as unknown as { unit_id: string }[];

    const unitMapping = unitMappings[0];
    if (unitMappings.length !== 1 || !unitMapping) {
      const error = unitMappings.length === 0 ? 'unit_mapping_not_found' : 'ambiguous_unit_mapping';
      logger.warn({ roomTypeId, organizationId, matches: unitMappings.length }, error);
      return c.json({ error }, 409);
    }

    const unitId = unitMapping.unit_id;
    const checkIn = new Date(revision.arrival_date);
    const checkOut = new Date(revision.departure_date);
    const amount = Number.parseFloat(revision.amount ?? '0');
    if (!Number.isFinite(amount)) {
      throw new Error('Channex booking revision has an invalid amount');
    }
    const totalCents = Math.round(amount * 100);
    const isModification = event === 'booking_modification' && !isCancellation;

    const bookingResult = await withTenantContext(organizationId, async (tx) => {
      if (isCancellation || isModification) {
        const existing = (await tx.execute(sql`
          SELECT id, status, check_in, check_out
          FROM bookings
          WHERE organization_id = ${organizationId}
            AND source = 'channex'
            AND external_id = ${revision.booking_id}
          LIMIT 1
          FOR UPDATE
        `)) as unknown as {
          id: string;
          status: string;
          check_in: Date | string;
          check_out: Date | string;
        }[];

        if (!existing[0]) return { kind: 'missing' as const };

        if (isCancellation) {
          if (existing[0].status === 'cancelled') {
            return {
              kind: 'already_cancelled' as const,
              oldCheckIn: existing[0].check_in,
              oldCheckOut: existing[0].check_out,
            };
          }

          await tx.execute(sql`
            UPDATE bookings
            SET status = 'cancelled', cancelled_at = now(), updated_at = now()
            WHERE id = ${existing[0].id}
              AND organization_id = ${organizationId}
              AND source = 'channex'
              AND external_id = ${revision.booking_id}
          `);
          return {
            kind: 'cancelled' as const,
            oldCheckIn: existing[0].check_in,
            oldCheckOut: existing[0].check_out,
          };
        }

        return {
          kind: 'modified' as const,
          id: existing[0].id,
          oldCheckIn: existing[0].check_in,
          oldCheckOut: existing[0].check_out,
        };
      }

      const inserted = (await tx.execute(sql`
        INSERT INTO bookings (
          organization_id, unit_id, source, status,
          check_in, check_out,
          guest_name, guest_email, guest_phone,
          total_cents, currency, external_id,
          guests_count, code
        ) VALUES (
          ${organizationId}, ${unitId}, 'channex', 'confirmed',
          ${revision.arrival_date}::timestamptz,
          ${revision.departure_date}::timestamptz,
          ${revision.customer?.name ?? 'Huésped'},
          ${revision.customer?.email ?? null},
          ${revision.customer?.phone ?? null},
          ${totalCents},
          ${revision.currency ?? 'USD'},
          ${revision.booking_id},
          1,
          ${`CH-${revision.booking_id.slice(0, 8).toUpperCase()}`}
        )
        ON CONFLICT (organization_id, external_id)
          WHERE source = 'channex' AND external_id IS NOT NULL
        DO NOTHING
        RETURNING id
      `)) as unknown as { id: string }[];

      return { kind: inserted[0] ? ('created' as const) : ('duplicate' as const) };
    });

    if (bookingResult.kind === 'missing') {
      return c.json({ error: 'booking_not_found_for_update' }, 409);
    }

    if (bookingResult.kind === 'created' || bookingResult.kind === 'duplicate') {
      await syncAvailabilityToChannex({
        unitId,
        organizationId,
        checkIn,
        checkOut,
        availability: 0,
      });
      const currentState = (await withTenantContext(organizationId, (tx) =>
        tx.execute(sql`
          SELECT status
          FROM bookings
          WHERE organization_id = ${organizationId}
            AND source = 'channex'
            AND external_id = ${revision.booking_id}
          LIMIT 1
        `),
      )) as unknown as { status: string }[];

      if (currentState[0]?.status === 'cancelled') {
        await syncAvailabilityToChannex({
          unitId,
          organizationId,
          checkIn,
          checkOut,
          availability: 1,
        });
        await channexAdapter.ackBookingRevision(revisionId);
        return c.json({ received: true, ignored: 'cancelled_booking' });
      }
    } else if (bookingResult.kind === 'modified') {
      await syncAvailabilityToChannex({
        unitId,
        organizationId,
        checkIn: new Date(bookingResult.oldCheckIn),
        checkOut: new Date(bookingResult.oldCheckOut),
        availability: 1,
      });
      await syncAvailabilityToChannex({
        unitId,
        organizationId,
        checkIn,
        checkOut,
        availability: 0,
      });
      const updated = (await withTenantContext(organizationId, (tx) =>
        tx.execute(sql`
          UPDATE bookings
          SET check_in = ${revision.arrival_date}::timestamptz,
              check_out = ${revision.departure_date}::timestamptz,
              total_cents = ${totalCents},
              updated_at = now()
          WHERE id = ${bookingResult.id}
            AND organization_id = ${organizationId}
            AND source = 'channex'
            AND external_id = ${revision.booking_id}
            AND status <> 'cancelled'
            AND check_in = ${bookingResult.oldCheckIn}::timestamptz
            AND check_out = ${bookingResult.oldCheckOut}::timestamptz
          RETURNING id
        `),
      )) as unknown as { id: string }[];

      if (!updated[0]) {
        const currentState = (await withTenantContext(organizationId, (tx) =>
          tx.execute(sql`
            SELECT status, unit_id, check_in, check_out
            FROM bookings
            WHERE id = ${bookingResult.id}
              AND organization_id = ${organizationId}
              AND source = 'channex'
              AND external_id = ${revision.booking_id}
            LIMIT 1
          `),
        )) as unknown as {
          status: string;
          unit_id: string;
          check_in: Date | string;
          check_out: Date | string;
        }[];

        if (currentState[0]?.status === 'cancelled') {
          await syncAvailabilityToChannex({
            unitId,
            organizationId,
            checkIn,
            checkOut,
            availability: 1,
          });
          await channexAdapter.ackBookingRevision(revisionId);
          return c.json({ received: true, ignored: 'cancelled_booking' });
        }

        await syncAvailabilityToChannex({
          unitId,
          organizationId,
          checkIn,
          checkOut,
          availability: 1,
        });
        if (currentState[0]) {
          await syncAvailabilityToChannex({
            unitId: currentState[0].unit_id,
            organizationId,
            checkIn: new Date(currentState[0].check_in),
            checkOut: new Date(currentState[0].check_out),
            availability: 0,
          });
        }

        return c.json({ error: 'booking_changed_during_processing' }, 409);
      }
    } else if (bookingResult.kind === 'cancelled' || bookingResult.kind === 'already_cancelled') {
      await syncAvailabilityToChannex({
        unitId,
        organizationId,
        checkIn: new Date(bookingResult.oldCheckIn),
        checkOut: new Date(bookingResult.oldCheckOut),
        availability: 1,
      });
    }

    await channexAdapter.ackBookingRevision(revisionId);
    return c.json({
      received: true,
      duplicate: bookingResult.kind === 'duplicate' || bookingResult.kind === 'already_cancelled',
    });
  } catch (err) {
    logger.error({ err, event, revisionId }, '❌ [channex] error procesando webhook');
    return c.json({ error: 'processing_failed' }, 500);
  }
});
