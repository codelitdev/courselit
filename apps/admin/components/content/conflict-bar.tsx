import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/codelit/button";

/** Says that the document was changed elsewhere, above it so it stays in view. */
export function ConflictBar({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-destructive/30 bg-destructive/10 px-6 py-2 text-sm"
    >
      <p className="min-w-0 flex-[1_1_240px]">{message}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => window.location.reload()}
      >
        <RotateCw className="size-4" /> Reload
      </Button>
    </div>
  );
}
