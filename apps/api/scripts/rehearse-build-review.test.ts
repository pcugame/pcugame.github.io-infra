import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTRACT_MIGRATION, TRAFFIC_EXCEPTION_CONTRACT_MIGRATION } from './release-migrate.js';
import { reviewRehearsalSql } from './rehearse-build-review.js';

const root = resolve('.');
const state = '20261016000000_build_review_state_expand';
const review = '20261016000100_build_review_expand';
const recorded = (migration_name: string) => ({ migration_name, finished: true, rolled_back: false });
const previous = readdirSync(resolve(root, 'prisma/migrations'), { withFileTypes: true })
	.filter(e => e.isDirectory() && ![state, review].includes(e.name)).map(e => recorded(e.name));

describe('build review pre-drain rehearsal', () => {
	it.each([CONTRACT_MIGRATION, TRAFFIC_EXCEPTION_CONTRACT_MIGRATION])(
		'stages only the reviewed expansions after %s', contract => {
			const rows = previous.map(r => r.migration_name === CONTRACT_MIGRATION ? recorded(contract) : r);
			const sql = reviewRehearsalSql(root, rows);
			const guard = sql.indexOf("current_database() <> 'snapshot_restore'");
			const add = sql.indexOf('ALTER TYPE "AssetUploadSessionState"');
			const table = sql.indexOf('CREATE TABLE "build_reviews"');
			expect(guard).toBeGreaterThanOrEqual(0);
			expect(add).toBeGreaterThan(guard);
			expect(table).toBeGreaterThan(add);
			expect(sql.indexOf('build_review_rehearsal_verified')).toBeGreaterThan(table);
			expect(sql).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM|_prisma_migrations/i);
		},
	);
	it('blocks unrelated pending SQL, missing history and incomplete records', () => {
		expect(() => reviewRehearsalSql(root, [])).toThrow('Missing');
		expect(() => reviewRehearsalSql(root, previous.slice(1))).toThrow('Unexpected pending');
		expect(() => reviewRehearsalSql(root, [...previous, { ...recorded(state), finished: false }])).toThrow('unfinished');
		expect(() => reviewRehearsalSql(root, [...previous, recorded(review)])).toThrow('without its enum');
	});
	it('does not rerun an already committed expansion', () => {
		const partial = reviewRehearsalSql(root, [...previous, recorded(state)]);
		expect(partial).not.toContain('ALTER TYPE');
		expect(partial).toContain('CREATE TABLE "build_reviews"');
		expect(reviewRehearsalSql(root, [...previous, recorded(state), recorded(review)]))
			.toBe("SELECT 'build_review_already_applied';");
	});
});
