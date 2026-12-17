export {
  buildByteBoundaryMap,
  toUtf16Index,
  UNMAPPED,
  type ByteBoundaryMap,
} from "./offsets";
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
} from "./marks";
export { findParagraphAt, splitParagraphs, type Paragraph } from "./paragraphs";
export { followDelta, type FollowViewport } from "./follow";
