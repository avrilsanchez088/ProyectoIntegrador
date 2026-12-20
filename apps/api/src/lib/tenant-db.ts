import { type Database, createDb, setTenantContext } from '@impacto/db';
import { env } from '../env.js';

type TenantTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const appDatabaseUrl = env.APP_DATABASE_URL;
if (!appDatabaseUrl) {
  throw new Error('APP_DATABASE_URL is required for tenant-scoped database operations');
}
const appDb = createDb(appDatabaseUrl);

export function withTenantContext<T>(
  organizationId: string,
  operation: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  return appDb.transaction(async (tx) => {
    await setTenantContext(tx, organizationId);
    return operation(tx);
  });
}
