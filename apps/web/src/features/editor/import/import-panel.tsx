"use client";

import { FileUp, Loader2, Upload } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  convertMarkdownToText,
  type ConversionWarning,
} from "./markdown-to-text";
import {
  ACCEPTED_FILE_TYPES,
  readImportFile,
  titleFromFilename,
  type ImportRejection,
} from "./read-file";

/**
 * Importing a `.txt` or `.md` file into the editor.
 *
 * Two things the caller decides, not this component: whether replacing existing
 * text needs confirming, and what to do with the result. It reports an
 * `ImportOutcome` and owns none of the editor's state — which keeps the
 * unsaved-replacement prompt in one place rather than duplicated between the
 * picker and the drop zone.
 */

export type ImportOutcome = {
  title: string | null;
  text: string;
  warnings: ConversionWarning[];
  filename: string;
};

export const ImportPanel = ({
  onImported,
  onRejected,
  disabled = false,
}: {
  onImported: (outcome: ImportOutcome) => void;
  onRejected: (rejection: ImportRejection) => void;
  disabled?: boolean;
}) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  /**
   * Set while a file is being read and converted.
   *
   * `convertMarkdownToText` is synchronous and not cheap: a 1 MB Markdown file
   * — exactly the size `readImportFile` accepts — measures at about 1.45 s on a
   * development Mac, and longer on a phone. Without this the tab simply froze
   * with the button still enabled and nothing on screen changing, so the
   * obvious response was to pick the file again.
   *
   * Worth noting against the editor's own comment demoting a 1.1 ms
   * `validateDraft` as not worth deferring: the real main-thread cost in this
   * feature is three orders of magnitude larger, and it is here.
   */
  const [converting, setConverting] = useState(false);
  // Drag events fire for every child element, so a plain boolean flickers as
  // the pointer crosses the label inside the drop zone. Counting enter/leave
  // pairs is what makes the highlight stable.
  const dragDepth = useRef(0);

  const handleFile = async (file: File | undefined) => {
    if (file === undefined) return;

    setConverting(true);
    try {
      await convertAndReport(file);
    } finally {
      setConverting(false);
    }
  };

  const convertAndReport = async (file: File) => {
    const read = await readImportFile(file);
    if (!read.ok) {
      onRejected(read.rejection);
      return;
    }

    if (read.kind === "text") {
      // A `.txt` file is already the text. No AST, no warnings — and no
      // Markdown inference either: FEATURE_ARCHITECTURE.md §2 is explicit that
      // plain text stays plain, so a `.txt` containing `# heading` keeps the
      // hash rather than being promoted to a title.
      onImported({
        title: titleFromFilename(read.filename),
        text: read.content,
        warnings: [],
        filename: read.filename,
      });
      return;
    }

    // Yield once so the pending state above actually paints before the main
    // thread is occupied. Without this the spinner is queued behind the very
    // work it is meant to cover and never appears.
    await new Promise((resolve) => window.setTimeout(resolve, 0));

    const converted = convertMarkdownToText(read.content);
    onImported({
      // A heading beats the filename, and the filename is the fallback.
      title: converted.title ?? titleFromFilename(read.filename),
      text: converted.text,
      warnings: converted.warnings,
      filename: read.filename,
    });
  };

  return (
    <div
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepth.current += 1;
        setDraggingOver(true);
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepth.current -= 1;
        if (dragDepth.current <= 0) setDraggingOver(false);
      }}
      onDragOver={(event) => {
        // Without this the browser navigates to the file instead of dropping
        // it, which looks like the app crashed.
        event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        dragDepth.current = 0;
        setDraggingOver(false);
        if (disabled || converting) return;
        void handleFile(event.dataTransfer.files[0]);
      }}
      className={cn(
        "rounded-lg border border-dashed px-4 py-6 text-center transition-colors",
        draggingOver
          ? "border-primary bg-accent"
          : "border-muted-foreground/30",
        disabled && "opacity-60",
      )}
    >
      {/*
        `sr-only` keeps the input focusable, so keyboard and screen-reader users
        previously met an unnamed "file upload" control in the tab order,
        immediately before the button that does the same thing. Taken out of the
        tab order and hidden from assistive technology: the button below is the
        labelled control, and it forwards the click here.
      */}
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPTED_FILE_TYPES}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        disabled={disabled || converting}
        onChange={(event) => {
          void handleFile(event.target.files?.[0]);
          // Reset, or choosing the same file twice fires no change event — so a
          // failed import could not be retried without picking something else
          // first.
          event.target.value = "";
        }}
      />

      <FileUp className="text-muted-foreground mx-auto size-5" aria-hidden />
      <p className="mt-2 text-sm font-medium">Import a file</p>
      <p className="text-muted-foreground mt-1 text-xs">
        Drop a <code>.txt</code> or <code>.md</code> file here, or choose one.
        Markdown is converted to plain text and anything dropped is listed.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        disabled={disabled || converting}
        onClick={() => inputRef.current?.click()}
      >
        {converting ? (
          <Loader2 className="animate-spin" aria-hidden />
        ) : (
          <Upload aria-hidden />
        )}
        {converting ? "Reading the file…" : "Choose a file"}
      </Button>
    </div>
  );
};
