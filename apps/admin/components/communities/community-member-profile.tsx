"use client";

import { ExternalLink, MapPin } from "lucide-react";
import { useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/codelit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import {
  type AdminCommunityMemberProfile,
  memberProfileHasDetails,
  safeProfileLinkHref,
} from "@/lib/community-directory";
import { initials, StatusBadge } from "./community-shared";

/**
 * A member's headline under their name in the member list, and a button that
 * opens the rest of their community profile.
 */
export function MemberProfileSummary({
  name,
  imageUrl,
  profile,
}: {
  name: string;
  imageUrl: string | null;
  profile: AdminCommunityMemberProfile | undefined;
}) {
  const [open, setOpen] = useState(false);
  if (!profile) return null;
  const hasDetails = memberProfileHasDetails(profile);
  return (
    <div className="mt-1.5 max-w-sm space-y-1">
      {profile.headline.trim() ? (
        <p className="line-clamp-2 text-xs">{profile.headline}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {profile.showInDirectory ? (
          <StatusBadge tone="success">In directory</StatusBadge>
        ) : null}
        {hasDetails ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={() => setOpen(true)}
          >
            View profile
          </Button>
        ) : null}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <Avatar className="size-10">
                {imageUrl ? <AvatarImage src={imageUrl} alt={name} /> : null}
                <AvatarFallback>{initials(name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <DialogTitle className="truncate">{name}</DialogTitle>
                <DialogDescription>
                  {profile.headline.trim() || "Community profile"}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <MemberProfileDetails profile={profile} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function MemberProfileDetails({
  profile,
}: {
  profile: AdminCommunityMemberProfile;
}) {
  const answers = profile.customFields.filter((field) => field.value.trim());
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        {profile.showInDirectory
          ? "Listed in the member directory."
          : "Not listed in the member directory."}
      </p>
      {profile.location.trim() ? (
        <p className="flex items-center gap-1.5">
          <MapPin className="size-4 text-muted-foreground" aria-hidden="true" />
          {profile.location}
        </p>
      ) : null}
      {profile.bio.trim() ? (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Bio</p>
          <p className="mt-1 whitespace-pre-line">{profile.bio}</p>
        </div>
      ) : null}
      {answers.length ? (
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
          {answers.map((field) => (
            <div key={field.id} className="contents">
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="break-words">{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {profile.links.length ? (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Links</p>
          <ul className="mt-1 space-y-1">
            {profile.links.map((link, index) => {
              const href = safeProfileLinkHref(link.url);
              return (
                <li key={`${link.url}-${index}`}>
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                    >
                      {link.label}
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </a>
                  ) : (
                    <span>
                      {link.label}: {link.url}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
