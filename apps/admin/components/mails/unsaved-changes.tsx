"use client";

import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/codelit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import { createUnsavedEdits, leavesPage, type SaveEdits } from "@/lib/leave-guard";

const unsavedEdits = createUnsavedEdits();

/**
 * Asks before leaving while edits are unsaved: the browser when the tab is
 * closed or reloaded, `UnsavedChangesGuard` when a link in the app is followed.
 */
export function useUnsavedChangesWarning(dirty: boolean, onSave: SaveEdits) {
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    const remove = unsavedEdits.add(() => saveRef.current());
    return () => {
      window.removeEventListener("beforeunload", warn);
      remove();
    };
  }, [dirty]);
}

function SaveChangesDialog({
  open,
  onOpenChange,
  onSave,
  onLeave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: SaveEdits;
  onLeave: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) setFailed(false);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          // Start on the main action, not the first button.
          event.preventDefault();
          saveRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Save your changes?</DialogTitle>
          <DialogDescription>
            You&apos;ve edited this since it was last saved. Leaving now discards those
            edits.
          </DialogDescription>
        </DialogHeader>
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            Your changes couldn&apos;t be saved. Keep editing to see what to fix.
          </p>
        ) : null}
        <DialogFooter className="flex-wrap">
          <Button
            type="button"
            variant="ghost"
            className="mr-auto text-destructive hover:text-destructive"
            onClick={onLeave}
          >
            Discard changes
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Keep editing
          </Button>
          <Button
            ref={saveRef}
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              setFailed(false);
              try {
                if (await onSave()) onLeave();
                else setFailed(true);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Saving…" : "Save and exit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Asks before a link in the app leaves a page with unsaved edits. Mounted
 * once, in the admin shell.
 */
export function UnsavedChangesGuard() {
  const router = useRouter();
  const [link, setLink] = useState<HTMLAnchorElement | null>(null);
  const leaving = useRef(false);

  useEffect(() => {
    // Capture on the document, so it runs before the link's own handler.
    const onClick = (event: MouseEvent) => {
      if (leaving.current || !unsavedEdits.any()) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      // Links inside a text or page being edited don't navigate.
      if (anchor.isContentEditable || anchor.closest("[data-inert-link]")) return;
      const leaves = leavesPage(
        {
          href: anchor.href,
          target: anchor.target,
          download: anchor.hasAttribute("download"),
          button: event.button,
          modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
        },
        window.location.href,
      );
      if (!leaves) return;
      event.preventDefault();
      event.stopPropagation();
      setLink(anchor);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  const leave = () => {
    setLink(null);
    if (!link) return;
    if (link.isConnected) {
      // Follow the link as it was clicked.
      leaving.current = true;
      link.click();
      leaving.current = false;
    } else {
      router.push(`${link.pathname}${link.search}${link.hash}`);
    }
  };

  return (
    <SaveChangesDialog
      open={link !== null}
      onOpenChange={(open) => {
        if (!open) setLink(null);
      }}
      onSave={unsavedEdits.saveAll}
      onLeave={leave}
    />
  );
}

/**
 * An editor's back button. With unsaved edits it asks first: keep editing,
 * discard them, or save and then leave.
 */
export function EditorBackButton({
  href,
  label,
  dirty,
  onSave,
  disabled,
}: {
  href: string;
  label: string;
  dirty: boolean;
  onSave: SaveEdits;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const leave = () => {
    setOpen(false);
    router.push(href);
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        disabled={disabled}
        onClick={() => (dirty ? setOpen(true) : leave())}
      >
        <ArrowLeft className="mr-1.5 size-4" />
        {label}
      </Button>
      <SaveChangesDialog
        open={open}
        onOpenChange={setOpen}
        onSave={onSave}
        onLeave={leave}
      />
    </>
  );
}
