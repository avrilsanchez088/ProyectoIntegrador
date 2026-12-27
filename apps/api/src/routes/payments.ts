import { createDb, eq, schema, sql } from '@impacto/db';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { env } from '../env.js';
import { decrypt, encrypt, mp } from '../lib/mercadopago.js';
import {
  type AppEnv,
  getActiveOrgId,
  requireAuth,
  requireOrganization,
} from '../middleware/auth.js';
import { getTenantDb, rlsContext } from '../middleware/tenant.js';

const adminDb = createDb(env.DATABASE_URL);

async function requireOwnerOrAdmin(c: Context<AppEnv>, next: () => Promise<void>) {
  const rows = await adminDb.execute<{ role: string }>(sql`
    SELECT role FROM members
    WHERE organization_id = ${getActiveOrgId(c)} AND user_id = ${c.get('user').id}
    LIMIT 1
  `);
  if (!['owner', 'admin'].includes(rows[0]?.role ?? '')) {
    return c.json({ error: 'forbidden' }, 403);
  }
  await next();
}

export const paymentsRouter = new Hono<AppEnv>();
paymentsRouter.use('*', requireAuth, requireOrganization, rlsContext);

const accountSchema = z.object({
  accessToken: z.string().trim().min(20),
});

// Nunca devuelve el token.
paymentsRouter.get('/account', async (c) => {
  const [a] = await getTenantDb(c).select().from(schema.paymentAccounts);
  return c.json({
    data: a ? { nickname: a.nickname } : null,
  });
});

paymentsRouter.put('/account', requireOwnerOrAdmin, async (c) => {
  const parsed = accountSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: 'validation_error' }, 400);
  const { accessToken } = parsed.data;

  const me = await mp<{ nickname?: string }>(accessToken, '/users/me').catch(() => null);
  if (!me) return c.json({ error: 'invalid_token' }, 400);

  const values = {
    accessTokenEnc: encrypt(accessToken),
    nickname: me.nickname ?? null,
    updatedAt: new Date(),
  };
  await getTenantDb(c)
    .insert(schema.paymentAccounts)
    .values({ organizationId: getActiveOrgId(c), ...values })
    .onConflictDoUpdate({ target: schema.paymentAccounts.organizationId, set: values });
  return c.json({ data: { nickname: values.nickname } });
});

paymentsRouter.post('/bookings/:id/link', requireOwnerOrAdmin, async (c) => {
  const bookingId = c.req.param('id');

  if (!bookingId) return c.json({ error: 'invalid_booking_id' }, 400);

  const db = getTenantDb(c);
  const orgId = getActiveOrgId(c);
  const [account] = await db.select().from(schema.paymentAccounts);

  if (!account) return c.json({ error: 'mercadopago_not_connected' }, 409);

  const [booking] = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.id, bookingId));
  if (!booking) return c.json({ error: 'not_found' }, 404);
  if (booking.status !== 'tentative') return c.json({ error: 'booking_not_tentative' }, 409);

  const amountCents = booking.totalCents;
  if (amountCents <= 0) return c.json({ error: 'booking_without_total' }, 409);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const [payment] = await db
    .insert(schema.bookingPayments)
    .values({
      organizationId: orgId,
      bookingId: booking.id,
      amountCents,
      currency: booking.currency,
      expiresAt,
    })
    .returning();
  if (!payment) return c.json({ error: 'internal_error' }, 500);

  const pref = await mp<{ init_point: string }>(
    decrypt(account.accessTokenEnc),
    '/checkout/preferences',
    {
      items: [
        {
          title: `Reserva ${booking.code}`,
          quantity: 1,
          unit_price: amountCents / 100,
          currency_id: booking.currency,
        },
      ],
      external_reference: payment.id,
      notification_url: `${env.PUBLIC_API_URL}/api/webhooks/mp/${orgId}`,
      expires: true,
      expiration_date_to: expiresAt.toISOString(),
    },
  );
  await db
    .update(schema.bookingPayments)
    .set({ initPoint: pref.init_point })
    .where(eq(schema.bookingPayments.id, payment.id));
  return c.json({ data: { url: pref.init_point, amountCents, currency: booking.currency } }, 201);
});
