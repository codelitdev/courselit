"use client";

import type { CourseLitPermission } from "@courselit/api-contract/team-permissions";
import { Check, LogOut, X } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CourseLitLoading } from "@/components/loading";
import { summarizeCourseLitPermissions } from "@/components/settings/permission-picker";
import { Button } from "@/components/ui/codelit/button";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import {
  clearInvitationHash,
  clearInvitationToken,
  peekInvitationToken,
  persistInvitationToken,
  readInvitationTokenFromHash,
} from "@/lib/invitation-token";
import {
  invitationLoadError,
  invitationLoginPath,
  invitationNameDefault,
  invitationNameToSave,
  isWrongAccountInvitation,
} from "@/lib/team-invitations";

type InvitationPreview = {
  invitationId: string;
  schoolName: string;
  inviterName: string | null;
  expiresAt: string;
  permissions: CourseLitPermission[];
  email: string;
};

type ApiError = { message?: string };
type SessionBody = { user?: { name?: string | null; email?: string | null } } | null;

async function readSession(): Promise<SessionBody> {
  return fetch("/api/auth/get-session", { cache: "no-store", credentials: "include" })
    .then((response) =>
      response.ok ? (response.json() as Promise<SessionBody>) : null,
    )
    .catch(() => null);
}

function invitationIdFromParams(value: string | string[] | undefined): string | null {
  const id = Array.isArray(value) ? value[0] : value;
  return id ? decodeURIComponent(id) : null;
}

