"use client";

import type { MediaUploaderLabels } from "@frontlit/media-uploader";
import type { PageBuilderLabels } from "@frontlit/page-builder/components";
import type { TextEditorLabels } from "@frontlit/text-editor";
import { useMemo } from "react";
import { useTranslations } from "use-intl";

/**
 * Translated labels for the FrontLit components learners see, in the school's
 * language. Pass them as `labels` to `Editor`, `TextRenderer`,
 * `ContentRenderer`, `MediaUploadDialog` / `ImageUploadDialog`; the page
 * builder's labels are set once by `PageBuilderLabelsProvider` in the
 * storefront theme. Each hook returns the same object until the language
 * changes.
 */

type EditorTranslator = ReturnType<typeof useTranslations<"editor">>;

export function buildTextEditorLabels(t: EditorTranslator): TextEditorLabels {
  return {
    editorAriaLabel: t("textEditor.editorAriaLabel"),
    placeholder: t("textEditor.placeholder"),
    undo: t("textEditor.undo"),
    redo: t("textEditor.redo"),
    paragraph: t("textEditor.paragraph"),
    heading: (level) => t("textEditor.heading", { level }),
    bold: t("textEditor.bold"),
    italic: t("textEditor.italic"),
    underline: t("textEditor.underline"),
    strikethrough: t("textEditor.strikethrough"),
    inlineCode: t("textEditor.inlineCode"),
    insertLink: t("textEditor.insertLink"),
    editLink: t("textEditor.editLink"),
    bulletList: t("textEditor.bulletList"),
    numberedList: t("textEditor.numberedList"),
    blockquote: t("textEditor.blockquote"),
    insert: t("textEditor.insert"),
    uploadingImage: t("textEditor.uploadingImage"),
    wordCount: (count) => t("textEditor.wordCount", { count }),
    readTime: (minutes) => t("textEditor.readTime", { minutes }),
    textFormatting: t("textEditor.textFormatting"),
    linkUrl: t("textEditor.linkUrl"),
    linkPlaceholder: t("textEditor.linkPlaceholder"),
    cancel: t("textEditor.cancel"),
    remove: t("textEditor.remove"),
    apply: t("textEditor.apply"),
    cancelLinkEditing: t("textEditor.cancelLinkEditing"),
    removeLink: t("textEditor.removeLink"),
    applyLink: t("textEditor.applyLink"),
    insertBlock: t("textEditor.insertBlock"),
    noMatchingBlocks: t("textEditor.noMatchingBlocks"),
    menuNavigate: t("textEditor.menuNavigate"),
    menuInsert: t("textEditor.menuInsert"),
    menuClose: t("textEditor.menuClose"),
    textGroup: t("textEditor.textGroup"),
    mediaGroup: t("textEditor.mediaGroup"),
    text: t("textEditor.text"),
    textDescription: t("textEditor.textDescription"),
    headingDescription: (level) =>
      t("textEditor.headingDescription", { level: String(level) }),
    bulletListDescription: t("textEditor.bulletListDescription"),
    numberedListDescription: t("textEditor.numberedListDescription"),
    quote: t("textEditor.quote"),
    quoteDescription: t("textEditor.quoteDescription"),
    codeBlock: t("textEditor.codeBlock"),
    codeBlockDescription: t("textEditor.codeBlockDescription"),
    divider: t("textEditor.divider"),
    dividerDescription: t("textEditor.dividerDescription"),
    table: t("textEditor.table"),
    tableDescription: t("textEditor.tableDescription"),
    image: t("textEditor.image"),
    imageDescription: t("textEditor.imageDescription"),
    tableToolbar: ({ row, rows, column, columns }) =>
      t("textEditor.tableToolbar", { row, rows, column, columns }),
    insertRowAbove: t("textEditor.insertRowAbove"),
    insertRowBelow: t("textEditor.insertRowBelow"),
    deleteRow: (row) => t("textEditor.deleteRow", { row }),
    row: t("textEditor.row"),
    insertColumnLeft: t("textEditor.insertColumnLeft"),
    insertColumnRight: t("textEditor.insertColumnRight"),
    deleteColumn: (column) => t("textEditor.deleteColumn", { column }),
    column: t("textEditor.column"),
    headerRow: t("textEditor.headerRow"),
    deleteTable: t("textEditor.deleteTable"),
    dragHandle: t("textEditor.dragHandle"),
    imageNeedsLibrary: t("textEditor.imageNeedsLibrary"),
    imageTooLarge: t("textEditor.imageTooLarge"),
    imagesNotAllowed: t("textEditor.imagesNotAllowed"),
    copy: t("textEditor.copy"),
    copied: t("textEditor.copied"),
    copyCode: t("textEditor.copyCode"),
    codeTab: (index) => t("textEditor.codeTab", { index }),
    embeddedContent: t("textEditor.embeddedContent"),
    video: t("textEditor.video"),
    h5pActivity: t("textEditor.h5pActivity"),
    pdf: t("textEditor.pdf"),
    openPdf: t("textEditor.openPdf"),
    downloadFile: t("textEditor.downloadFile"),
    typeTableProp: t("textEditor.typeTableProp"),
    typeTableType: t("textEditor.typeTableType"),
    typeTableDefault: t("textEditor.typeTableDefault"),
    typeTableDescription: t("textEditor.typeTableDescription"),
    typeTableRequired: t("textEditor.typeTableRequired"),
  };
}

