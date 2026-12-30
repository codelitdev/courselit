"use client";

import { ImageUploadDialog, type SelectedImage } from "@frontlit/media-uploader";
import type { UploadedImage, UploaderProps } from "@sendlit/email-editor";
import { createContext, useContext } from "react";
import {
  type CourseLitMedia,
  filterCourseLitMediaAdapters,
  useCourseLitMediaUploader,
} from "@/lib/course-media-uploader";
import { rememberLibraryImage } from "@/lib/email-library-images";
import { usePlanFeatures } from "@/lib/plan-features";

/** What email apps can show; many of them can't show AVIF or SVG. */
export const EMAIL_IMAGE_ACCEPTED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
];

/** The school whose library the email editor's images come from. */
export const EmailImageSchoolContext = createContext<string | undefined>(undefined);

/** The image block's fields for a picked image. An image without alt text
 * keeps the text the block already has. The dialog uses the file name when an
 * image isn't described, which would tell readers nothing. */
export function emailImageFromSelection(
  selected: SelectedImage<CourseLitMedia>,
): UploadedImage {
  const alt = (selected.media?.alt || selected.alt)?.trim();
  const fileNames = [selected.fileName, selected.media?.fileName];
  return {
    src: selected.media?.url ?? selected.src,
    ...(alt && !fileNames.includes(alt) ? { alt } : {}),
  };
}

/** Lets the email editor's image block upload an image, or pick one from the
 * school's library or Unsplash. `children` is the block's own button. */
export function EmailImageUploader({ children, onChange }: UploaderProps) {
  const schoolId = useContext(EmailImageSchoolContext);
  // Emails are read signed out, so their images have to be public.
  const adapters = useCourseLitMediaUploader({
    schoolId: schoolId ?? "",
    purpose: "email_content",
    accessPolicy: "public",
  });
  const { maxUploadBytes } = usePlanFeatures(schoolId);

  return (
    <ImageUploadDialog<CourseLitMedia>
      {...filterCourseLitMediaAdapters(adapters, EMAIL_IMAGE_ACCEPTED_TYPES)}
      title="Select email image"
      acceptedTypes={EMAIL_IMAGE_ACCEPTED_TYPES}
      maxUploadBytes={maxUploadBytes}
      allowUnsplash
      metadataMode="alt"
      disabled={!schoolId}
      onSelect={(selected) => {
        const image = emailImageFromSelection(selected);
        if (selected.media) rememberLibraryImage(image.src, selected.media.id);
        onChange(image);
      }}
    >
      {children}
    </ImageUploadDialog>
  );
}
