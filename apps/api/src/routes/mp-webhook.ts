import { and, createDb, eq, schema, setTenantContext } from '@impacto/db';
import { Hono } from 'hono';
import { env } from '../env.js';
import { decrypt, mp } from '../lib/mercadopago.js';

const db = createDb(env.APP_DATABASE_URL ?? env.DATABASE_URL);
export const mpWebhookRouter = new Hono();

interface MpPayment {
  status: string;
  external_reference: string;
  transaction_amount: number;
  currency_id: string;
}

// No se confía en el body: el pago se consulta a Mercado Pago con el token del alojamiento.
mpWebhookRouter.post('/:orgId', async (c) => {
  const orgId = c.req.param('orgId');
  const body = await c.req.json().catch(() => ({}));
  const id = String(c.req.query('data.id') ?? body.data?.id ?? '');
  const type = c.req.query('type') ?? body.type;
  if (type !== 'payment' || !/^\d+$/.test(id) || !/^[\w-]+$/.test(orgId)) {
    return c.json({ ignored: true });
  }

  await db.transaction(async (tx) => {
    await setTenantContext(tx, orgId);
    const [account] = await tx.select().from(schema.paymentAccounts);
    if (!account) return;
    const pay = await mp<MpPayment>(decrypt(account.accessTokenEnc), `/v1/payments/${id}`);
    if (!/^[0-9a-f-]{36}$/.test(pay.external_reference ?? '')) return;
    const [row] = await tx
      .select()
      .from(schema.bookingPayments)
      .where(eq(schema.bookingPayments.id, pay.external_reference));
    if (!row || row.status === 'approved' || row.status === 'refund_needed') return;

    const matches =
      Math.round(pay.transaction_amount * 100) === row.amountCents &&
      pay.currency_id === row.currency;
    let status = matches ? pay.status : 'amount_mismatch';

    if (status === 'approved') {
      const confirmed = await tx
        .update(schema.bookings)
        .set({ status: 'confirmed', updatedAt: new Date() })
        .where(and(eq(schema.bookings.id, row.bookingId), eq(schema.bookings.status, 'tentative')))
        .returning({ id: schema.bookings.id });
      // Pagó pero la reserva ya no estaba pendiente: revisar y devolver a mano.
      if (!confirmed.length) status = 'refund_needed';
    }
    await tx
      .update(schema.bookingPayments)
      .set({ status, mpPaymentId: id })
      .where(eq(schema.bookingPayments.id, row.id));
  });
  return c.json({ received: true });
});
