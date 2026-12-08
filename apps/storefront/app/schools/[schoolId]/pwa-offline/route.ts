import { getSettings } from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";
import { pwaColors } from "@/lib/pwa";
import { siteTitle } from "@/lib/site-branding";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * What the installed app shows when a page can't load offline. The service
 * worker caches it once (public/sw.js), so it has to stand alone: no scripts,
 * stylesheets or fonts that would not be cached with it.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ schoolId: string }> },
) {
  const { schoolId } = await context.params;
  const [settings, { t, locale }] = await Promise.all([
    getSettings(schoolId),
    getStorefrontTranslator(schoolId),
  ]);
  const { background, primary } = pwaColors(settings);
  const title = escapeHtml(t("dashboard.app.offlineTitle"));
  const html = `<!doctype html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="${background}"><title>${title} | ${escapeHtml(siteTitle(settings))}</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:${background};color:#261d16;font-family:system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box"><main><h1 style="font-size:1.5rem;margin:0 0 8px">${title}</h1><p style="margin:0 0 20px;opacity:.75">${escapeHtml(t("dashboard.app.offlineBody"))}</p><button type="button" onclick="location.reload()" style="font:inherit;border:0;border-radius:12px;padding:10px 18px;background:${primary};color:#fff;cursor:pointer">${escapeHtml(t("dashboard.app.offlineRetry"))}</button></main></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