export function buildMediaUploaderLabels(t: EditorTranslator): MediaUploaderLabels {
  return {
    selectImageTitle: t("mediaUploader.selectImageTitle"),
    selectFileTitle: t("mediaUploader.selectFileTitle"),
    description: ({ kind, library, unsplash }) =>
      t("mediaUploader.description", {
        kind,
        offer:
          library && unsplash
            ? "both"
            : library
              ? "library"
              : unsplash
                ? "unsplash"
                : "none",
      }),
    close: t("mediaUploader.close"),
    uploadTab: t("mediaUploader.uploadTab"),
    libraryTab: t("mediaUploader.libraryTab"),
    unsplashTab: t("mediaUploader.unsplashTab"),
    dropImage: t("mediaUploader.dropImage"),
    dropFile: t("mediaUploader.dropFile"),
    imageFormats: t("mediaUploader.imageFormats"),
    anyFile: t("mediaUploader.anyFile"),
    upTo: (size) => t("mediaUploader.upTo", { size }),
    previewAlt: t("mediaUploader.previewAlt"),
    removeFile: t("mediaUploader.removeFile"),
    changeFile: t("mediaUploader.changeFile"),
    altTextLabel: t("mediaUploader.altTextLabel"),
    altTextPlaceholder: t("mediaUploader.altTextPlaceholder"),
    titleLabel: t("mediaUploader.titleLabel"),
    titlePlaceholder: t("mediaUploader.titlePlaceholder"),
    uploadImage: t("mediaUploader.uploadImage"),
    uploadFile: t("mediaUploader.uploadFile"),
    uploading: (progress) => t("mediaUploader.uploading", { progress }),
    searchLibrary: t("mediaUploader.searchLibrary"),
    loadingLibrary: t("mediaUploader.loadingLibrary"),
    noMedia: t("mediaUploader.noMedia"),
    untitledFile: t("mediaUploader.untitledFile"),
    mediaAlt: t("mediaUploader.mediaAlt"),
    select: t("mediaUploader.select"),
    unsplashUrlLabel: t("mediaUploader.unsplashUrlLabel"),
    unsplashAltPlaceholder: t("mediaUploader.unsplashAltPlaceholder"),
    insert: t("mediaUploader.insert"),
    searchUnsplash: t("mediaUploader.searchUnsplash"),
    searchingUnsplash: t("mediaUploader.searchingUnsplash"),
    unsplash: t("mediaUploader.unsplash"),
    unsplashImageAlt: t("mediaUploader.unsplashImageAlt"),
    // "unknown" and "all" pick the message's own wording for a missing type
    // or an empty allow-list.
    formatNotAccepted: (fileType, allowedTypes) =>
      t("mediaUploader.formatNotAccepted", {
        fileType: fileType || "unknown",
        allowedTypes: allowedTypes.length ? allowedTypes.join(", ") : "all",
      }),
    fileTooLarge: (maxSize) => t("mediaUploader.fileTooLarge", { maxSize }),
    validationFailed: t("mediaUploader.validationFailed"),
    uploadFailed: t("mediaUploader.uploadFailed"),
    loadMediaFailed: t("mediaUploader.loadMediaFailed"),
    enterUnsplashUrl: t("mediaUploader.enterUnsplashUrl"),
    invalidUnsplashUrl: t("mediaUploader.invalidUnsplashUrl"),
    enterSearchTerm: t("mediaUploader.enterSearchTerm"),
    unsplashSearchFailed: t("mediaUploader.unsplashSearchFailed"),
  };
}

