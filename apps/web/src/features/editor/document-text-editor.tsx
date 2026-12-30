"use client";

import {
  documentDetailSchema,
  documentSummarySchema,
  updateDocumentRequestSchema,
  type DocumentDetail,
  type DocumentSummary,
} from "@readalong/shared/contracts";
import {
  describeProblem,
  textProblemsOf,
  validateDraft,
} from "@readalong/shared/text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Save } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiRequestError, apiGet, apiPatch } from "@/lib/api-client";
import { MeasurementsReadout } from "./measurements-readout";

/**
 * Editing the text of a document that already exists.
 *
 * Separate from `DocumentEditor` rather than a mode of it, and the reason is the
 * draft store: that component keeps **one** unsaved draft per user, keyed by the
 * user alone, because there is only ever one new document. Reusing it here would
 * make editing any document contend with that draft and with every other
 * document's — and the recovery prompt would offer somebody's half-written new
 * document as the text of an existing one. The import panel, the voice picker and
 * the idempotency key are create-time concerns too.
 *
 * What the two do share is the only thing that must not diverge: `validateDraft`,
 * the same function the server runs, so the save button cannot be enabled for
 * text the server will refuse.
 *
 * An edit does not touch a snapshot, so existing recordings keep the text they
 * were made from and keep playing — they simply stop matching, and the document
 * page marks them "Made from older text". D011 is what makes that safe.
 */

export const DocumentTextEditor = ({ documentId }: { documentId: string }) => {
  const router = useRouter();
  const queryClient = useQueryClient();

  const detail = useQuery<DocumentDetail>({
    queryKey: ["document", documentId],
    queryFn: ({ signal }) =>
      apiGet(`/api/v1/documents/${documentId}`, documentDetailSchema, {
        signal,
      }),
  });

  /**
   * `null` until the document arrives, then the text as stored.
   *
   * Not `useState(detail.data?.currentText ?? "")`, which would capture the
   * first render's `undefined` and leave an empty textarea over a document that
   * loaded a moment later. Deriving "has the reader typed anything" from a null
   * sentinel keeps one owner for the value and needs no effect to synchronise.
   */
  const [edited, setEdited] = useState<string | null>(null);
  const stored = detail.data?.currentText ?? "";
  const text = edited ?? stored;

  /**
   * Validation runs against the deferred copy so a large paste does not block
   * typing, and the save handler re-validates the live value — the same split
   * `DocumentEditor` documents at length, for the same reason.
   */
  const deferred = useDeferredValue(text);
  const validation = useMemo(
    () => validateDraft("Placeholder title", deferred),
    [deferred],
  );
  const problems = validation.ok ? [] : textProblemsOf(validation.problems);

  const unchanged = text.trim() === stored.trim();

  const save = useMutation<DocumentSummary, Error>({
    mutationFn: () =>
      apiPatch(
        `/api/v1/documents/${documentId}`,
        updateDocumentRequestSchema.parse({ text }),
        documentSummarySchema,
      ),
    onSuccess: () => {
      // Everything: the detail this screen read, the library row whose character
      // count changed, and the home summary. The recordings' `compatibility` is
      // derived server-side from the new hash, so a stale cache here is the
      // difference between seeing "Made from older text" and not.
      void queryClient.invalidateQueries();
      router.push(`/documents/${documentId}`);
    },
  });

  const refused = save.error instanceof ApiRequestError ? save.error : null;

  if (detail.isPending) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        Loading the document…
      </p>
    );
  }

  if (detail.isError) {
    return (
      <Alert variant="destructive">
        <AlertTriangle aria-hidden />
        <AlertTitle>This document could not be opened</AlertTitle>
        <AlertDescription>
          {detail.error instanceof ApiRequestError
            ? detail.error.message
            : "Something went wrong reading it."}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="document-text">Text</Label>
        <Textarea
          id="document-text"
          value={text}
          onChange={(event) => setEdited(event.target.value)}
          rows={18}
          className="font-mono text-sm"
          spellCheck={false}
        />
        <MeasurementsReadout
          measurements={validation.measurements}
          stale={deferred !== text}
        />
      </div>

      {problems.length > 0 ? (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>This text cannot be saved yet</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {problems.map((problem) => (
                <li key={problem.code}>{describeProblem(problem)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {refused !== null ? (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>The change could not be saved</AlertTitle>
          <AlertDescription>{refused.message}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          /**
           * No second validation here, deliberately.
           *
           * The first version re-checked the *live* text — the deferred copy
           * lags on a large paste — and returned silently when it failed, which
           * is a button that visibly does nothing. The window is a few hundred
           * milliseconds wide, and the server runs the same `admitDraft` and
           * answers with a refusal that already has somewhere to render. A
           * round trip beats a dead click.
           */
          onClick={() => save.mutate()}
          disabled={save.isPending || unchanged || problems.length > 0}
        >
          {save.isPending ? (
            <Loader2 className="animate-spin" aria-hidden />
          ) : (
            <Save aria-hidden />
          )}
          Save text
        </Button>
        <Button variant="outline" asChild>
          {/* `Link`, not `router.back()` and not a bare `<a>`. Not `back()`
              because arriving from the library's filtered list and returning to
              a place the reader has lost is worse than landing on the document
              the edit belongs to; not `<a>` because that is a full document
              load, throwing away the router cache and re-fetching the shell to
              reach a page the client already has. */}
          <Link href={`/documents/${documentId}`}>Cancel</Link>
        </Button>
      </div>
    </div>
  );
};
