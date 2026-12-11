"use client";

import type { learnerCommunityProfileSchema } from "@courselit/api-contract";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { learnerCommunityProfilePath } from "@/lib/community-directory";
import { LEARNER_ACCESS_CHANGED } from "@/lib/learner-access-events";
import { requestJson } from "@/lib/request-json";

export type LearnerCommunityProfile = z.infer<typeof learnerCommunityProfileSchema>;

/** The school's community the learner is an active member of, and their profile in it. */
export type LearnerCommunityDirectory = {
  community: { id: string; name: string };
  /** Null when the profile could not be loaded (for instance, no longer a member). */
  profile: LearnerCommunityProfile | null;
};

type State = LearnerCommunityDirectory | null;

// One lookup per page load, shared by the sidebar and the pages that need
// the community: a school has at most one, so this is two small requests.
let cached: Promise<State> | null = null;
const listeners = new Set<(state: State) => void>();
let listeningForAccessChanges = false;

async function load(): Promise<State> {
  const body = await requestJson<{ items: Array<{ id: string; name: string }> }>(
    "/api/v1/learner/communities?limit=1",
  );
  const community = body.items[0];
  if (!community) return null;
  const profile = await requestJson<LearnerCommunityProfile>(
    learnerCommunityProfilePath(community.id),
  ).catch(() => null);
  return { community: { id: community.id, name: community.name }, profile };
}

function current(): Promise<State> {
  if (!cached) {
    cached = load().catch(() => {
      // Let the next caller try again.
      cached = null;
      return null;
    });
  }
  return cached;
}

function publish(state: State) {
  for (const listener of listeners) listener(state);
}

/** Forget the lookup, so joining or leaving the community shows up. */
export function refreshLearnerCommunityDirectory() {
  cached = null;
  void current().then(publish);
}

/** Keep the shared lookup in step after the learner saves their community profile. */
export function setLearnerCommunityProfile(profile: LearnerCommunityProfile) {
  void current().then((state) => {
    if (!state || state.community.id !== profile.communityId) return;
    const next = { ...state, profile };
    cached = Promise.resolve(next);
    publish(next);
  });
}

/**
 * The learner's community and their profile in it, loaded once and shared.
 * `loading` is true until the first answer arrives.
 */
export function useLearnerCommunityDirectory(enabled = true): {
  directory: State;
  loading: boolean;
} {
  const [directory, setDirectory] = useState<State>(null);
  const [loading, setLoading] = useState(enabled);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const listener = (state: State) => {
      if (active) setDirectory(state);
    };
    listeners.add(listener);
    if (!listeningForAccessChanges) {
      // Once per page, however many components use the lookup.
      listeningForAccessChanges = true;
      window.addEventListener(LEARNER_ACCESS_CHANGED, refreshLearnerCommunityDirectory);
    }
    void current().then((state) => {
      if (!active) return;
      setDirectory(state);
      setLoading(false);
    });
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, [enabled]);

  return { directory, loading };
}
