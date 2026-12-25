/**
 * Packs the engine (`src/engine.ts`) as a small package of its own, so that an
 * app can use it without the command line and what that needs:
 *
 *   bun run build:engine     dist/honomiya-engine-<version>.tgz
 *
 * It is installed as `honomiya`, and imported from `honomiya/engine`.
 */
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import packageJson from "../package.json" with { type: "json" };

const root = join(import.meta.dir, "..");
const folder = join(root, "dist", "engine");
const { cheerio, zod } = packageJson.dependencies;

export async function buildEngine(outdir = folder): Promise<string> {
	const built = await Bun.build({
		entrypoints: [join(root, "src", "engine.ts")],
		outdir,
		target: "browser",
		external: ["cheerio", "zod"],
	});
	const code = await built.outputs[0]?.text();
	if (!code) throw new Error("The engine was not built");
	const foreign = code.match(
		/\bfrom "(?!cheerio"|zod")[^"]+"|import\("[^"]+"\)|\bBun\.|\bprocess\./u,
	);
	if (foreign) throw new Error(`The engine needs more than a browser has: ${foreign[0]}`);
	return code;
}

if (import.meta.main) {
	await rm(folder, { recursive: true, force: true });
	await mkdir(folder, { recursive: true });
	await buildEngine();
	await $`bunx tsc -p tsconfig.engine.json`.cwd(root);
	await Bun.write(
		join(folder, "package.json"),
		`${JSON.stringify(
			{
				name: packageJson.name,
				version: packageJson.version,
				description: "Honomiya's engine: finds each sentence of a book in its audio.",
				license: "MIT",
				repository: "github:Natsume-197/Honomiya",
				type: "module",
				sideEffects: false,
				exports: { "./engine": { types: "./types/engine.d.ts", default: "./engine.js" } },
				dependencies: { cheerio, zod },
			},
			null,
			"\t",
		)}\n`,
	);
	await cp(join(root, "LICENSE"), join(folder, "LICENSE"));
	await Bun.write(
		join(folder, "README.md"),
		"# Honomiya's engine\n\nMade from `src/engine.ts` of https://github.com/Natsume-197/Honomiya, where it is explained.\n",
	);
	const name = `honomiya-engine-${packageJson.version}.tgz`;
	await $`bun pm pack --filename ${join(root, "dist", name)} --ignore-scripts`.cwd(folder);
	console.log(`dist/${name}`);
}
