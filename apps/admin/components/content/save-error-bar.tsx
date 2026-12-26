import { Button } from "@/components/ui/codelit/button";

/** Says that edits aren't saved, above the document so it stays in view. */
export function SaveErrorBar({
  errors,
  saving,
  onRetry,
}: {
  errors: Readonly<Record<string, string>>;
  saving: boolean;
  onRetry: () => void;
}) {
  const messages = [...new Set(Object.values(errors))];
  if (messages.length === 0) return null;
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-destructive/30 bg-destructive/10 px-6 py-2 text-sm text-destructive"
    >
      <span>Not saved: {messages.join(" ")}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={saving}
        onClick={onRetry}
      >
        Try again
      </Button>
    </div>
  );
}
