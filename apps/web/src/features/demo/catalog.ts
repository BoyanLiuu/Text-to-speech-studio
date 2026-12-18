/**
 * The public demos.
 *
 * A hand-written list rather than a directory scan, because `public/` is served
 * as static files and nothing enumerates it at runtime — and because a demo is a
 * deliberate choice of what to show a stranger, not whatever happens to be on
 * disk. D025: every public surface stays off the generation path, so this is the
 * whole of the "database" behind the gallery.
 */

export type Demo = {
  readonly id: string;
  readonly title: string;
  readonly blurb: string;
  /** What this one is here to demonstrate. */
  readonly shows: string;
};

export const DEMOS: readonly Demo[] = [
  {
    id: "reading-along",
    title: "Reading Along",
    blurb:
      "A short piece about how a read-along engine has to treat time, read aloud with the words highlighted as they are spoken.",
    shows:
      "Word and sentence highlighting driven by the audio clock, click-to-seek into the text, and the byte-offset arithmetic that makes both land on the right character.",
  },
];

export const findDemo = (id: string): Demo | undefined =>
  DEMOS.find((demo) => demo.id === id);