function formatExpiry(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

async function readError(response: Response, fallback: string): Promise<Error> {
  const body = (await response.json().catch(() => null)) as ApiError | null;
  return new Error(body?.message || fallback);
}

export default function TeamInvitationPage() {
  const params = useParams<{ invitationId: string | string[] }>();
  const router = useRouter();
  const invitationId = useMemo(
    () => invitationIdFromParams(params?.invitationId),
    [params?.invitationId],
  );
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Signed in, but not as the invitee: offer to sign out and switch (#1165).
  const [wrongAccount, setWrongAccount] = useState<{ email: string | null } | null>(
    null,
  );
  const [switching, setSwitching] = useState(false);
  // The invitee's name, shown to the team; sign-in only set a placeholder (#1166).
  const [currentName, setCurrentName] = useState<string | null>(null);
  const [name, setName] = useState("");

  useEffect(() => {
    if (!invitationId) {
      setError("This invitation link is invalid.");
      setLoading(false);
      return;
    }

    let active = true;
    const hashToken = readInvitationTokenFromHash(window.location.hash);
    if (hashToken) {
      persistInvitationToken(invitationId, hashToken);
      window.history.replaceState(null, "", clearInvitationHash(window.location.href));
    }
    const invitationToken = hashToken ?? peekInvitationToken(invitationId);
    if (!invitationToken) {
      setError("This invitation link is missing its secret.");
      setLoading(false);
      return () => {
        active = false;
      };
    }
    setToken(invitationToken);

    void fetch("/api/v1/team-invitations/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      cache: "no-store",
      body: JSON.stringify({ invitationId, token: invitationToken }),
    })
      .then(async (response) => {
        if (!active) return;
        if (response.status === 401) {
          persistInvitationToken(invitationId, invitationToken);
          window.location.replace(invitationLoginPath(invitationId));
          return;
        }
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as ApiError | null;
          if (isWrongAccountInvitation(response.status)) {
            const session = await readSession();
            if (!active) return;
            setWrongAccount({ email: session?.user?.email ?? null });
          }
          setError(invitationLoadError(response.status, body?.message));
          setLoading(false);
          return;
        }
        const loaded = (await response.json()) as InvitationPreview;
        const session = await readSession();
        if (!active) return;
        setCurrentName(session?.user?.name ?? null);
        setName(invitationNameDefault(session?.user?.name, session?.user?.email));
        setPreview(loaded);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError("Unable to load this invitation.");
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [invitationId]);

  async function switchAccount() {
    if (!invitationId || switching) return;
    setSwitching(true);
    // The token stays in this tab so the invitation opens again after sign-in.
    if (token) persistInvitationToken(invitationId, token);
    await fetch("/api/auth/sign-out", { method: "POST", credentials: "include" }).catch(
      () => null,
    );
    window.location.replace(invitationLoginPath(invitationId));
  }

  async function respond(action: "accept" | "reject") {
    if (!invitationId || !token || busy) return;
    if (action === "accept" && !name.trim()) {
      setError("Enter your name.");
      return;
    }
    setBusy(action);
    setError(null);
    try {
      const newName =
        action === "accept" ? invitationNameToSave(name, currentName) : null;
      if (newName) {
        // Saved first: accepting copies the account's name into the school.
        const nameResponse = await fetch("/api/auth/update-user", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name: newName }),
        });
        if (!nameResponse.ok) {
          throw await readError(nameResponse, "Unable to save your name.");
        }
        setCurrentName(newName);
      }
      const response = await fetch(`/api/v1/team-invitations/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ invitationId, token }),
      });
      if (!response.ok) {
        throw await readError(
          response,
          action === "accept"
            ? "Unable to accept this invitation."
            : "Unable to reject this invitation.",
        );
      }
      clearInvitationToken(invitationId);
      if (action === "reject") {
        router.replace("/schools");
        return;
      }
      const body = (await response.json()) as { schoolId?: string };
      if (body.schoolId) {
        const selectResponse = await fetch("/api/school/select", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ schoolId: body.schoolId }),
        });
        if (!selectResponse.ok) {
          throw await readError(selectResponse, "Unable to select the joined school.");
        }
      }
      window.location.assign("/");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to process the invitation.",
      );
      setBusy(null);
    }
  }

  return (
    <main className="flex min-h-dvh w-full items-start justify-center bg-background px-6 py-16">
      <section className="w-full max-w-xl space-y-6 rounded-xl border bg-card p-8 shadow-sm">
        <div className="space-y-2">
          <p className="text-sm font-medium text-muted-foreground">CourseLit</p>
          <h1 className="text-2xl font-semibold tracking-tight">Team invitation</h1>
        </div>

        {loading ? <CourseLitLoading label="Loading invitation…" /> : null}
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        {wrongAccount ? (
          <div className="space-y-4">
            {wrongAccount.email ? (
              <p className="text-sm text-muted-foreground">
                You're signed in as {wrongAccount.email}.
              </p>
            ) : null}
            <Button
              type="button"
              onClick={() => void switchAccount()}
              disabled={switching}
            >
              <LogOut className="size-4" />
              {switching ? "Signing out…" : "Sign out and switch account"}
            </Button>
          </div>
        ) : null}
        {preview ? (
          <div className="space-y-5">
            <div className="space-y-2 text-sm">
              <p>
                Join <strong>{preview.schoolName}</strong>
                {preview.inviterName ? `, invited by ${preview.inviterName}` : ""}.
              </p>
              <p className="text-muted-foreground">
                Sign in as {preview.email}. Expires {formatExpiry(preview.expiresAt)}.
              </p>
              <p>
                Access:{" "}
                <strong>{summarizeCourseLitPermissions(preview.permissions)}</strong>
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="invitation-name">Your name</Label>
              <Input
                id="invitation-name"
                autoComplete="name"
                placeholder="e.g. Maya Patel"
                value={name}
                maxLength={200}
                disabled={Boolean(busy)}
                onChange={(event) => setName(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Shown to the rest of the team.
              </p>
            </div>
            <div className="flex gap-3">
              <Button
                type="button"
                onClick={() => void respond("accept")}
                disabled={Boolean(busy)}
              >
                <Check className="size-4" />
                {busy === "accept" ? "Accepting…" : "Accept"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void respond("reject")}
                disabled={Boolean(busy)}
              >
                <X className="size-4" />
                {busy === "reject" ? "Rejecting…" : "Reject"}
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}
