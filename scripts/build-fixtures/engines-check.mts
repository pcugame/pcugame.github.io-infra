import { analyzeWebglArchive } from '../../apps/api/src/modules/webgl/archive.ts';
import { join } from 'node:path';
import { validateBoundedZipFile } from '../../apps/api/src/modules/archive/bounded-zip-validator.ts';
import { inspectBuildPackage, isBuildContainer } from '../../apps/api/src/modules/build-package/inspect.ts';
const root = process.env.ENGINE_FIXTURE_ROOT ?? '/tmp/pcu-build-exports';
const expectedEngines: Record<string, string> = {
	cocos: 'Cocos Creator', construct: 'Construct', defold: 'Defold', gamemaker: 'GameMaker',
	'gdevelop-red': 'GDevelop', playcanvas: 'PlayCanvas', renpy8: 'Ren’Py', rpgmaker: 'RPG Maker MV/MZ',
};
const variants = process.argv.slice(2);
for (const engine of variants.length ? variants : Object.keys(expectedEngines).flatMap(name => [name, name + '-custom'])) {
	const expected = expectedEngines[engine.replace(/-custom$/, '')];
	if (!expected) throw new Error('Unknown fixture: ' + engine);
	const archivePath = join(root, `${engine}.zip`);
	const summary = await validateBoundedZipFile(archivePath, {
		profile: 'WEBGL',
		buildPackage: true,
		allowNestedArchivePath: isBuildContainer,
	});
	const result = await inspectBuildPackage({
		archivePath,
		summary,
		tempByteLimit: 6 * 1024 ** 3,
	});
	console.log(JSON.stringify({ engine, ...result, files: result.files.length }));
	const custom = engine.endsWith('-custom');
	if (result.outcome !== 'PASS' || !result.engines.includes(expected)
		|| result.entryPath !== (custom ? 'one/two/한글 배포/game.html' : 'index.html')
		|| analyzeWebglArchive(summary, result.entryPath).entryPath !== (custom ? 'game.html' : 'index.html'))
		process.exitCode = 1;
}
