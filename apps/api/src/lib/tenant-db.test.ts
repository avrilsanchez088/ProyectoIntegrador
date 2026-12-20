import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const events: string[] = [];
  const tx = {};
  const env: {
    APP_DATABASE_URL: string | undefined;
    DATABASE_URL: string;
  } = {
    APP_DATABASE_URL: 'postgres://app',
    DATABASE_URL: 'postgres://root',
  };
  const transaction = vi.fn(async (operation: (value: typeof tx) => Promise<unknown>) =>
    operation(tx),
  );
  const setTenantContext = vi.fn(async (_value: typeof tx, organizationId: string) => {
    events.push(`tenant:${organizationId}`);
  });
  const createDb = vi.fn(() => ({ transaction }));
  return { createDb, env, events, setTenantContext, transaction, tx };
});

vi.mock('@impacto/db', () => ({
  createDb: mocks.createDb,
  setTenantContext: mocks.setTenantContext,
}));
vi.mock('../env.js', () => ({ env: mocks.env }));

import { withTenantContext } from './tenant-db.js';

describe('withTenantContext', () => {
  beforeEach(() => {
    mocks.env.APP_DATABASE_URL = 'postgres://app';
    mocks.events.length = 0;
    mocks.transaction.mockClear();
    mocks.setTenantContext.mockClear();
  });

  it('uses the application connection and sets tenant context before the operation', async () => {
    const result = await withTenantContext('org-a', async (tx) => {
      expect(tx).toBe(mocks.tx);
      mocks.events.push('operation');
      return 'done';
    });

    expect(mocks.createDb).toHaveBeenCalledWith(mocks.env.APP_DATABASE_URL);
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.setTenantContext).toHaveBeenCalledWith(mocks.tx, 'org-a');
    expect(mocks.events).toEqual(['tenant:org-a', 'operation']);
    expect(result).toBe('done');
  });

  it('fails explicitly when APP_DATABASE_URL is missing instead of using DATABASE_URL', async () => {
    mocks.env.APP_DATABASE_URL = undefined;
    const createDbCallsBeforeImport = mocks.createDb.mock.calls.length;
    vi.resetModules();

    await expect(import('./tenant-db.js')).rejects.toThrow(
      'APP_DATABASE_URL is required for tenant-scoped database operations',
    );
    expect(mocks.createDb).toHaveBeenCalledTimes(createDbCallsBeforeImport);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
