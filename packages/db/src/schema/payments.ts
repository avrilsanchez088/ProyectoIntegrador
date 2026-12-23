import { sql } from 'drizzle-orm';
import { integer, pgPolicy, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bookings } from './bookings';
import { organizations } from './organizations';

const tenant = sql`organization_id = current_setting('app.tenant_id', true)`;

export const paymentAccounts = pgTable(
  'payment_accounts',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    accessTokenEnc: text('access_token_enc').notNull(),
    nickname: text('nickname'),
    depositPercent: integer('deposit_percent').notNull().default(30),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  () => [pgPolicy('tenant_isolation', { for: 'all', using: tenant, withCheck: tenant })],
);

export const bookingPayments = pgTable(
  'booking_payments',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    status: text('status').notNull().default('pending'),
    initPoint: text('init_point'),
    mpPaymentId: text('mp_payment_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  () => [pgPolicy('tenant_isolation', { for: 'all', using: tenant, withCheck: tenant })],
);
