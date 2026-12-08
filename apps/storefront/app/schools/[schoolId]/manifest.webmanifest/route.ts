import { getSettings } from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";
import { buildWebAppManifest } from "@/lib/pwa";

/** The school's installable app: name, colors, icons and where it opens. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ schoolId: string }> },
) {
  const { schoolId } = await context.params;
  const [settings, { t }] = await Promise.all([
    getSettings(schoolId),
    getStorefrontTranslator(schoolId),
  ]);
  const manifest = buildWebAppManifest(settings, {
    dashboard: t("dashboard.header.dashboard"),
    notifications: t("layout.notifications"),
  });
  return new Response(JSON.stringify(manifest), {
    headers: {
      "content-type": "application/manifest+json; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=86400",
    },
  });
}
