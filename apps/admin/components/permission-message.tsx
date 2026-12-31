import type { CourseLitPermission } from "@courselit/api-contract/team-permissions";
import { AuthGate } from "@/components/auth-gate";
import { PageHeader } from "@/components/layout/page-header";

export function PermissionMessage({ permission }: { permission: string }) {
  return (
    <section className="rounded-xl border border-dashed p-10 text-center">
      <h1 className="text-lg font-semibold">Access restricted</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        You need the {permission} permission to use this area.
      </p>
    </section>
  );
}

/** A page in the place of one the viewer may not open. */
export function RestrictedPage({
  title,
  permission,
}: {
  title: string;
  permission: CourseLitPermission;
}) {
  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader title={title} />
        <PermissionMessage permission={permission} />
      </main>
    </AuthGate>
  );
}