export function buildPageBuilderLabels(t: EditorTranslator): PageBuilderLabels {
  return {
    switchToDarkMode: t("pageBuilder.switchToDarkMode"),
    switchToLightMode: t("pageBuilder.switchToLightMode"),
    toggleMenu: t("pageBuilder.toggleMenu"),
    close: t("pageBuilder.close"),
    githubRepository: t("pageBuilder.githubRepository"),
    mostPopular: t("pageBuilder.mostPopular"),
    monthly: t("pageBuilder.monthly"),
    yearly: t("pageBuilder.yearly"),
    embeddedContent: t("pageBuilder.embeddedContent"),
    copied: t("pageBuilder.copied"),
    copyToClipboard: t("pageBuilder.copyToClipboard"),
    copy: t("pageBuilder.copy"),
    videoThumbnailAlt: (title) => t("pageBuilder.videoThumbnailAlt", { title }),
    videoNotSupported: t("pageBuilder.videoNotSupported"),
    cookieBannerTitle: t("pageBuilder.cookieBannerTitle"),
    cookieBannerDescription: t("pageBuilder.cookieBannerDescription"),
    privacyPolicy: t("pageBuilder.privacyPolicy"),
    acceptAll: t("pageBuilder.acceptAll"),
    rejectAll: t("pageBuilder.rejectAll"),
    managePreferences: t("pageBuilder.managePreferences"),
    savePreferences: t("pageBuilder.savePreferences"),
    cookiePreferencesTitle: t("pageBuilder.cookiePreferencesTitle"),
    cookiePreferencesDescription: t("pageBuilder.cookiePreferencesDescription"),
    alwaysActive: t("pageBuilder.alwaysActive"),
    servicesUsed: (services) => t("pageBuilder.servicesUsed", { services }),
    categoryNecessary: t("pageBuilder.categoryNecessary"),
    categoryNecessaryDescription: t("pageBuilder.categoryNecessaryDescription"),
    categoryPreferences: t("pageBuilder.categoryPreferences"),
    categoryPreferencesDescription: t("pageBuilder.categoryPreferencesDescription"),
    categoryAnalytics: t("pageBuilder.categoryAnalytics"),
    categoryAnalyticsDescription: t("pageBuilder.categoryAnalyticsDescription"),
    categoryMarketing: t("pageBuilder.categoryMarketing"),
    categoryMarketingDescription: t("pageBuilder.categoryMarketingDescription"),
  };
}

export function useTextEditorLabels(): TextEditorLabels {
  const t = useTranslations("editor");
  return useMemo(() => buildTextEditorLabels(t), [t]);
}

export function useMediaUploaderLabels(): MediaUploaderLabels {
  const t = useTranslations("editor");
  return useMemo(() => buildMediaUploaderLabels(t), [t]);
}

export function usePageBuilderLabels(): PageBuilderLabels {
  const t = useTranslations("editor");
  return useMemo(() => buildPageBuilderLabels(t), [t]);
}
