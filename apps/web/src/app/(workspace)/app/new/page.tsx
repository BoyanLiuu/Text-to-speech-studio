import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "New reading" };

export default function NewReadingPage() {
  return (
    <MilestonePlaceholder milestone="M02" title="New reading">
      <p>
        A two-panel screen: plain text on the left, voice and generation
        configuration on the right. D018 — a textarea, not a rich editor,
        because the canonical text is what gets synthesized and markup would
        have to be thrown away again.
      </p>
      <p>
        Text arrives by paste, by typing, or by importing a <code>.txt</code> or
        <code> .md</code> file. Markdown is converted through a real AST rather
        than regex, and anything dropped on the way — fenced code, raw HTML,
        frontmatter — is reported as a visible warning instead of disappearing.
      </p>
      <p>
        Generation is explicit and shows its estimated cost against the
        remaining allowance first. Nothing here ever spends money without a
        click.
      </p>
    </MilestonePlaceholder>
  );
}
