import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
	AGE_EXCEPTION_CONTRACT_MIGRATION,
	BRIDGE_EXCEPTION_CONTRACT_MIGRATION,
	TRAFFIC_EXCEPTION_CONTRACT_MIGRATION,
	stageMigrationNames,
} from './release-migrate.js';

const state = '20261016000000_build_review_state_expand';
const review = '20261016000100_build_review_expand';
const history = z.array(z.object({
	migration_name: z.string().min(1), finished: z.boolean(), rolled_back: z.boolean(),
}));

/** Run offline in the verified image. Only these two packaged SQL files may
 * reach psql, and only in the isolated restore. No credentials or object access. */
export function reviewRehearsalSql(root: string, records: unknown): string {
	const rows = history.parse(records);
	if (!rows.length || rows.some(r => !r.finished && !r.rolled_back)) {
		throw new Error('Missing or unfinished migration history in restored database');
	}
	const applied = new Set(rows.filter(r => r.finished && !r.rolled_back).map(r => r.migration_name));
	if (applied.has(state) && applied.has(review)) return "SELECT 'build_review_already_applied';";
	if (applied.has(review)) throw new Error('Build review schema recorded without its enum');
	const alternate = [AGE_EXCEPTION_CONTRACT_MIGRATION, BRIDGE_EXCEPTION_CONTRACT_MIGRATION,
		TRAFFIC_EXCEPTION_CONTRACT_MIGRATION].find(name => applied.has(name));
	const dir = join(root, 'prisma', 'migrations');
	const names = readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
	const pending = stageMigrationNames(names, names.at(-1)!, alternate ?? false).filter(name => !applied.has(name));
	if (pending.join(',') !== (applied.has(state) ? review : [state, review].join(','))) {
		throw new Error('Unexpected pending migration set before the build review rollout');
	}
	const sql = pending.map(name => readFileSync(join(dir, name, 'migration.sql'), 'utf8')).join('\n');
	return `
DO $guard$
BEGIN
  IF current_database() <> 'snapshot_restore' OR current_user <> 'snapshot_restore' THEN
    RAISE EXCEPTION 'Only a disposable snapshot may run this rehearsal';
  END IF;
END $guard$;
CREATE TEMP TABLE before_review (name regclass PRIMARY KEY, rows bigint NOT NULL);
DO $before$
DECLARE item regclass;
BEGIN
  FOR item IN SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
  LOOP
    EXECUTE format('INSERT INTO before_review SELECT $1, count(*) FROM %s', item) USING item;
  END LOOP;
END $before$;
${sql}
DO $after$
DECLARE item record; total bigint;
BEGIN
  FOR item IN SELECT * FROM before_review LOOP
    EXECUTE format('SELECT count(*) FROM %s', item.name) INTO total;
    IF total IS DISTINCT FROM item.rows THEN RAISE EXCEPTION 'Existing table changed size'; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM build_reviews)
     OR EXISTS (SELECT 1 FROM file_access_tokens WHERE review_id IS NOT NULL)
     OR pg_get_indexdef('asset_upload_sessions_active_project_kind_key'::regclass) NOT LIKE '%AWAITING_REVIEW%'
     OR pg_get_functiondef('sync_project_submission_item_from_upload()'::regprocedure) NOT LIKE '%AWAITING_REVIEW%' THEN
    RAISE EXCEPTION 'Build review schema checks failed';
  END IF;
END $after$;
SELECT 'build_review_rehearsal_verified';
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.stdout.write(reviewRehearsalSql(process.cwd(), JSON.parse(readFileSync(0, 'utf8'))));
}
