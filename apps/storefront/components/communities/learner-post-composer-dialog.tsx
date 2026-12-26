"use client";

import {
  MediaUploadDialog,
  type MediaUploaderAdapters,
  type SelectedMedia,
} from "@frontlit/media-uploader";
import { Paperclip } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerDialog as Dialog,
  LearnerDialogContent as DialogContent,
  LearnerDialogFooter as DialogFooter,
  LearnerDialogHeader as DialogHeader,
  LearnerDialogTitle as DialogTitle,
  LearnerDialogTrigger as DialogTrigger,
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerInput,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerTooltip,
  LearnerTooltipContent,
  LearnerTooltipTrigger,
} from "@/components/themed-page-builder";
import { useMediaUploaderLabels } from "@/components/frontlit-labels";
import type { LearnerCommunityMedia } from "@/lib/community-media-uploader";
import { LearnerGifPicker, MAX_POST_GIFS } from "./learner-gif-picker";
import { emptyPollDraft, type PollDraft } from "@/lib/community-polls";
import { LearnerPollButton, LearnerPollEditor } from "./learner-poll-editor";
import { LearnerPostAttachments } from "./learner-post-attachments";
import { LearnerRichTextEditor } from "./learner-rich-text-editor";
import {
  LearnerYoutubePicker,
  MAX_POST_VIDEOS,
} from "./learner-youtube-picker";

type Destination = { id: string; name: string };

export type LearnerPostComposerDialogProps = {
  open: boolean;
  /** Opens it, or closes it without giving up on the post. */
  onOpenChange: (open: boolean) => void;
  /** The Cancel button: closes it and throws the post away. */
  onCancel: () => void;
  trigger?: ReactNode;
  learnerName: string;
  learnerImageUrl?: string | null;
  destinations: Destination[];
  destinationId: string;
  destinationLabel: string;
  destinationLocked: boolean;
  onDestinationChange: (destinationId: string) => void;
  title: string;
  onTitleChange: (title: string) => void;
  content: string;
  onContentChange: (content: string) => void;
  media: LearnerCommunityMedia[];
  mediaAdapters: MediaUploaderAdapters<LearnerCommunityMedia>;
  onMediaSelected: (selected: SelectedMedia<LearnerCommunityMedia>) => void;
  onMediaRemove: (id: string) => void;
  /** GIFs picked from GIF search. The GIF button shows only when `onGifSelect` is set. */
  gifUrls?: string[];
  onGifSelect?: (url: string) => void;
  onGifRemove?: (url: string) => void;
  /** YouTube embed links. The YouTube button shows only when `onVideoAdd` is set. */
  videoUrls?: string[];
  onVideoAdd?: (embedUrl: string) => void;
  onVideoRemove?: (embedUrl: string) => void;
  /** The post's poll, if one is being written. The poll button shows only when `onPollChange` is set. */
  poll?: PollDraft | null;
  onPollChange?: (poll: PollDraft | null) => void;
  canSubmit: boolean;
  submitting: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
};

