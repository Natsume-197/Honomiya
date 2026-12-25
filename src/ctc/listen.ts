/**
 * How a CTC model goes through an audio track, whatever decodes the audio and
 * runs the model: ffmpeg and onnxruntime-node here, a browser elsewhere.
 */
import type { AcousticModel, AcousticModelOutput } from "./acoustic-model";
import {
	type CtcEmissions,
	HONOMIYA_EMISSIONS_SCHEMA,
	SparseEmissionsBuilder,
} from "./emissions";
import type { CtcModelDescriptor } from "./models";
import type { CtcVocabulary } from "./vocabulary";
import {
	planInferenceWindows,
	planTechnicalChunks,
	type TechnicalChunk,
} from "./windows";

export const DEFAULT_TOP_K = 16;
export const DEFAULT_EMIT_CHUNK_MINUTES = 5;

export interface ListeningPlan {
	frameMs: number;
	contextFrames: number;
	windowFrames: number;
	/** Independent of each other, so they can run in any order. */
	chunks: TechnicalChunk[];
}

export function planListening(
	descriptor: CtcModelDescriptor,
	durationMs: number,
	chunkMinutes = DEFAULT_EMIT_CHUNK_MINUTES,
): ListeningPlan {
	const frameMs = (descriptor.samplesPerFrame * 1_000) / descriptor.sampleRate;
	const contextFrames = Math.round((descriptor.contextSeconds * 1_000) / frameMs);
	return {
		frameMs,
		contextFrames,
		windowFrames: Math.round((descriptor.windowSeconds * 1_000) / frameMs),
		chunks: planTechnicalChunks(
			Math.floor(durationMs / frameMs),
			Math.round((chunkMinutes * 60_000) / frameMs),
			contextFrames,
		),
	};
}

/** The part of the track to decode for a chunk, in milliseconds. */
export function chunkSpan(
	plan: ListeningPlan,
	chunk: TechnicalChunk,
): { startMs: number; durationMs: number } {
	return {
		startMs: chunk.decodeStartFrame * plan.frameMs,
		durationMs: (chunk.decodeEndFrame - chunk.decodeStartFrame) * plan.frameMs,
	};
}

/** Frames a model may drop at the end of its input (convolution padding). */
const MAX_TRAILING_FRAME_SHORTFALL = 2;

/**
 * Some graphs emit one or two frames fewer than samples / samplesPerFrame.
 * Inside a chunk the discarded context absorbs that; at the very end of the
 * audio the last row is repeated instead.
 */
export function padFrames(
	output: AcousticModelOutput,
	expectedFrames: number,
): AcousticModelOutput {
	const missing = expectedFrames - output.frames;
	if (missing <= 0 || missing > MAX_TRAILING_FRAME_SHORTFALL || output.frames === 0) {
		return output;
	}
	const { classes } = output;
	const padded = new Float32Array(expectedFrames * classes);
	padded.set(output.logProbabilities.subarray(0, output.frames * classes));
	const lastRow = output.logProbabilities.subarray(
		(output.frames - 1) * classes,
		output.frames * classes,
	);
	for (let frame = output.frames; frame < expectedFrames; frame += 1) {
		padded.set(lastRow, frame * classes);
	}
	return { frames: expectedFrames, classes, logProbabilities: padded };
}

export function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		const error = new Error("Emission was cancelled");
		error.name = "AbortError";
		throw error;
	}
}

export interface ListenRequest {
	descriptor: CtcModelDescriptor;
	vocabulary: CtcVocabulary;
	model: AcousticModel;
	plan: ListeningPlan;
	chunk: TechnicalChunk;
	/** The audio of `chunkSpan`: mono, at the model's sample rate. */
	pcm: Float32Array;
	/** The whole track, which the emissions name. */
	source: { sha256: string; filename?: string; durationMs: number };
	topK?: number;
	signal?: AbortSignal;
	/** After each window, with the global frame it got to. */
	onWindow?: (endFrame: number) => void;
}

export interface ListenResult {
	emissions: CtcEmissions;
	modelMs: number;
	selectMs: number;
}

/** Runs the model over one chunk and keeps the best classes of each frame. */
export async function listenToChunk({
	descriptor,
	vocabulary,
	model,
	plan,
	chunk,
	pcm: decoded,
	source,
	topK = DEFAULT_TOP_K,
	signal,
	onWindow,
}: ListenRequest): Promise<ListenResult> {
	const { samplesPerFrame, sampleRate } = descriptor;
	const expectedSamples =
		(chunk.decodeEndFrame - chunk.decodeStartFrame) * samplesPerFrame;
	let pcm = decoded;
	if (pcm.length < expectedSamples) {
		pcm = new Float32Array(expectedSamples);
		pcm.set(decoded);
	}
	const blankEquivalents = (descriptor.blankEquivalents ?? [])
		.map((token) => vocabulary.tokens.indexOf(token))
		.filter((classId) => classId >= 0);
	const builder = new SparseEmissionsBuilder(topK, vocabulary.blank, blankEquivalents);
	let modelMs = 0;
	let selectMs = 0;
	const windows = planInferenceWindows({
		spanStartFrame: chunk.decodeStartFrame,
		spanSamples: expectedSamples,
		ownedStartFrame: chunk.ownedStartFrame,
		ownedEndFrame: chunk.ownedEndFrame,
		samplesPerFrame,
		windowFrames: plan.windowFrames,
		contextFrames: plan.contextFrames,
	});
	for (const window of windows) {
		throwIfAborted(signal);
		const modelStartedAt = performance.now();
		const output = padFrames(
			await model.run(pcm.slice(window.startSample, window.endSample)),
			(window.endSample - window.startSample) / samplesPerFrame,
		);
		if (output.classes !== vocabulary.tokens.length) {
			throw new Error(
				`Model returned ${output.classes} classes but the vocabulary has ${vocabulary.tokens.length}`,
			);
		}
		const windowStartFrame =
			chunk.decodeStartFrame + window.startSample / samplesPerFrame;
		const first = window.ownedStartFrame - windowStartFrame;
		const end = window.ownedEndFrame - windowStartFrame;
		if (end > output.frames) {
			throw new Error(
				`Model returned ${output.frames} frames for a window that owns frames up to ${end}`,
			);
		}
		const selectStartedAt = performance.now();
		modelMs += selectStartedAt - modelStartedAt;
		builder.append(output.logProbabilities, output.classes, first, end);
		selectMs += performance.now() - selectStartedAt;
		onWindow?.(window.ownedEndFrame);
	}
	return {
		emissions: builder.build({
			schema: HONOMIYA_EMISSIONS_SCHEMA,
			model: {
				id: descriptor.id,
				revision: descriptor.revision,
				timingCorrectionMs: descriptor.timingCorrectionMs,
			},
			source: {
				sha256: source.sha256,
				...(source.filename ? { filename: source.filename } : {}),
			},
			sampleRate,
			samplesPerFrame,
			sourceDurationMs: source.durationMs,
			vocabulary: vocabulary.tokens,
			startFrame: chunk.ownedStartFrame,
		}),
		modelMs,
		selectMs,
	};
}
