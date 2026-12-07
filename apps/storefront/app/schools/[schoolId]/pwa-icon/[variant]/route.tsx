import { ImageResponse } from "next/og";
import { getSettings } from "@/lib/courselit-public";
import {
  isPwaIconVariant,
  loadDrawableLogo,
  PWA_ICON_VARIANTS,
  pwaColors,
  schoolInitial,
} from "@/lib/pwa";
import { siteTitle } from "@/lib/site-branding";

/**
 * Home screen and app icons, drawn from the school's logo on its theme's
 * background (or its initial when the logo can't be drawn). Launchers need
 * square PNGs at fixed sizes; school logos are any shape and format.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ schoolId: string; variant: string }> },
) {
  const { schoolId, variant } = await context.params;
  if (!isPwaIconVariant(variant)) {
    return new Response("Not Found", { status: 404 });
  }
  const { size, padding } = PWA_ICON_VARIANTS[variant];
  const settings = await getSettings(schoolId);
  const { background, primary } = pwaColors(settings);
  const logo = await loadDrawableLogo(settings);
  const inset = Math.round(size * padding);
  const inner = size - inset * 2;

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: logo ? background : primary,
      }}
    >
      {logo ? (
        // biome-ignore lint/performance/noImgElement: rendered to a PNG, not a page
        <img
          src={logo}
          alt=""
          width={inner}
          height={inner}
          style={{ objectFit: "contain" }}
        />
      ) : (
        <div
          style={{
            display: "flex",
            color: background,
            fontSize: Math.round(inner * 0.6),
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          {schoolInitial(siteTitle(settings))}
        </div>
      )}
    </div>,
    {
      width: size,
      height: size,
      headers: {
        // The manifest links icons with a version of the logo and colors.
        "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
      },
    },
  );
}
