"use client";

import { AlertTriangle, Info, RefreshCcw } from "lucide-react";
import { useCallback, useState, useSyncExternalStore } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { clearPreferenceFallback } from "@/hooks/use-preference";
import { MOCK_IDENTITIES } from "@/mocks/identities";
import { activeIdentityKey, subscribeToSession } from "@/mocks/session";
import {
  clearDraft,
  clearPreferences,
  clearProgress,
  summarizeLocalData,
  type LocalDataSummary,
} from "@/mocks/store";

/**
 * Settings: everything this product keeps on your device, and how to be rid of
 * it.
 *
 * D024 is local-first — there is no settings table, and there will not be one.
 * So this screen is mostly an honest inventory, and FEATURE_ARCHITECTURE.md §7's
 * requirement is specific: local progress, drafts and preferences must be
 * resettable *independently of cloud content*. Three separate offers, because a
 * reader who wants to forget where they were in a recording is not asking to
 * delete the recording.
 *
 * The one thing on here that is not a control is the storage warning. A reader
 * told their data is persisting, on the one device where it is not, has been
 * actively misled — and private browsing is exactly where that happens.
 */

/** Which reset was asked for, so the confirmation can name what it takes. */
type Pending = "progress" | "draft" | "preferences" | null;

export const SettingsView = () => {
  const identityKey = useSyncExternalStore(
    subscribeToSession,
    activeIdentityKey,
    () => null,
  );
  const userId =
    identityKey === null ? null : MOCK_IDENTITIES[identityKey].userId;

  const [pending, setPending] = useState<Pending>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  // Re-read after every reset. The counts come from storage rather than from
  // state, so nothing here can claim a key was removed that was not.
  const [readCount, setReadCount] = useState(0);
  const summary: LocalDataSummary | null =
    userId === null ? null : summarizeLocalData(userId);

  const run = useCallback(
    (what: Exclude<Pending, null>) => {
      if (userId === null) return;
      const removed =
        what === "progress"
          ? clearProgress(userId)
          : what === "draft"
            ? clearDraft(userId)
            : // Both: the stored keys, and the in-memory copies that
              // `use-preference` keeps when storage refuses a write. Clearing
              // only the former left the values still in effect on exactly the
              // device where the reset matters most.
              clearPreferences() + clearPreferenceFallback();

      setPending(null);
      setReadCount((count) => count + 1);
      setOutcome(
        removed === 0
          ? "There was nothing to remove."
          : `Removed ${removed} ${removed === 1 ? "entry" : "entries"}.`,
      );
    },
    [userId],
  );

  if (identityKey === null || userId === null || summary === null) {
    return (
      <div className="space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground text-sm">
          Sign in to see what is kept on this device.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8" data-read-count={readCount}>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Everything this prototype keeps, it keeps on this device.
        </p>
      </div>

      {summary.usingMemory ? (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>Nothing is being saved on this device</AlertTitle>
          <AlertDescription>
            Storage refused, so this page is running from memory: documents,
            reading positions and preferences will all be gone when the tab
            closes. Private browsing does this, and so does a blocked-storage
            setting. Everything below still works — it just will not survive.
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">What is stored</h2>
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <Figure
            term="Records"
            value={String(summary.records)}
            hint="Documents, recordings and jobs. A server owns these from M05."
          />
          <Figure
            term="Draft"
            value={summary.hasDraft ? "Yes" : "None"}
            hint="Unsaved editor text, kept so a reload does not lose it."
          />
          <Figure
            term="Reading positions"
            value={String(summary.progressKeys)}
            hint="Where you got to, per recording. This device only."
          />
          <Figure
            term="Preferences"
            value={String(summary.preferenceKeys)}
            hint="Text size, highlighting, library layout. Not per account."
          />
        </dl>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Forget local data</h2>
        <p className="text-muted-foreground text-sm">
          None of these delete a document or a recording. That is the reset in
          the identity menu, which clears the whole prototype.
        </p>

        <div className="divide-y rounded-md border">
          <ResetRow
            title="Reading positions"
            detail={`${summary.progressKeys} ${summary.progressKeys === 1 ? "recording has" : "recordings have"} a saved position for this account.`}
            disabled={summary.progressKeys === 0}
            confirming={pending === "progress"}
            confirmLabel="Forget them"
            question="Forget where you got to in every recording? The recordings themselves stay."
            onAsk={() => setPending("progress")}
            onCancel={() => setPending(null)}
            onConfirm={() => run("progress")}
          />
          <ResetRow
            title="Editor draft"
            detail={
              summary.hasDraft
                ? "There is unsaved editor text being held."
                : "Nothing unsaved is being held."
            }
            disabled={!summary.hasDraft}
            confirming={pending === "draft"}
            confirmLabel="Discard it"
            question="Discard the unsaved editor text? Documents you have already created are untouched."
            onAsk={() => setPending("draft")}
            onCancel={() => setPending(null)}
            onConfirm={() => run("draft")}
          />
          <ResetRow
            title="Preferences"
            detail={`${summary.preferenceKeys} ${summary.preferenceKeys === 1 ? "preference is" : "preferences are"} set on this device.`}
            disabled={summary.preferenceKeys === 0}
            confirming={pending === "preferences"}
            confirmLabel="Reset them"
            // Said plainly because it is the one reset here that is not scoped
            // to the account: preferences describe the device.
            question="Reset text size, highlighting and layout to their defaults? This affects every identity on this device, not just yours."
            onAsk={() => setPending("preferences")}
            onCancel={() => setPending(null)}
            onConfirm={() => run("preferences")}
          />
        </div>

        {outcome === null ? null : (
          <p className="text-muted-foreground text-sm" role="status">
            {outcome}
          </p>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Account</h2>
        <p className="text-muted-foreground text-sm">
          Signed in as {MOCK_IDENTITIES[identityKey].displayName}, a mock
          identity. There is no real sign-in yet — Clerk arrives at M09, and
          until then the identity switcher in the sidebar is the whole of it.
        </p>
        <Alert>
          <Info aria-hidden />
          <AlertTitle>No tokens are stored anywhere</AlertTitle>
          <AlertDescription>
            §7 forbids persisting a signed URL or a token, and nothing here
            does. Asset links are held in memory for the life of the page and
            nowhere else, which is why a download cannot be resumed after a
            reload.
          </AlertDescription>
        </Alert>
      </section>
    </div>
  );
};

const Figure = ({
  term,
  value,
  hint,
}: {
  term: string;
  value: string;
  hint: string;
}) => (
  <div>
    <dt className="text-muted-foreground text-xs">{term}</dt>
    <dd className="font-mono tabular-nums">{value}</dd>
    <dd className="text-muted-foreground mt-0.5 text-xs">{hint}</dd>
  </div>
);

/**
 * One reset, with its confirmation inline.
 *
 * Asked before acting, like every destructive control in this app — and the
 * question names what *survives*, because that is the thing a reader is actually
 * checking before they press it.
 */
const ResetRow = ({
  title,
  detail,
  disabled,
  confirming,
  confirmLabel,
  question,
  onAsk,
  onCancel,
  onConfirm,
}: {
  title: string;
  detail: string;
  disabled: boolean;
  confirming: boolean;
  confirmLabel: string;
  question: string;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <div className="space-y-2 px-4 py-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-sm font-medium">{title}</span>
      {confirming ? null : (
        <Button size="sm" variant="outline" disabled={disabled} onClick={onAsk}>
          <RefreshCcw aria-hidden />
          {title === "Editor draft" ? "Discard" : "Reset"}
        </Button>
      )}
    </div>
    <p className="text-muted-foreground text-xs">{detail}</p>

    {confirming ? (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs">{question}</span>
        <Button size="sm" variant="destructive" onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Not now
        </Button>
      </div>
    ) : null}
  </div>
);
