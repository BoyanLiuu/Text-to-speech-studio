export {
  buildByteBoundaryMap,
  toUtf16Index,
  UNMAPPED,
  type ByteBoundaryMap,
} from "./offsets.ts";
export {
  compileMarks,
  findActiveIndex,
  findIndexAtOffset,
  parseMarks,
  type CompiledMarks,
  type CompiledTrack,
  type MarkKind,
  type MarkRejection,
  type ParsedMarks,
  type SpeechMark,
} from "./marks.ts";
export {
  findParagraphAt,
  splitParagraphs,
  type Paragraph,
} from "./paragraphs.ts";
export { splitSentences, splitWords, type Segment } from "./segment.ts";
export { followDelta, type FollowViewport } from "./follow.ts";
