"use client";

import type { WidgetEditorProps } from "@frontlit/page-builder/models";
import { BannerEditor } from "../_shared/fields";
import { PRODUCT_IMAGE_ASPECT_RATIO } from "./constants";
import type { BannerSettings } from "./settings";

export default function BannerAdminWidget({
  settings,
  onChange,
}: WidgetEditorProps<BannerSettings>) {
  return (
    <BannerEditor
      settings={settings}
      onChange={onChange}
      defaultImageAspectRatio={PRODUCT_IMAGE_ASPECT_RATIO}
      sideLabel="Buy card side"
      sideDescription="The text takes the other side. On phones the card goes below the text."
    />
  );
}
