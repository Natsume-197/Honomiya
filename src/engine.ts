/**
 * Honomiya's CTC engine alone: no files, no processes and no ONNX Runtime of
 * its own, so it also runs in a browser. Whoever uses it decodes the audio,
 * opens the model and keeps the results.
 *
 *   const plan = planListening(descriptor, durationMs);
 *   for (const chunk of plan.chunks)
 *     parts.push((await listenToChunk({ ...chunk's audio })).emissions);
 *   const { cues } = alignWithCtc(sentences, [concatEmissions(parts)]);
 *   const manifest = ctcManifest({ cues, ... });
 */
export {
	type AddressableSentence,
	extractHtmlSentences,
} from "./alignment/ebook-text";
export type {
	HonomiyaManifest,
	HonomiyaManifestV2,
} from "./artifacts/manifest";
export {
	type AcousticModel,
	acousticModelOf,
	type OnnxSession,
} from "./ctc/acoustic-model";
export {
	alignWithCtc,
	type CtcAlignedCue,
	type CtcAlignmentReport,
} from "./ctc/align";
export {
	type CtcEmissions,
	concatEmissions,
	decodeEmissions,
	encodeEmissions,
} from "./ctc/emissions";
export {
	chunkSpan,
	type ListeningPlan,
	type ListenRequest,
	type ListenResult,
	listenToChunk,
	planListening,
} from "./ctc/listen";
export { ctcManifest } from "./ctc/manifest";
export {
	type CtcModelDescriptor,
	type CtcModelFile,
	type CtcModelId,
	ctcModel,
	defaultCtcModelForLanguage,
} from "./ctc/models";
export { type CtcVocabulary, parseVocabularyText } from "./ctc/vocabulary";
export type { TechnicalChunk } from "./ctc/windows";
