import { Prisma } from '../../generated/prisma/client.js';

/** A worker with review disabled must leave approved generations for a worker
 * that can revalidate the same bytes and selected entry before publication. */
export function reviewClaimFilter(enabled: boolean) {
	return enabled ? Prisma.empty : Prisma.sql`
		AND NOT EXISTS (
			SELECT 1 FROM "build_reviews" AS review
			WHERE review."session_id" = session."id" AND review."generation" = session."generation"
		)`;
}
