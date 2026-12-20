import { readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type TestBooking = {
  id: string;
  organization_id: string;
  unit_id: string;
  source: 'channex';
  status: string;
  check_in: string;
  check_out: string;
  total_cents: number;
  currency: string;
  external_id: string;
};

type TestAvailabilitySync = {
  unitId: string;
  organizationId: string;
  checkIn: Date;
  checkOut: Date;
  availability: 0 | 1;
};

const mocks = vi.hoisted(() => {
  const state = {
    propertyMappings: [] as {
      organization_id: string;
      property_id: string;
      channex_property_id: string;
    }[],
    unitMappings: [] as {
      organization_id: string;
      unit_id: string;
      channex_property_id: string;
      channex_room_type_id: string;
    }[],
    bookings: new Map<string, TestBooking>(),
    nextId: 1,
  };
  const execute = vi.fn(async (_query: unknown): Promise<unknown[]> => []);
  const sql = vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    queryChunks: strings.flatMap((value, index) => {
      const chunks: unknown[] = [{ constructor: { name: 'StringChunk' }, value: [value] }];
      if (index < values.length) {
        chunks.push({ constructor: { name: 'Param' }, value: values[index] });
      }
      return chunks;
    }),
  }));
  const tx = { execute };
  const withTenantContext = vi.fn(
    async (_organizationId: string, operation: (transaction: typeof tx) => Promise<unknown>) =>
      operation(tx),
  );
  const createDb = vi.fn(() => ({ execute }));
  const channexAdapter = {
    getBookingRevision: vi.fn(async (_revisionId: string) => ({
      id: 'revision-1',
      booking_id: 'booking-12345678',
      status: 'confirmed',
      arrival_date: '2026-08-10T00:00:00.000Z',
      departure_date: '2026-08-13T00:00:00.000Z',
      rooms: [{ room_type_id: 'room-type-a', rate_plan_id: 'rate-plan-a' }],
      customer: { name: 'Test Guest', email: 'guest@example.test', phone: null },
      amount: '125.50',
      currency: 'USD',
      channel_id: 'channel-a',
    })),
    ackBookingRevision: vi.fn(async (_revisionId: string) => {}),
  };
  const syncAvailabilityToChannex = vi.fn(async (_params: TestAvailabilitySync) => {});

  return {
    channexAdapter,
    createDb,
    execute,
    sql,
    state,
    syncAvailabilityToChannex,
    withTenantContext,
  };
});

let webhooksRouter: typeof import('./webhooks.js').webhooksRouter;

function getQueryInfo(query: unknown): { text: string; values: unknown[] } {
  const chunks = (query as { queryChunks?: unknown[] }).queryChunks ?? [];
  const values: unknown[] = [];
  let text = '';

  for (const chunk of chunks) {
    const className = (chunk as { constructor?: { name?: string } })?.constructor?.name;
    if (className === 'StringChunk') {
      text += ((chunk as { value: string[] }).value ?? []).join('');
    } else if (className === 'Param') {
      values.push((chunk as { value: unknown }).value);
      text += '?';
    } else if (typeof chunk === 'string') {
      text += chunk;
    } else {
      values.push(chunk);
      text += '?';
    }
  }

  return { text: normalizeSql(text).toLowerCase(), values };
}

function bookingKey(organizationId: string, externalId: string): string {
  return `${organizationId}:${externalId}`;
}

function normalizeSql(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function makeRevision() {
  return {
    id: 'revision-1',
    booking_id: 'booking-12345678',
    status: 'confirmed',
    arrival_date: '2026-08-10T00:00:00.000Z',
    departure_date: '2026-08-13T00:00:00.000Z',
    rooms: [{ room_type_id: 'room-type-a', rate_plan_id: 'rate-plan-a' }],
    customer: { name: 'Test Guest', email: 'guest@example.test', phone: null },
    amount: '125.50',
    currency: 'USD',
    channel_id: 'channel-a',
  };
}

async function sendWebhook(event = 'booking_new') {
  return webhooksRouter.request('/channex', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-channex-webhook-secret': 'test-webhook-secret',
    },
    body: JSON.stringify({
      event,
      property_id: 'channex-property-a',
      payload: { revision_id: 'revision-1' },
    }),
  });
}

