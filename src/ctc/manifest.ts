import { version } from "../../package.json";
import {
	HONOMIYA_MANIFEST_SCHEMA,
	HONOMIYA_MANIFEST_V2_SCHEMA,
	type HonomiyaManifest,
	parseHonomiyaManifest,
	parseHonomiyaManifestV2,
} from "../artifacts/manifest";
import type { CtcAlignedCue } from "./align";
import type { CtcEmissions } from "./emissions";

/** The read-and-listen manifest of an alignment made with CTC. */
export function ctcManifest({
	cues,
	tracks,
	ebook,
	audioFiles,
	words,
	now,
}: {
	cues: CtcAlignedCue[];
	tracks: CtcEmissions[];
	ebook: { sha256: string; filename: string };
	/** In the order of the tracks. */
	audioFiles: { sha256: string; filename: string }[];
	/** With the time of each word, which takes the second version. */
	words?: boolean;
	now: Date;
}): HonomiyaManifest {
	const base = {
		createdAt: now.toISOString(),
		generator: { name: "honomiya" as const, version },
		transcription: { origin: "honomiya" as const },
		sources: {
			ebook,
			audioFiles: tracks.map((track, index) => ({
				index,
				sha256: audioFiles[index]?.sha256 as string,
				filename: audioFiles[index]?.filename ?? `audio-${index}`,
				durationMs: track.header.sourceDurationMs,
			})),
		},
	};
	return words
		? parseHonomiyaManifestV2({
				...base,
				schema: HONOMIYA_MANIFEST_V2_SCHEMA,
				granularity: "word",
				cues: cues.map(({ cue, words }) =>
					words.length > 0 ? { ...cue, words } : cue,
				),
			})
		: parseHonomiyaManifest({
				...base,
				schema: HONOMIYA_MANIFEST_SCHEMA,
				granularity: "sentence",
				cues: cues.map(({ cue }) => cue),
			});
}
