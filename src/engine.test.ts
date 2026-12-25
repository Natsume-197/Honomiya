import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEngine } from "../scripts/build-engine";
import {
	type AcousticModel,
	alignWithCtc,
	chunkSpan,
	concatEmissions,
	ctcManifest,
	ctcModel,
	decodeEmissions,
	encodeEmissions,
	extractHtmlSentences,
	listenToChunk,
	parseVocabularyText,
	planListening,
} from "./engine";

test("a browser can load it: it needs no files, processes or runtime", async () => {
	const folder = await mkdtemp(join(tmpdir(), "honomiya-engine-"));
	try {
		// It throws, naming what it found, if there is anything else in it.
		expect(await buildEngine(folder)).toContain("listenToChunk");
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

const PARAGRAPHS = [
	"春の夜に小さな駅で列車を待っていた。",
	"雨はまだ静かに降り続いている。",
	"遠くの灯りがひとつ消えて、誰かが傘を開いた。",
];
const SPOKEN = PARAGRAPHS.map((text) => [...text.replace(/[、。]/gu, "")]);
const FRAMES_PER_CHARACTER = 12;
const PAUSE = 60;

test("a book and its audio become a manifest", async () => {
	const descriptor = {
		...ctcModel("quartznet15x5-ja"),
		windowSeconds: 4,
		contextSeconds: 0.4,
	};
	const characters = [...new Set(SPOKEN.flat())];
	const vocabulary = parseVocabularyText(
		[...characters, "<blk>"].map((token, index) => `${token} ${index}`).join("\n"),
	);
	// Each frame of this audio says which character it is.
	const frames: number[] = [];
	const startsAt: number[] = [];
	for (const text of SPOKEN) {
		frames.push(...Array<number>(PAUSE).fill(vocabulary.blank));
		startsAt.push(frames.length * 20);
		for (const character of text) {
			frames.push(
				...Array<number>(FRAMES_PER_CHARACTER - 4).fill(characters.indexOf(character)),
				...Array<number>(4).fill(vocabulary.blank),
			);
		}
	}
	frames.push(...Array<number>(PAUSE).fill(vocabulary.blank));
	const classes = vocabulary.tokens.length;
	const model: AcousticModel = {
		async run(samples) {
			const count = samples.length / descriptor.samplesPerFrame;
			const logProbabilities = new Float32Array(count * classes).fill(-12);
			for (let frame = 0; frame < count; frame += 1)
				logProbabilities[frame * classes + (samples[frame * descriptor.samplesPerFrame] ?? 0)] = -0.01;
			return { frames: count, classes, logProbabilities };
		},
		async close() {},
	};

	const durationMs = frames.length * 20;
	const plan = planListening(descriptor, durationMs, 0.1);
	expect(plan.chunks.length).toBeGreaterThan(1);
	const parts = await Promise.all(
		// Any order will do: they do not depend on each other.
		plan.chunks.toReversed().map(async (chunk) => {
			const span = chunkSpan(plan, chunk);
			const pcm = Float32Array.from(
				{ length: (span.durationMs / 20) * descriptor.samplesPerFrame },
				(_, sample) =>
					frames[span.startMs / 20 + Math.floor(sample / descriptor.samplesPerFrame)] ?? 0,
			);
			const { emissions } = await listenToChunk({
				descriptor,
				vocabulary,
				model,
				plan,
				chunk,
				pcm,
				source: { sha256: "a".repeat(64), durationMs },
			});
			// As they come back from wherever they were kept.
			return decodeEmissions(encodeEmissions(emissions));
		}),
	);
	const track = concatEmissions(parts.toReversed());
	const sentences = await extractHtmlSentences(
		{
			sections: [{ id: "one" }],
			openSection: async () => ({
				html: `<body>${PARAGRAPHS.map((text) => `<p>${text}</p>`).join("")}</body>`,
			}),
		},
		"ja",
	);
	const { cues } = alignWithCtc(sentences, [track], { locale: "ja" });
	const manifest = ctcManifest({
		cues,
		tracks: [track],
		ebook: { sha256: "b".repeat(64), filename: "book.epub" },
		audioFiles: [{ sha256: "a".repeat(64), filename: "book.m4b" }],
		words: true,
		now: new Date(0),
	});
	expect(manifest.cues.map(({ text }) => "exact" in text && text.exact)).toEqual(PARAGRAPHS);
	for (const [index, cue] of manifest.cues.entries()) {
		// This model hears everything late, and its times are corrected.
		const expected = Math.max(
			0,
			(startsAt[index] ?? 0) + descriptor.timingCorrectionMs.start,
		);
		expect(Math.abs(cue.startMs - expected)).toBeLessThanOrEqual(150);
	}
});