function seedBooking(overrides: Partial<TestBooking> = {}): TestBooking {
  const booking: TestBooking = {
    id: 'booking-row-1',
    organization_id: 'org-a',
    unit_id: 'unit-a',
    source: 'channex',
    status: 'confirmed',
    check_in: '2026-08-01T00:00:00.000Z',
    check_out: '2026-08-04T00:00:00.000Z',
    total_cents: 10_000,
    currency: 'USD',
    external_id: 'booking-12345678',
    ...overrides,
  };
  mocks.state.bookings.set(bookingKey(booking.organization_id, booking.external_id), booking);
  return booking;
}

describe('POST /webhooks/channex', () => {
  beforeAll(async () => {
    for (const [key, value] of Object.entries({
      DATABASE_URL: 'postgres://test-placeholder',
      APP_DATABASE_URL: 'postgres://test-placeholder',
      REDIS_URL: 'redis://localhost:6379',
      BETTER_AUTH_SECRET: 'test-secret-with-at-least-32-characters',
      BETTER_AUTH_URL: 'http://localhost:3101',
      PUBLIC_WEB_URL: 'http://localhost:3100',
      PUBLIC_API_URL: 'http://localhost:3101',
      CHANNEX_API_KEY: 'test-placeholder',
      NODE_ENV: 'test',
    })) {
      vi.stubEnv(key, value);
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Unexpected network request in Channex webhook unit test');
      }),
    );
    vi.doMock('@impacto/db', () => ({
      createDb: mocks.createDb,
      sql: mocks.sql,
    }));
    vi.doMock('../lib/tenant-db.js', () => ({
      withTenantContext: mocks.withTenantContext,
    }));
    vi.doMock('../lib/sync-adapters/channex.js', () => ({
      channexAdapter: mocks.channexAdapter,
    }));
    vi.doMock('../lib/channex-availability.js', () => ({
      syncAvailabilityToChannex: mocks.syncAvailabilityToChannex,
    }));

    ({ webhooksRouter } = await import('./webhooks.js'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    mocks.state.propertyMappings = [
      {
        organization_id: 'org-a',
        property_id: 'property-a',
        channex_property_id: 'channex-property-a',
      },
    ];
    mocks.state.unitMappings = [
      {
        organization_id: 'org-a',
        unit_id: 'unit-a',
        channex_property_id: 'channex-property-a',
        channex_room_type_id: 'room-type-a',
      },
    ];
    mocks.state.bookings.clear();
    mocks.state.nextId = 1;
    mocks.execute.mockReset();
    mocks.withTenantContext.mockClear();
    mocks.createDb.mockClear();
    mocks.channexAdapter.getBookingRevision.mockReset();
    mocks.channexAdapter.getBookingRevision.mockResolvedValue(makeRevision());
    mocks.channexAdapter.ackBookingRevision.mockReset();
    mocks.channexAdapter.ackBookingRevision.mockResolvedValue(undefined);
    mocks.syncAvailabilityToChannex.mockReset();
    mocks.syncAvailabilityToChannex.mockResolvedValue(undefined);
    vi.stubEnv('DATABASE_URL', 'postgres://test-placeholder');
    vi.stubEnv('CHANNEX_WEBHOOK_SECRET', 'test-webhook-secret');
    vi.stubEnv('NODE_ENV', 'test');

    mocks.execute.mockImplementation(async (query: unknown) => {
      const { text, values } = getQueryInfo(query);

      if (text.includes('from channex_property_mappings')) {
        return mocks.state.propertyMappings
          .filter((mapping) => mapping.channex_property_id === values[0])
          .slice(0, 2);
      }

      if (text.includes('from channex_unit_mappings')) {
        return mocks.state.unitMappings
          .filter(
            (mapping) =>
              mapping.channex_room_type_id === values[0] &&
              mapping.channex_property_id === values[1] &&
              mapping.organization_id === values[2],
          )
          .slice(0, 2)
          .map(({ unit_id }) => ({ unit_id }));
      }

      if (text.includes('select id, status, unit_id, check_in, check_out')) {
        const [organizationId, externalId] = values as [string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        return booking
          ? [
              {
                id: booking.id,
                status: booking.status,
                unit_id: booking.unit_id,
                check_in: booking.check_in,
                check_out: booking.check_out,
              },
            ]
          : [];
      }

      if (text.includes('select id, status, check_in, check_out')) {
        const [organizationId, externalId] = values as [string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        return booking
          ? [
              {
                id: booking.id,
                status: booking.status,
                check_in: booking.check_in,
                check_out: booking.check_out,
              },
            ]
          : [];
      }

      if (text.includes('select id, status from bookings')) {
        const [organizationId, externalId] = values as [string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        return booking ? [{ id: booking.id, status: booking.status }] : [];
      }

      if (text.includes('select status from bookings')) {
        const [organizationId, externalId] = values.slice(-2) as [string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        return booking ? [{ status: booking.status }] : [];
      }

      if (text.includes('select status, unit_id, check_in, check_out from bookings')) {
        const [organizationId, externalId] = values.slice(-2) as [string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        return booking
          ? [
              {
                status: booking.status,
                unit_id: booking.unit_id,
                check_in: booking.check_in,
                check_out: booking.check_out,
              },
            ]
          : [];
      }

      if (text.includes('select id, check_in, check_out')) {
        const [organizationId, externalId] = values as [string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        return booking
          ? [{ id: booking.id, check_in: booking.check_in, check_out: booking.check_out }]
          : [];
      }

      if (text.includes('insert into bookings')) {
        const [
          organizationId,
          unitId,
          checkIn,
          checkOut,
          _guestName,
          _guestEmail,
          _guestPhone,
          totalCents,
          currency,
          externalId,
        ] = values as [
          string,
          string,
          string,
          string,
          string,
          string | null,
          string | null,
          number,
          string,
          string,
        ];
        const key = bookingKey(organizationId, externalId);
        if (mocks.state.bookings.has(key)) {
          if (!text.includes('on conflict (organization_id, external_id)')) {
            throw new Error('Duplicate Channex booking insert was not conflict-safe');
          }
          return [];
        }
        const booking: TestBooking = {
          id: `booking-row-${mocks.state.nextId++}`,
          organization_id: organizationId,
          unit_id: unitId,
          source: 'channex',
          status: 'confirmed',
          check_in: checkIn,
          check_out: checkOut,
          total_cents: totalCents,
          currency,
          external_id: externalId,
        };
        mocks.state.bookings.set(key, booking);
        return [{ id: booking.id }];
      }

      if (text.includes('update bookings') && text.includes("set status = 'cancelled'")) {
        const [, organizationId, externalId] = values as [string, string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        if (booking) booking.status = 'cancelled';
        return [];
      }

      if (text.includes('update bookings') && text.includes('set check_in')) {
        const [
          checkIn,
          checkOut,
          totalCents,
          ,
          organizationId,
          externalId,
          oldCheckIn,
          oldCheckOut,
        ] = values as [string, string, number, string, string, string, string, string];
        const booking = mocks.state.bookings.get(bookingKey(organizationId, externalId));
        if (
          booking &&
          booking.status !== 'cancelled' &&
          booking.check_in === oldCheckIn &&
          booking.check_out === oldCheckOut
        ) {
          booking.check_in = checkIn;
          booking.check_out = checkOut;
          booking.total_cents = totalCents;
          return [{ id: booking.id }];
        }
        return [];
      }

      throw new Error(`Unexpected SQL in webhook test: ${text}`);
    });
  });

  it('creates a Channex booking and ACKs only after processing', async () => {
    const response = await sendWebhook();

    expect(response.status).toBe(200);
    const booking = mocks.state.bookings.get(bookingKey('org-a', 'booking-12345678'));
    expect(booking).toMatchObject({
      organization_id: 'org-a',
      unit_id: 'unit-a',
      source: 'channex',
      status: 'confirmed',
      external_id: 'booking-12345678',
      total_cents: 12_550,
    });
    expect(mocks.syncAvailabilityToChannex).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-a', unitId: 'unit-a', availability: 0 }),
    );
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();
  });

  it('does not insert concurrent duplicates and reconciles their availability', async () => {
    const responses = await Promise.all([sendWebhook(), sendWebhook()]);
    const responseBodies = await Promise.all(responses.map((response) => response.json()));

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(responseBodies.filter((body) => body.duplicate)).toHaveLength(1);
    expect(mocks.state.bookings.size).toBe(1);
    expect(mocks.syncAvailabilityToChannex).toHaveBeenCalledTimes(2);
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledTimes(2);
    const insertQuery = mocks.execute.mock.calls
      .map(([query]) => normalizeSql(getQueryInfo(query).text))
      .find((text) => text.includes('insert into bookings'));
    expect(insertQuery).toContain(
      "on conflict (organization_id, external_id) where source = 'channex' and external_id is not null do nothing",
    );
  });

  it('releases availability if a booking is cancelled during its initial sync', async () => {
    mocks.syncAvailabilityToChannex.mockImplementationOnce(async () => {
      const booking = mocks.state.bookings.get(bookingKey('org-a', 'booking-12345678'));
      if (booking) booking.status = 'cancelled';
    });

    const response = await sendWebhook();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ received: true, ignored: 'cancelled_booking' });
    expect(mocks.state.bookings.get(bookingKey('org-a', 'booking-12345678'))?.status).toBe(
      'cancelled',
    );
    expect(mocks.syncAvailabilityToChannex).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ availability: 0 }),
    );
    expect(mocks.syncAvailabilityToChannex).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ availability: 1 }),
    );
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();
  });

  it('defines a Channex-only partial unique index for external booking IDs', async () => {
    const migration = await readFile(
      new URL(
        '../../../../packages/db/migrations/0028_channex_booking_external_id.sql',
        import.meta.url,
      ),
      'utf8',
    );

    expect(migration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS bookings_org_external_id_idx\s+ON bookings \(organization_id, external_id\)\s+WHERE source = 'channex' AND external_id IS NOT NULL;/i,
    );
  });

  it('updates an existing booking on modification and resynchronizes old and new dates', async () => {
    const booking = seedBooking();
    mocks.channexAdapter.getBookingRevision.mockResolvedValue({
      ...makeRevision(),
      arrival_date: '2026-08-12T00:00:00.000Z',
      departure_date: '2026-08-15T00:00:00.000Z',
      amount: '200.00',
    });

    const response = await sendWebhook('booking_modification');

    expect(response.status).toBe(200);
    expect(booking).toMatchObject({
      check_in: '2026-08-12T00:00:00.000Z',
      check_out: '2026-08-15T00:00:00.000Z',
      total_cents: 20_000,
    });
    expect(mocks.syncAvailabilityToChannex).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ availability: 1 }),
    );
    expect(mocks.syncAvailabilityToChannex).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ availability: 0 }),
    );
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();
  });

  it('releases the losing range and keeps the winning range blocked for concurrent modifications', async () => {
    const booking = seedBooking();
    const revisionA = {
      ...makeRevision(),
      arrival_date: '2026-08-12T00:00:00.000Z',
      departure_date: '2026-08-15T00:00:00.000Z',
    };
    const revisionB = {
      ...makeRevision(),
      arrival_date: '2026-08-20T00:00:00.000Z',
      departure_date: '2026-08-23T00:00:00.000Z',
    };
    mocks.channexAdapter.getBookingRevision
      .mockResolvedValueOnce(revisionA)
      .mockResolvedValueOnce(revisionB);

    let unblockNewRangeSyncs!: () => void;
    const bothNewRangeSyncsStarted = new Promise<void>((resolve) => {
      unblockNewRangeSyncs = resolve;
    });
    let newRangeSyncsStarted = 0;
    mocks.syncAvailabilityToChannex.mockImplementation(async ({ availability }) => {
      if (availability === 0) {
        newRangeSyncsStarted += 1;
        if (newRangeSyncsStarted === 2) unblockNewRangeSyncs();
        await bothNewRangeSyncsStarted;
      }
    });

    const responses = await Promise.all([
      sendWebhook('booking_modification'),
      sendWebhook('booking_modification'),
    ]);

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect([revisionA.arrival_date, revisionB.arrival_date]).toContain(booking.check_in);
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();

    const winner = booking.check_in === revisionA.arrival_date ? revisionA : revisionB;
    const loser = winner === revisionA ? revisionB : revisionA;
    const syncCalls = mocks.syncAvailabilityToChannex.mock.calls.map(([params]) => params);
    const lastSyncForRange = (arrival: string, departure: string) =>
      syncCalls
        .filter(
          ({ checkIn, checkOut }) =>
            checkIn.toISOString() === arrival && checkOut.toISOString() === departure,
        )
        .slice(-1)[0];

    expect(lastSyncForRange(loser.arrival_date, loser.departure_date)?.availability).toBe(1);
    expect(lastSyncForRange(winner.arrival_date, winner.departure_date)?.availability).toBe(0);
    expect(syncCalls.every(({ organizationId }) => organizationId === 'org-a')).toBe(true);
  });

  it('cancels an existing booking and releases its availability', async () => {
    const booking = seedBooking();

    const firstResponse = await sendWebhook('booking_cancellation');
    const secondResponse = await sendWebhook('booking_cancellation');

    expect([firstResponse.status, secondResponse.status]).toEqual([200, 200]);
    expect(booking.status).toBe('cancelled');
    expect(mocks.syncAvailabilityToChannex).toHaveBeenCalledWith(
      expect.objectContaining({ availability: 1 }),
    );
    expect(mocks.syncAvailabilityToChannex).toHaveBeenCalledTimes(2);
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledTimes(2);
  });

  it('ACKs a repeated booking_new for a cancelled booking without blocking availability', async () => {
    const booking = seedBooking();
    await sendWebhook('booking_cancellation');
    mocks.syncAvailabilityToChannex.mockClear();
    mocks.channexAdapter.ackBookingRevision.mockClear();

    const response = await sendWebhook('booking_new');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ received: true, ignored: 'cancelled_booking' });
    expect(booking.status).toBe('cancelled');
    expect(mocks.syncAvailabilityToChannex).not.toHaveBeenCalled();
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();
  });

  it('ACKs a modification for a cancelled booking without changing dates or availability', async () => {
    const booking = seedBooking();
    await sendWebhook('booking_cancellation');
    mocks.syncAvailabilityToChannex.mockClear();
    mocks.channexAdapter.ackBookingRevision.mockClear();

    const response = await sendWebhook('booking_modification');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ received: true, ignored: 'cancelled_booking' });
    expect(booking).toMatchObject({
      status: 'cancelled',
      check_in: '2026-08-01T00:00:00.000Z',
      check_out: '2026-08-04T00:00:00.000Z',
    });
    expect(mocks.syncAvailabilityToChannex).not.toHaveBeenCalled();
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();
  });

  it('does not ACK a revision with an ambiguous property association', async () => {
    mocks.state.propertyMappings.push({
      organization_id: 'org-b',
      property_id: 'property-b',
      channex_property_id: 'channex-property-a',
    });

    const response = await sendWebhook();

    expect(response.status).toBe(409);
    expect(mocks.channexAdapter.ackBookingRevision).not.toHaveBeenCalled();
    expect(mocks.state.bookings.size).toBe(0);
  });

  it('does not ACK a revision with an ambiguous unit association', async () => {
    mocks.state.unitMappings.push({
      organization_id: 'org-a',
      unit_id: 'unit-b',
      channex_property_id: 'channex-property-a',
      channex_room_type_id: 'room-type-a',
    });

    const response = await sendWebhook();

    expect(response.status).toBe(409);
    expect(mocks.channexAdapter.ackBookingRevision).not.toHaveBeenCalled();
    expect(mocks.state.bookings.size).toBe(0);
  });

  it('resolves and writes a unit only within the organization selected by the property mapping', async () => {
    mocks.state.unitMappings.push({
      organization_id: 'org-b',
      unit_id: 'unit-b',
      channex_property_id: 'channex-property-a',
      channex_room_type_id: 'room-type-a',
    });

    const response = await sendWebhook();

    expect(response.status).toBe(200);
    expect(mocks.state.bookings.get(bookingKey('org-a', 'booking-12345678'))).toMatchObject({
      organization_id: 'org-a',
      unit_id: 'unit-a',
    });
    expect(mocks.state.bookings.has(bookingKey('org-b', 'booking-12345678'))).toBe(false);
    expect(mocks.withTenantContext.mock.calls.map(([organizationId]) => organizationId)).toEqual([
      'org-a',
      'org-a',
      'org-a',
    ]);
  });

  it('does not ACK when availability processing fails', async () => {
    mocks.syncAvailabilityToChannex.mockRejectedValueOnce(new Error('mock availability failure'));

    const failedResponse = await sendWebhook();

    expect(failedResponse.status).toBe(500);
    expect(mocks.channexAdapter.ackBookingRevision).not.toHaveBeenCalled();

    const retryResponse = await sendWebhook();
    expect(retryResponse.status).toBe(200);
    expect(mocks.state.bookings.size).toBe(1);
    expect(mocks.syncAvailabilityToChannex).toHaveBeenCalledTimes(2);
    expect(mocks.channexAdapter.ackBookingRevision).toHaveBeenCalledOnce();
  });
});
