"use client";

import { useEffect, useState } from "react";

/**
 * Features the school's CourseLit plan includes (`scorm`, `audit_log`,
 * `remove_branding`, ...). The API refuses what the plan doesn't include;
 * this only lets screens explain it up front.
 */
export type PlanFeatures = {
  loading: boolean;
  /** True while loading or when the features can't be read, so nothing is
   * locked by mistake; the API still has the final say. */
  has: (feature: string) => boolean;
  /** The largest file staff may upload, for the upload dialogs. */
  maxUploadBytes: number;
};

/**
 * What the upload dialogs allow when the plan sets no limit (self-hosted) or
 * while it is loading: MediaLit's own largest upload. The API still refuses
 * a file larger than the plan allows.
 */
export const NO_PLAN_UPLOAD_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;

export function planFeatureChecker(features: readonly string[] | null) {
  return (feature: string) => features === null || features.includes(feature);
}

/** The plan's largest upload, or the fallback when it has none or is unknown. */
export function planUploadLimit(maxUploadBytes: unknown): number {
  return typeof maxUploadBytes === "number" && maxUploadBytes > 0
    ? maxUploadBytes
    : NO_PLAN_UPLOAD_LIMIT_BYTES;
}

export function usePlanFeatures(schoolId: string | null | undefined): PlanFeatures {
  const [features, setFeatures] = useState<string[] | null>(null);
  const [maxUploadBytes, setMaxUploadBytes] = useState<number | null>(null);
  const [loading, setLoading] = useState(Boolean(schoolId));

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    setLoading(true);
    void fetch("/api/v1/school/plan-features", {
      credentials: "include",
      cache: "no-store",
      headers: { "x-school-id": schoolId },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { features?: string[]; maxUploadBytes?: number | null } | null) => {
        if (!active) return;
        setFeatures(Array.isArray(body?.features) ? body.features : null);
        setMaxUploadBytes(
          typeof body?.maxUploadBytes === "number" ? body.maxUploadBytes : null,
        );
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  return {
    loading,
    has: planFeatureChecker(features),
    maxUploadBytes: planUploadLimit(maxUploadBytes),
  };
}

/** What the admin says when a plan doesn't include something. */
export const PLAN_FEATURE_COPY: Record<string, string> = {
  scorm: "SCORM lessons come with the Business plan.",
  audit_log: "The audit log comes with the Business plan.",
  remove_branding: "Removing CourseLit branding comes with any paid plan.",
};