function initials(name: string) {
  const value = name.trim();
  if (!value) return "L";
  return value
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

export function LearnerPostComposerDialog({
  open,
  onOpenChange,
  onCancel,
  trigger,
  learnerName,
  learnerImageUrl,
  destinations,
  destinationId,
  destinationLabel,
  destinationLocked,
  onDestinationChange,
  title,
  onTitleChange,
  content,
  onContentChange,
  media,
  mediaAdapters,
  onMediaSelected,
  onMediaRemove,
  gifUrls = [],
  onGifSelect,
  onGifRemove,
  videoUrls = [],
  onVideoAdd,
  onVideoRemove,
  poll = null,
  onPollChange,
  canSubmit,
  submitting,
  onSubmit,
}: LearnerPostComposerDialogProps) {
  const t = useTranslations("community");
  const tc = useTranslations("common");
  const mediaUploaderLabels = useMediaUploaderLabels();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent
        className="max-h-[90vh] w-full gap-0 overflow-y-auto p-6 sm:max-w-4xl"
        overlayClassName="bg-black/75"
        closeClassName="top-5 right-5"
      >
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-3">
            <LearnerAvatar className="size-12">
              {learnerImageUrl ? <LearnerAvatarImage src={learnerImageUrl} alt="" /> : null}
              <LearnerAvatarFallback>{initials(learnerName)}</LearnerAvatarFallback>
            </LearnerAvatar>
            <DialogTitle className="text-xl">{learnerName}</DialogTitle>
          </div>
        </DialogHeader>

        <form method="post" className="mt-6 grid gap-4" onSubmit={onSubmit}>
          <LearnerInput
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            placeholder={t("composer.titlePlaceholder")}
            aria-label={t("composer.titleLabel")}
            className="h-12"
          />
          <LearnerRichTextEditor
            key={open ? "composer-open" : "composer-closed"}
            initialContent={parseEditorContent(content)}
            onChange={(document) => onContentChange(JSON.stringify(document))}
            placeholder={t("composer.contentPlaceholder")}
            showToolbar={false}
            className="rounded-none border border-input bg-background shadow-none"
            contentClassName="max-w-none"
            editorClassName="min-h-[200px] px-8 py-4 sm:px-16"
          />

          <LearnerPostAttachments
            files={media.map((item) => ({
              id: item.id,
              type: item.kind,
              url: item.url,
              thumbnailUrl: item.thumbnailUrl,
              name: item.fileName,
            }))}
            gifUrls={gifUrls}
            videoUrls={videoUrls}
            onRemoveFile={onMediaRemove}
            onRemoveGif={onGifRemove}
            onRemoveVideo={onVideoRemove}
          />

          {poll && onPollChange ? (
            <LearnerPollEditor
              draft={poll}
              onChange={onPollChange}
              onRemove={() => onPollChange(null)}
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-4">
            {/* The dialog's own trigger wraps the button, so the tooltip root sits outside it. */}
            <LearnerTooltip>
              <MediaUploadDialog<LearnerCommunityMedia>
                {...mediaAdapters}
                title={t("media.uploadFile")}
                description={t("media.uploadDescription")}
                labels={mediaUploaderLabels}
                acceptedTypes={["image/*", "video/*", "application/pdf"]}
                allowUnsplash={false}
                maxUploadBytes={100_000_000}
                onSelect={onMediaSelected}
              >
                <LearnerTooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" aria-label={t("media.uploadFile")}>
                    <Paperclip className="size-5" aria-hidden="true" />
                  </Button>
                </LearnerTooltipTrigger>
              </MediaUploadDialog>
              <LearnerTooltipContent>{t("media.uploadTooltip")}</LearnerTooltipContent>
            </LearnerTooltip>
            {onVideoAdd ? (
              <LearnerYoutubePicker
                onAdd={onVideoAdd}
                disabled={videoUrls.length >= MAX_POST_VIDEOS}
              />
            ) : null}
            {onGifSelect ? (
              <LearnerGifPicker
                onSelect={onGifSelect}
                disabled={gifUrls.length >= MAX_POST_GIFS}
              />
            ) : null}
            {onPollChange ? (
              <LearnerPollButton
                disabled={poll !== null}
                onClick={() => onPollChange(emptyPollDraft())}
              />
            ) : null}
            <LearnerSelect
              value={destinationId || undefined}
              onValueChange={onDestinationChange}
              disabled={destinationLocked}
              aria-label={destinationLabel}
            >
              <LearnerSelectTrigger className="h-10 w-56">
                <LearnerSelectValue placeholder={destinationLabel} />
              </LearnerSelectTrigger>
              <LearnerSelectContent>
                {destinations.map((destination) => (
                  <LearnerSelectItem key={destination.id} value={destination.id}>
                    {destination.name}
                  </LearnerSelectItem>
                ))}
              </LearnerSelectContent>
            </LearnerSelect>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={!canSubmit || submitting}>
              {submitting ? t("composer.posting") : t("composer.post")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function parseEditorContent(value: string) {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { type?: unknown }).type === "doc" &&
      Array.isArray((parsed as { content?: unknown }).content)
    ) {
      return parsed as Parameters<typeof LearnerRichTextEditor>[0]["initialContent"];
    }
  } catch {
    // Older post content can still be plain text.
  }
  return value;
}
