import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

type PrismaClientOptions = Omit<
  NonNullable<ConstructorParameters<typeof PrismaClient>[0]>,
  'adapter' | 'accelerateUrl'
>;

function createPrismaAdapter(databaseUrl: string): PrismaPg {
  const url = new URL(databaseUrl);
  // Prisma DateTime columns store UTC without a time zone. Use UTC for
  // comparisons with clock_timestamp() and keep any configured search_path.
  const options = url.searchParams.get('options') ?? process.env['PGOPTIONS'];
  url.searchParams.set('options', [options, '-c timezone=UTC'].filter(Boolean).join(' '));
  return new PrismaPg(
    {
      connectionString: url.toString(),
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 300_000,
    },
    { schema: url.searchParams.get('schema') ?? undefined },
  );
}

/**
 * Construct a Prisma client for an explicit database URL.
 */
export function createPrismaClientForDatabase(
  databaseUrl: string,
  options?: PrismaClientOptions,
): PrismaClient {
  return new PrismaClient({
    ...options,
    adapter: createPrismaAdapter(databaseUrl),
  });
}
