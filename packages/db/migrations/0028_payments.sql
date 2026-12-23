CREATE TABLE IF NOT EXISTS payment_accounts (
  organization_id  text PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  access_token_enc text NOT NULL,
  nickname         text,
  deposit_percent  integer NOT NULL DEFAULT 30 CHECK (deposit_percent BETWEEN 1 AND 100),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS booking_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  booking_id      uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  amount_cents    integer NOT NULL,
  currency        text NOT NULL,
  status          text NOT NULL DEFAULT 'pending',
  init_point      text,
  mp_payment_id   text,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE payment_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE payment_accounts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON payment_accounts FOR ALL USING (organization_id = current_setting('app.tenant_id', true)) WITH CHECK (organization_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
ALTER TABLE booking_payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE booking_payments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON booking_payments FOR ALL USING (organization_id = current_setting('app.tenant_id', true)) WITH CHECK (organization_id = current_setting('app.tenant_id', true));
