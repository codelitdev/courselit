"use client";

import { Badge } from "@codelitdev/design-system";
import {
  type EmailTemplate as ChooserEmailTemplate,
  defaultTemplateEmail,
  EmailPreview,
  type SystemTemplateSummary,
  TemplateChooser,
} from "@sendlit/email-blocks";
import type { Email } from "@sendlit/email-editor";
import {
  Clock,
  Copy,
  Edit2,
  FileText,
  Layers,
  Mail,
  Pause,
  Play,
  Plus,
  Radio,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";
import { RestrictedPage } from "@/components/permission-message";
import { EmailDeliveryNotice } from "@/components/mails/email-delivery-notice";
import { MailingAddressGate } from "@/components/mails/mailing-address-setup";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/codelit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getBroadcastDelivery, isBroadcastScheduled } from "@/lib/broadcast-status";
import {
  MARKETING_EMAIL_BLOCKS,
  MARKETING_PREVIEW_CONTEXT,
} from "@/lib/email-editor-blocks";
import { hasSchoolPermission } from "@/lib/school-permissions";
import {
  deleteSequence,
  sequenceDeleteDescription,
  sequenceDeleteErrorMessage,
} from "@/lib/sequence-delete";
import { BUILTIN_SYSTEM_TEMPLATES } from "@/lib/system-email-templates";

type School = {
  id: string;
  name: string;
  subdomain: string;
  permissions?: readonly string[];
  selected?: boolean;
};

type BroadcastEmail = {
  emailId: string;
  subject: string;
  content?: unknown;
  delayInMillis: number;
  published: boolean;
};

type BroadcastItem = {
  sequenceId: string;
  id?: string;
  title?: string;
  type: "broadcast" | "sequence";
  status?: "draft" | "active" | "paused" | "completed" | string;
  templateId?: string;
  emails?: BroadcastEmail[];
  entrantsCount?: number;
  report?: {
    broadcast?: { lockedAt?: number | null; sentAt?: number | string | null };
  };
  updatedAt?: string;
};

type SequenceItem = {
  id?: string;
  sequenceId?: string;
  title?: string;
  status: "active" | "draft" | "paused";
  type: string;
  emailsCount?: number;
  entrantsCount?: number;
  createdAt?: string;
};

type TemplateItem = {
  id: string;
  name: string;
  templateId?: string;
  title?: string;
  subject?: string;
  updatedAt?: string;
  content?: Email | null;
  purpose?: "marketing" | "transactional";
};

const MAILS_TABS = ["broadcasts", "sequences", "templates"] as const;
type MailsTab = (typeof MAILS_TABS)[number];

function isMailsTab(value: string): value is MailsTab {
  return MAILS_TABS.includes(value as MailsTab);
}

/** The badge for a broadcast; when it goes out is shown in its own column. */
function getBroadcastStatus(broadcast: BroadcastItem): {
  label: "Draft" | "Scheduled" | "Sending" | "Sent";
  variant: "neutral" | "warning" | "default" | "success";
} {
  const sequenceStatus = String(broadcast.status ?? "").toLowerCase();
  if (sequenceStatus === "completed") return { label: "Sent", variant: "success" };
  if (sequenceStatus === "active") {
    return isBroadcastScheduled(broadcast)
      ? { label: "Scheduled", variant: "warning" }
      : { label: "Sending", variant: "default" };
  }
  return { label: "Draft", variant: "neutral" };
}

async function getResponseError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    details?: { reason?: string };
    message?: string;
    error?: string;
  } | null;
  return body?.details?.reason || body?.message || body?.error || fallback;
}

/** Broadcasts and sequences are listed this many to a page. */
const MAIL_LIST_PAGE_SIZE = 10;

function MailListPagination({
  label,
  page,
  total,
  onPageChange,
}: {
  label: string;
  page: number;
  total: number;
  onPageChange: (page: number) => void;
}) {
  const pageCount = Math.ceil(total / MAIL_LIST_PAGE_SIZE);
  if (pageCount <= 1) return null;
  return (
    <nav className="flex items-center justify-center gap-4" aria-label={label}>
      <Button
        type="button"
        variant="outline"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
      >
        Previous
      </Button>
      <span className="text-sm text-muted-foreground">
        Page {page} of {pageCount}
      </span>
      <Button
        type="button"
        variant="outline"
        disabled={page >= pageCount}
        onClick={() => onPageChange(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}

export default function MailsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const pathTab = pathname.split("/")[2] ?? "broadcasts";
  const selectedTab = isMailsTab(pathTab) ? pathTab : "broadcasts";
  const pageDetails = {
    broadcasts: {
      title: "Broadcasts",
      description: "One-time emails sent immediately or scheduled for later delivery.",
    },
    sequences: {
      title: "Sequences",
      description:
        "Emails that go out on their own when someone buys, joins or gets a tag.",
    },
    templates: {
      title: "Templates",
      description: "Custom layouts and reusable branded marketing email templates.",
    },
  }[selectedTab];

  const [school, setSchool] = useState<School | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Each list remembers its own page; `listTotal` counts the shown list's items.
  const [listPages, setListPages] = useState({ broadcasts: 1, sequences: 1 });
  const [listTotal, setListTotal] = useState(0);
  const listPage = selectedTab === "templates" ? 1 : listPages[selectedTab];
  const changeListPage = (page: number) => {
    if (selectedTab === "templates") return;
    setListPages((pages) => ({ ...pages, [selectedTab]: page }));
  };

  // Broadcasts state
  const [broadcasts, setBroadcasts] = useState<BroadcastItem[]>([]);
  const [newBroadcastOpen, setNewBroadcastOpen] = useState(false);
  const [broadcastSubject, setBroadcastSubject] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("system:blank");
  const [selectedTemplateTitle, setSelectedTemplateTitle] = useState("Blank");
  const [systemTemplates, setSystemTemplates] = useState<SystemTemplateSummary[]>(
    BUILTIN_SYSTEM_TEMPLATES,
  );
  const [savingBroadcast, setSavingBroadcast] = useState(false);
  const [broadcastToDelete, setBroadcastToDelete] = useState<BroadcastItem | null>(
    null,
  );
  const [deletingBroadcast, setDeletingBroadcast] = useState(false);
  const [broadcastDeleteError, setBroadcastDeleteError] = useState<string | null>(null);
  const [sequenceToDelete, setSequenceToDelete] = useState<SequenceItem | null>(null);
  const [deletingSequence, setDeletingSequence] = useState(false);
  const [sequenceDeleteError, setSequenceDeleteError] = useState<string | null>(null);

  // Sequences state
  const [sequences, setSequences] = useState<SequenceItem[]>([]);
  const [newSequenceOpen, setNewSequenceOpen] = useState(false);
  const [sequenceTitle, setSequenceTitle] = useState("");
  const [savingSequence, setSavingSequence] = useState(false);

  // Templates state
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [templateToDelete, setTemplateToDelete] = useState<TemplateItem | null>(null);
  const [deletingTemplate, setDeletingTemplate] = useState(false);
  const [templateDeleteError, setTemplateDeleteError] = useState<string | null>(null);
  const [newTemplateOpen, setNewTemplateOpen] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateSubject, setTemplateSubject] = useState("");
  const [selectedNewTemplateId, setSelectedNewTemplateId] = useState("system:blank");
  const [selectedNewTemplateTitle, setSelectedNewTemplateTitle] = useState("Blank");
  const [savingTemplate, setSavingTemplate] = useState(false);

  const canWriteMails = hasSchoolPermission(school, "contacts:write");

  useEffect(() => {
    if (pathname === "/marketing") {
      router.replace("/marketing/broadcasts", { scroll: false });
    }
  }, [pathname, router]);

  const loadTabData = useCallback(async (selectedSchool: School, tab: MailsTab, page = 1) => {
    setLoading(true);
    setError(null);
    const headers = { "x-school-id": selectedSchool.id };
    try {
      if (tab === "broadcasts") {
        const [res, tmplRes, sysTmplRes] = await Promise.all([
          fetch(
            `/api/v1/school/mails/sequences?type=broadcast&page=${page}&limit=${MAIL_LIST_PAGE_SIZE}`,
            {
              credentials: "include",
              cache: "no-store",
              headers,
            },
          ),
          fetch("/api/v1/school/mails/templates", {
            credentials: "include",
            cache: "no-store",
            headers,
          }).catch(() => null),
          fetch("/api/v1/school/mails/system-templates", {
            credentials: "include",
            cache: "no-store",
            headers,
          }).catch(() => null),
        ]);
        if (res.ok) {
          const data = await res.json();
          const rawItems: any[] = Array.isArray(data)
            ? data
            : Array.isArray(data?.items)
              ? data.items
              : Array.isArray(data?.sequences)
                ? data.sequences
                : Array.isArray(data?.data)
                  ? data.data
                  : [];
          const normalizedBroadcasts: BroadcastItem[] = rawItems.map((item) => ({
            ...item,
            sequenceId: item.sequenceId || item.id || "",
            id: item.id || item.sequenceId || "",
            title: item.title || "Untitled broadcast",
            type: item.type || "broadcast",
            status: item.status || "draft",
            emails: Array.isArray(item.emails)
              ? item.emails.map((e: any) => ({
                  ...e,
                  emailId: e.emailId || e.id || "",
                }))
              : [],
            entrantsCount:
              typeof item.entrantsCount === "number"
                ? item.entrantsCount
                : Array.isArray(item.entrants)
                  ? item.entrants.length
                  : 0,
          }));
          setBroadcasts(normalizedBroadcasts);
          setListTotal(
            typeof data?.total === "number" ? data.total : normalizedBroadcasts.length,
          );
        } else {
          const errData = await res.json().catch(() => null);
          setError(
            errData?.details?.reason || errData?.message || "Failed to load broadcasts",
          );
          setBroadcasts([]);
        }
        if (tmplRes && tmplRes.ok) {
          const tmplData = await tmplRes.json();
          const rawTmpls: any[] = Array.isArray(tmplData)
            ? tmplData
            : Array.isArray(tmplData?.items)
              ? tmplData.items
              : Array.isArray(tmplData?.templates)
                ? tmplData.templates
                : Array.isArray(tmplData?.data)
                  ? tmplData.data
                  : [];
          setTemplates(
            rawTmpls.map((item) => ({
              ...item,
              templateId: item.templateId || item.id || "",
              id: item.id || item.templateId || "",
              title: item.title || item.name || "Untitled Template",
              name: item.name || item.title || "Untitled Template",
            })),
          );
        }
        if (sysTmplRes && sysTmplRes.ok) {
          const sysData = (await sysTmplRes.json()) as {
            items?: Array<{
              templateId: string;
              title: string;
              purpose?: "marketing" | "transactional";
              requiredVariables?: string[];
              content: unknown;
            }>;
          };
          if (sysData.items && sysData.items.length > 0) {
            setSystemTemplates(
              sysData.items.map((item) => ({
                templateId: item.templateId,
                title: item.title,
                description: "",
                purpose: item.purpose ?? "marketing",
                requiredVariables: item.requiredVariables ?? [],
                content: (item.content as unknown as Email) || defaultTemplateEmail,
              })),
            );
          }
        }
      } else if (tab === "sequences") {
        const seqRes = await fetch(
          `/api/v1/school/mails/sequences?type=sequence&page=${page}&limit=${MAIL_LIST_PAGE_SIZE}`,
          {
            credentials: "include",
            cache: "no-store",
            headers,
          },
        );
        if (seqRes.ok) {
          const data = await seqRes.json();
          const rawItems: any[] = Array.isArray(data)
            ? data
            : Array.isArray(data?.items)
              ? data.items
              : Array.isArray(data?.sequences)
                ? data.sequences
                : Array.isArray(data?.data)
                  ? data.data
                  : [];
          const normalizedSequences: SequenceItem[] = rawItems.map((item) => ({
            ...item,
            sequenceId: item.sequenceId || item.id || "",
            id: item.id || item.sequenceId || "",
            title: item.title || "Untitled Sequence",
            status: item.status || "draft",
            type: item.type || "sequence",
            emailsCount:
              item.emailsCount ??
              (Array.isArray(item.emails) ? item.emails.length : undefined),
            entrantsCount:
              typeof item.entrantsCount === "number" ? item.entrantsCount : 0,
          }));
          setSequences(normalizedSequences);
          setListTotal(
            typeof data?.total === "number" ? data.total : normalizedSequences.length,
          );
          return normalizedSequences;
        } else {
          const errData = await seqRes.json().catch(() => null);
          setError(
            errData?.details?.reason || errData?.message || "Failed to load sequences",
          );
          setSequences([]);
        }
      } else if (tab === "templates") {
        const [tmplRes, sysTmplRes] = await Promise.all([
          fetch("/api/v1/school/mails/templates", {
            credentials: "include",
            cache: "no-store",
            headers,
          }),
          fetch("/api/v1/school/mails/system-templates", {
            credentials: "include",
            cache: "no-store",
            headers,
          }).catch(() => null),
        ]);
        if (tmplRes.ok) {
          const data = await tmplRes.json();
          const rawTmpls: any[] = Array.isArray(data)
            ? data
            : Array.isArray(data?.items)
              ? data.items
              : Array.isArray(data?.templates)
                ? data.templates
                : Array.isArray(data?.data)
                  ? data.data
                  : [];
          setTemplates(
            rawTmpls.map((item) => ({
              ...item,
              templateId: item.templateId || item.id || "",
              id: item.id || item.templateId || "",
              title: item.title || item.name || "Untitled Template",
              name: item.name || item.title || "Untitled Template",
            })),
          );
        } else {
          const errData = await tmplRes.json().catch(() => null);
          setError(
            errData?.details?.reason || errData?.message || "Failed to load templates",
          );
          setTemplates([]);
        }
        if (sysTmplRes && sysTmplRes.ok) {
          const sysData = (await sysTmplRes.json()) as {
            items?: Array<{
              templateId: string;
              title: string;
              purpose?: "marketing" | "transactional";
              requiredVariables?: string[];
              content: unknown;
            }>;
          };
          if (sysData.items && sysData.items.length > 0) {
            setSystemTemplates(
              sysData.items.map((item) => ({
                templateId: item.templateId,
                title: item.title,
                description: "",
                purpose: item.purpose ?? "marketing",
                requiredVariables: item.requiredVariables ?? [],
                content: (item.content as unknown as Email) || defaultTemplateEmail,
              })),
            );
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load mailing data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (pathname === "/marketing") return;

    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then(async (body: { items?: School[] }) => {
        const selected =
          body.items?.find((item) => item.selected) ?? body.items?.[0] ?? null;
        setSchool(selected);
        if (selected && hasSchoolPermission(selected, "contacts:read")) {
          await loadTabData(selected, selectedTab, listPage);
        }
      })
      .catch(() => setError("Unable to load school context."))
      .finally(() => setLoading(false));
  }, [loadTabData, listPage, pathname, selectedTab]);

  const shownListLength =
    selectedTab === "broadcasts"
      ? broadcasts.length
      : selectedTab === "sequences"
        ? sequences.length
        : 0;
  useEffect(() => {
    // Deleting the last item of a later page leaves it empty: show the one before.
    if (!loading && selectedTab !== "templates" && listPage > 1 && shownListLength === 0) {
      setListPages((pages) => ({ ...pages, [selectedTab]: listPage - 1 }));
    }
  }, [listPage, loading, selectedTab, shownListLength]);

  const customChooserTemplates: ChooserEmailTemplate[] = useMemo(() => {
    return templates.map((t) => ({
      id: t.id,
      teamId: "",
      templateId: t.id,
      title: t.name || "Untitled template",
      purpose: t.purpose === "transactional" ? "transactional" : "marketing",
      requiredVariables: [],
      content: t.content ?? defaultTemplateEmail,
      createdAt: t.updatedAt ?? "",
      updatedAt: t.updatedAt ?? "",
    }));
  }, [templates]);

  // Broadcast actions
  async function handleCreateBroadcast() {
    if (!school || savingBroadcast) return;
    setSavingBroadcast(true);
    setError(null);
    try {
      const title =
        broadcastSubject.trim() || selectedTemplateTitle || "Untitled broadcast";

      // 1. Create the broadcast sequence on SendLit
      const createRes = await fetch("/api/v1/school/mails/sequences", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          "x-school-id": school.id,
        },
        body: JSON.stringify({
          title,
          type: "broadcast",
          templateId: selectedTemplateId || "system:blank",
        }),
      });
      if (!createRes.ok) {
        throw new Error("Unable to create broadcast.");
      }
      const created = (await createRes.json()) as any;
      const sequenceId = created.sequenceId || created.id;
      if (!sequenceId) {
        throw new Error("Unable to create broadcast: no sequence ID returned.");
      }

      // 2. If subject was provided, update the first email's subject
      const rawEmails: any[] = Array.isArray(created.emails) ? created.emails : [];
      const firstEmail = rawEmails[0];
      const emailId = firstEmail?.emailId || firstEmail?.id;

      if (emailId && broadcastSubject.trim()) {
        await fetch(`/api/v1/school/mails/sequences/${sequenceId}/emails/${emailId}`, {
          method: "PATCH",
          credentials: "include",
          headers: {
            "content-type": "application/json",
            "x-school-id": school.id,
          },
          body: JSON.stringify({
            subject: broadcastSubject.trim(),
            published: true,
          }),
        }).catch(() => null);
      }

      // Prepend to local broadcasts state immediately
      const newBroadcastItem: BroadcastItem = {
        ...created,
        sequenceId,
        id: sequenceId,
        title,
        type: "broadcast",
        status: created.status || "draft",
        emails:
          rawEmails.length > 0
            ? rawEmails.map((e: any) => ({
                ...e,
                emailId: e.emailId || e.id || "",
                subject:
                  e === firstEmail && broadcastSubject.trim()
                    ? broadcastSubject.trim()
                    : e.subject || title,
              }))
            : emailId
              ? [
                  {
                    emailId,
                    subject: broadcastSubject.trim() || title,
                    delayInMillis: 0,
                    published: true,
                  },
                ]
              : [],
      };

      setBroadcasts((prev) => [
        newBroadcastItem,
        ...prev.filter((b) => (b.sequenceId || (b as any).id) !== sequenceId),
      ]);
      setListTotal((total) => total + 1);

      // Reset form
      setBroadcastSubject("");
      setSelectedTemplateId("system:blank");
      setSelectedTemplateTitle("Blank");
      setNewBroadcastOpen(false);

      // Configure the broadcast audience before opening the content editor.
      router.push(`/marketing/broadcasts/${encodeURIComponent(sequenceId)}/edit`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create broadcast.");
    } finally {
      setSavingBroadcast(false);
    }
  }

  function openBroadcastDeleteDialog(broadcast: BroadcastItem) {
    setBroadcastDeleteError(null);
    setBroadcastToDelete(broadcast);
  }

  function closeBroadcastDeleteDialog() {
    if (deletingBroadcast) return;
    setBroadcastToDelete(null);
    setBroadcastDeleteError(null);
  }

  async function handleDeleteBroadcast() {
    const sequenceId = broadcastToDelete?.sequenceId || broadcastToDelete?.id;
    if (!school || !broadcastToDelete || !sequenceId || deletingBroadcast) return;
    setDeletingBroadcast(true);
    setBroadcastDeleteError(null);
    try {
      const response = await fetch(
        `/api/v1/school/mails/sequences/${encodeURIComponent(sequenceId)}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: { "x-school-id": school.id },
        },
      );
      if (!response.ok) {
        throw new Error(
          await getResponseError(response, "Unable to delete broadcast."),
        );
      }
      setBroadcasts((prev) =>
        prev.filter((b) => (b.sequenceId || b.id) !== sequenceId),
      );
      setListTotal((total) => Math.max(0, total - 1));
      setBroadcastToDelete(null);
    } catch (err) {
      setBroadcastDeleteError(
        err instanceof Error ? err.message : "Unable to delete broadcast.",
      );
    } finally {
      setDeletingBroadcast(false);
    }
  }

  // Sequence actions
  async function handleCreateSequence() {
    if (!school || !sequenceTitle.trim() || savingSequence) return;
    setSavingSequence(true);
    setError(null);
    let sequenceCreated = false;
    try {
      const titleToCreate = sequenceTitle.trim();
      const response = await fetch("/api/v1/school/mails/sequences", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          "x-school-id": school.id,
        },
        body: JSON.stringify({ title: titleToCreate, type: "sequence" }),
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => null);
        throw new Error(
          errData?.details?.reason || errData?.message || "Unable to create sequence.",
        );
      }
      const created = await response.json().catch(() => null);
      sequenceCreated = true;
      setSequenceTitle("");
      setNewSequenceOpen(false);

      // Use the refreshed list item as the source of truth for the editor URL,
      // matching the same canonical ID used when opening a row from the table.
      setListPages((pages) => ({ ...pages, sequences: 1 }));
      const refreshedSequences = await loadTabData(school, "sequences");
      const createdId = created?.sequenceId || created?.id;
      const createdSequenceFromId = refreshedSequences?.find(
        (sequence) => sequence.sequenceId === createdId || sequence.id === createdId,
      );
      const createdSequenceFromTitle = refreshedSequences
        ?.filter((sequence) => sequence.title === titleToCreate)
        .sort((left, right) => {
          const leftCreatedAt = Date.parse(left.createdAt ?? "");
          const rightCreatedAt = Date.parse(right.createdAt ?? "");
          return (
            (Number.isFinite(rightCreatedAt) ? rightCreatedAt : 0) -
            (Number.isFinite(leftCreatedAt) ? leftCreatedAt : 0)
          );
        })[0];
      const newSequenceId =
        createdSequenceFromId?.sequenceId || createdSequenceFromTitle?.sequenceId;
      if (!newSequenceId) {
        throw new Error(
          "Sequence was created, but it could not be found in the refreshed sequence list. Return to Sequences and try opening it from there.",
        );
      }
      router.push(`/marketing/sequences/${encodeURIComponent(newSequenceId)}/edit`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : sequenceCreated
            ? "Sequence was created, but it could not be opened. Return to Sequences and open it from there."
            : "Unable to create sequence.",
      );
    } finally {
      setSavingSequence(false);
    }
  }

  async function toggleSequenceStatus(sequence: SequenceItem) {
    if (!school) return;
    const seqId = sequence.sequenceId || sequence.id;
    if (!seqId) return;
    const action = sequence.status === "active" ? "pause" : "start";
    try {
      const response = await fetch(
        `/api/v1/school/mails/sequences/${seqId}/${action}`,
        {
          method: "POST",
          credentials: "include",
          headers: { "x-school-id": school.id },
        },
      );
      if (response.ok) {
        setSequences((prev) =>
          prev.map((s) =>
            (s.sequenceId || s.id) === seqId
              ? { ...s, status: action === "start" ? "active" : "paused" }
              : s,
          ),
        );
      }
    } catch {
      /* ignore */
    }
  }

  function closeSequenceDeleteDialog() {
    if (deletingSequence) return;
    setSequenceToDelete(null);
    setSequenceDeleteError(null);
  }

  async function handleDeleteSequence() {
    const sequenceId = sequenceToDelete?.sequenceId || sequenceToDelete?.id;
    if (!school || !sequenceId || deletingSequence) return;
    setDeletingSequence(true);
    setSequenceDeleteError(null);
    try {
      const { response, paused } = await deleteSequence(
        (method, path) =>
          fetch(`/api/v1/school/mails/sequences/${path}`, {
            method,
            credentials: "include",
            headers: { "x-school-id": school.id },
          }),
        sequenceId,
        sequenceToDelete.status,
      );
      if (!response.ok) {
        if (paused) {
          // It isn't deleted, but it no longer sends: show that in the list.
          const showPaused = (item: SequenceItem): SequenceItem => ({
            ...item,
            status: "paused",
          });
          setSequences((prev) =>
            prev.map((s) => ((s.sequenceId || s.id) === sequenceId ? showPaused(s) : s)),
          );
          setSequenceToDelete((item) => item && showPaused(item));
        }
        const reason = await getResponseError(response, "Unable to delete sequence.");
        throw new Error(sequenceDeleteErrorMessage(reason));
      }
      setSequences((prev) => prev.filter((s) => (s.sequenceId || s.id) !== sequenceId));
      setListTotal((total) => Math.max(0, total - 1));
      setSequenceToDelete(null);
    } catch (err) {
      setSequenceDeleteError(
        err instanceof Error ? err.message : "Unable to delete sequence.",
      );
    } finally {
      setDeletingSequence(false);
    }
  }

  // Template actions
  async function handleCreateTemplate() {
    if (!school || !templateName.trim() || savingTemplate) return;
    setSavingTemplate(true);
    setError(null);
    try {
      const chosenTmpl =
        systemTemplates.find((t) => t.templateId === selectedNewTemplateId) ??
        customChooserTemplates.find((t) => t.templateId === selectedNewTemplateId);
      const content = chosenTmpl?.content ?? defaultTemplateEmail;
      const titleToCreate = templateName.trim();

      const response = await fetch("/api/v1/school/mails/templates", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          "x-school-id": school.id,
        },
        body: JSON.stringify({
          name: titleToCreate,
          title: titleToCreate,
          subject: templateSubject.trim(),
          content,
        }),
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => null);
        throw new Error(
          errData?.details?.reason || errData?.message || "Unable to create template.",
        );
      }
      const created = await response.json().catch(() => null);
      if (created) {
        const normalized: TemplateItem = {
          ...created,
          templateId: created.templateId || created.id || `tmpl_${Date.now()}`,
          id: created.id || created.templateId || `tmpl_${Date.now()}`,
          title: created.title || created.name || titleToCreate,
          name: created.name || created.title || titleToCreate,
        };
        setTemplates((prev) => [
          normalized,
          ...prev.filter(
            (t) => (t.templateId || t.id) !== (normalized.templateId || normalized.id),
          ),
        ]);
      }
      setTemplateName("");
      setTemplateSubject("");
      setSelectedNewTemplateId("system:blank");
      setSelectedNewTemplateTitle("Blank");
      setNewTemplateOpen(false);
      await loadTabData(school, "templates");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create template.");
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleDuplicateTemplate(templateId: string) {
    if (!school) return;
    try {
      const response = await fetch(
        `/api/v1/school/mails/templates/${templateId}/duplicate`,
        {
          method: "POST",
          credentials: "include",
          headers: { "x-school-id": school.id },
        },
      );
      if (response.ok) {
        await loadTabData(school, "templates");
      }
    } catch {
      /* ignore */
    }
  }

  function openTemplateDeleteDialog(template: TemplateItem) {
    setTemplateDeleteError(null);
    setTemplateToDelete(template);
  }

  function closeTemplateDeleteDialog() {
    if (deletingTemplate) return;
    setTemplateToDelete(null);
    setTemplateDeleteError(null);
  }

  async function handleDeleteTemplate() {
    if (!school || !templateToDelete || deletingTemplate) return;
    setDeletingTemplate(true);
    setTemplateDeleteError(null);
    try {
      const response = await fetch(
        `/api/v1/school/mails/templates/${encodeURIComponent(templateToDelete.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: { "x-school-id": school.id },
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
          details?: { reason?: string };
        } | null;
        throw new Error(
          body?.details?.reason || body?.message || "Unable to delete template.",
        );
      }
      setTemplates((prev) => prev.filter((t) => t.id !== templateToDelete.id));
      setTemplateToDelete(null);
    } catch (caught) {
      setTemplateDeleteError(
        caught instanceof Error ? caught.message : "Unable to delete template.",
      );
    } finally {
      setDeletingTemplate(false);
    }
  }

  if (school && !hasSchoolPermission(school, "contacts:read")) {
    return <RestrictedPage title={pageDetails.title} permission="contacts:read" />;
  }

  return (
    <AuthGate>
      <div className="page-shell">
        <MailingAddressGate schoolId={school?.id ?? null}>
        <PageHeader
          title={pageDetails.title}
          description={pageDetails.description}
          action={
            canWriteMails ? (
              <div className="flex items-center gap-2">
                {selectedTab === "broadcasts" ? (
                  <Button size="sm" onClick={() => setNewBroadcastOpen(true)}>
                    <Plus className="size-4 mr-1" />
                    New broadcast
                  </Button>
                ) : null}
                {selectedTab === "sequences" ? (
                  <Button size="sm" onClick={() => setNewSequenceOpen(true)}>
                    <Plus className="size-4 mr-1" />
                    New sequence
                  </Button>
                ) : null}
                {selectedTab === "templates" ? (
                  <Button size="sm" onClick={() => setNewTemplateOpen(true)}>
                    <Plus className="size-4 mr-1" />
                    New template
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
        />

        <EmailDeliveryNotice schoolId={school?.id ?? null} />

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        {selectedTab === "broadcasts" ? (
          loading && broadcasts.length === 0 ? (
            <CourseLitLoading label="Loading broadcasts…" className="min-h-64" />
          ) : broadcasts.length === 0 ? (
            <EmptyState
              icon={Radio}
              title="No broadcasts yet"
              description="Send a one-time announcement, newsletter, or update to your audience."
              action={
                canWriteMails ? (
                  <Button onClick={() => setNewBroadcastOpen(true)}>
                    <Plus className="size-4" />
                    New broadcast
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Table className="min-w-[720px]">
              <TableCaption>Email broadcasts</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead title="When the broadcast went out, or is scheduled to">Sent</TableHead>
                  <TableHead title="Recipients captured for this broadcast">Recipients</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {broadcasts.map((b) => {
                  const broadcastId = b.sequenceId || (b as any).id || "";
                  const status = getBroadcastStatus(b);
                  const subject = b.emails?.[0]?.subject || "No subject";
                  const delivery = getBroadcastDelivery(b);

                  return (
                    <TableRow
                      key={broadcastId}
                      className={canWriteMails ? "cursor-pointer" : undefined}
                      onClick={
                        canWriteMails
                          ? () =>
                              router.push(
                                `/marketing/broadcasts/${encodeURIComponent(broadcastId)}/edit`,
                              )
                          : undefined
                      }
                    >
                      <TableCell className="min-w-0">
                        <Link
                          href={`/marketing/broadcasts/${encodeURIComponent(broadcastId)}/edit`}
                          onClick={(event) => event.stopPropagation()}
                          className="block max-w-[36rem] truncate font-medium hover:underline"
                          title={b.title || "Untitled Broadcast"}
                        >
                          {b.title || "Untitled Broadcast"}
                        </Link>
                        <p
                          className="mt-0.5 max-w-[36rem] truncate text-xs text-muted-foreground"
                          title={subject}
                        >
                          {subject}
                        </p>
                      </TableCell>
                      <TableCell>
                        <Badge variant={status.variant}>{status.label}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {delivery.kind === "none" ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className="flex flex-col">
                            <span className="flex items-center gap-1.5">
                              {delivery.kind === "sent" ? null : (
                                <Clock className="size-3.5 text-muted-foreground" />
                              )}
                              {delivery.at.toLocaleString()}
                            </span>
                            {delivery.kind === "scheduled" ? (
                              <span className="text-xs text-muted-foreground">
                                Scheduled
                              </span>
                            ) : delivery.kind === "saved" ? (
                              <span className="text-xs text-muted-foreground">
                                Time saved, not scheduled
                              </span>
                            ) : null}
                          </span>
                        )}
                      </TableCell>
                      <TableCell
                        className="tabular-nums"
                        title="Recipients captured for this broadcast"
                      >
                        {b.entrantsCount ?? 0}
                      </TableCell>
                      <TableCell className="text-right">
                        {canWriteMails ? (
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={(event) => {
                                event.stopPropagation();
                                openBroadcastDeleteDialog(b);
                              }}
                              aria-label="Delete broadcast"
                              title="Delete broadcast"
                            >
                              <Trash2 className="size-4 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )
        ) : null}
        {selectedTab === "broadcasts" && broadcasts.length > 0 ? (
          <MailListPagination
            label="Broadcast pages"
            page={listPage}
            total={listTotal}
            onPageChange={changeListPage}
          />
        ) : null}

        {selectedTab === "sequences" ? (
          loading && sequences.length === 0 ? (
            <CourseLitLoading label="Loading sequences…" className="min-h-64" />
          ) : sequences.length === 0 ? (
            <EmptyState
              icon={Layers}
              title="No sequences yet"
              description="Automate welcome series, course onboarding, or re-engagement flows."
              action={
                canWriteMails ? (
                  <Button onClick={() => setNewSequenceOpen(true)}>
                    <Plus className="size-4" />
                    New sequence
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Table className="min-w-[720px]">
              <TableCaption>Email sequences</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Emails</TableHead>
                  <TableHead title="Contacts currently enrolled in the sequence">
                    In sequence now
                  </TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sequences.map((seq) => {
                  const seqId = seq.sequenceId || seq.id || "";
                  return (
                    <TableRow
                      key={seqId}
                      className="cursor-pointer"
                      onClick={() =>
                        router.push(
                          `/marketing/sequences/${encodeURIComponent(seqId)}/edit`,
                        )
                      }
                    >
                      <TableCell>
                        <Link
                          href={`/marketing/sequences/${encodeURIComponent(seqId)}/edit`}
                          onClick={(event) => event.stopPropagation()}
                          className="block max-w-[36rem] truncate font-medium hover:underline"
                          title={seq.title || "Untitled Sequence"}
                        >
                          {seq.title || "Untitled Sequence"}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            seq.status === "active"
                              ? "success"
                              : seq.status === "paused"
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {seq.status.charAt(0).toUpperCase() + seq.status.slice(1)}
                        </Badge>
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {seq.emailsCount ?? 0}
                      </TableCell>
                      <TableCell
                        className="tabular-nums"
                        title="Contacts currently enrolled in this sequence"
                      >
                        {seq.entrantsCount ?? 0}
                      </TableCell>
                      <TableCell className="text-right">
                        {canWriteMails ? (
                          <div
                            className="flex items-center justify-end gap-1"
                            onClick={(event) => event.stopPropagation()}
                          >
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void toggleSequenceStatus(seq)}
                              aria-label={
                                seq.status === "active"
                                  ? "Pause sequence"
                                  : "Activate sequence"
                              }
                              title={
                                seq.status === "active"
                                  ? "Pause sequence"
                                  : "Activate sequence"
                              }
                            >
                              {seq.status === "active" ? (
                                <Pause className="size-4 text-muted-foreground" />
                              ) : (
                                <Play className="size-4 text-primary" />
                              )}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setSequenceDeleteError(null);
                                setSequenceToDelete(seq);
                              }}
                              aria-label="Delete sequence"
                              title="Delete sequence"
                            >
                              <Trash2 className="size-4 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )
        ) : null}
        {selectedTab === "sequences" && sequences.length > 0 ? (
          <MailListPagination
            label="Sequence pages"
            page={listPage}
            total={listTotal}
            onPageChange={changeListPage}
          />
        ) : null}

        {selectedTab === "templates" ? (
          loading && templates.length === 0 ? (
            <CourseLitLoading label="Loading templates…" className="min-h-64" />
          ) : templates.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No templates yet"
              description="Design templates to keep your email styling consistent across campaigns."
              action={
                canWriteMails ? (
                  <Button onClick={() => setNewTemplateOpen(true)}>
                    <Plus className="size-4" />
                    New template
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              {templates.map((tmpl) => (
                <Card key={tmpl.id} className="relative">
                  <Link
                    href={`/marketing/templates/${encodeURIComponent(tmpl.id)}/edit`}
                    aria-label={`Edit email template ${tmpl.name}`}
                    className="absolute inset-0 z-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  />
                  <CardHeader className="pointer-events-none relative z-10 px-4 pb-2">
                    <CardTitle className="text-base">{tmpl.name}</CardTitle>
                    {tmpl.subject ? (
                      <CardDescription>Subject: {tmpl.subject}</CardDescription>
                    ) : null}
                  </CardHeader>
                  <CardContent className="space-y-3 px-4 pt-0">
                    <div className="pointer-events-none relative z-10">
                      {selectedTab === "templates" ? (
                        tmpl.content ? (
                          <EmailPreview
                            blocks={MARKETING_EMAIL_BLOCKS}
                            renderContext={MARKETING_PREVIEW_CONTEXT}
                            key={`${tmpl.id}-${tmpl.updatedAt ?? ""}`}
                            content={tmpl.content}
                            className="w-full"
                            iframeTitle={`${tmpl.name} preview`}
                          />
                        ) : (
                          <div className="flex h-60 items-center justify-center rounded-md border bg-muted/20 text-sm text-muted-foreground">
                            Preview unavailable
                          </div>
                        )
                      ) : null}
                    </div>
                    {canWriteMails ? (
                      <div className="relative z-20 flex items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Duplicate email template ${tmpl.name}`}
                          title="Duplicate"
                          onClick={() => void handleDuplicateTemplate(tmpl.id)}
                        >
                          <Copy className="size-4" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete email template ${tmpl.name}`}
                          title="Delete"
                          onClick={() => openTemplateDeleteDialog(tmpl)}
                        >
                          <Trash2 className="size-4 text-muted-foreground hover:text-destructive" />
                        </Button>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              ))}
            </div>
          )
        ) : null}

        <DocsResources area={selectedTab} />
        {/* New Broadcast Dialog */}
        <Dialog open={newBroadcastOpen} onOpenChange={setNewBroadcastOpen}>
          <DialogContent className="w-[95vw] sm:max-w-4xl md:max-w-5xl lg:max-w-6xl xl:max-w-7xl max-h-[92vh] flex flex-col p-0 overflow-hidden">
            <DialogHeader className="px-6 pt-6 pb-2">
              <DialogTitle>New broadcast</DialogTitle>
              <DialogDescription>
                Enter a subject and choose a starting template for your broadcast.
              </DialogDescription>
            </DialogHeader>

            <div className="flex-1 overflow-y-auto px-6 py-2 space-y-6">
              <div className="space-y-1.5">
                <Label htmlFor="broadcast-subject">Subject</Label>
                <Input
                  id="broadcast-subject"
                  placeholder="e.g. Exciting news and course releases this month"
                  value={broadcastSubject}
                  onChange={(e) => setBroadcastSubject(e.target.value)}
                  disabled={savingBroadcast}
                  autoFocus
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Choose a template</Label>
                  {selectedTemplateTitle ? (
                    <span className="text-xs text-muted-foreground">
                      Selected:{" "}
                      <strong className="font-semibold text-foreground">
                        {selectedTemplateTitle}
                      </strong>
                    </span>
                  ) : null}
                </div>

                <div className="rounded-lg border bg-muted/20 p-4">
                  <TemplateChooser
                    purpose="marketing"
                    previewBlocks={MARKETING_EMAIL_BLOCKS}
                    previewRenderContext={MARKETING_PREVIEW_CONTEXT}
                    systemTemplates={systemTemplates}
                    templates={customChooserTemplates}
                    onSelect={(choice) => {
                      setSelectedTemplateId(choice.templateId);
                      setSelectedTemplateTitle(choice.title);
                    }}
                  />
                </div>
              </div>
            </div>

            <DialogFooter className="px-6 py-4 border-t bg-muted/10">
              <Button
                type="button"
                variant="outline"
                onClick={() => setNewBroadcastOpen(false)}
                disabled={savingBroadcast}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void handleCreateBroadcast()}
                disabled={savingBroadcast}
              >
                {savingBroadcast ? "Creating…" : "Start editing"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* New Sequence Dialog */}
        <Dialog open={newSequenceOpen} onOpenChange={setNewSequenceOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>New automated sequence</DialogTitle>
              <DialogDescription>
                Create a drip sequence that automatically emails contacts based on
                triggers.
              </DialogDescription>
            </DialogHeader>
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreateSequence();
              }}
            >
              <div className="space-y-4 py-2">
                <div className="space-y-1.5">
                  <Label htmlFor="seq-title">Sequence title *</Label>
                  <Input
                    id="seq-title"
                    placeholder="e.g. New Student Onboarding"
                    value={sequenceTitle}
                    onChange={(e) => setSequenceTitle(e.target.value)}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setNewSequenceOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={!sequenceTitle.trim() || savingSequence}
                >
                  {savingSequence ? "Creating…" : "Create"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* New Template Dialog */}
        <Dialog open={newTemplateOpen} onOpenChange={setNewTemplateOpen}>
          <DialogContent className="w-[95vw] sm:max-w-4xl md:max-w-5xl lg:max-w-6xl xl:max-w-7xl max-h-[92vh] flex flex-col p-0 overflow-hidden">
            <DialogHeader className="px-6 pt-6 pb-2">
              <DialogTitle>New template</DialogTitle>
              <DialogDescription>
                Enter a template name and choose a starting template.
              </DialogDescription>
            </DialogHeader>

            <div className="flex-1 overflow-y-auto px-6 py-2 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="tmpl-name">Template name *</Label>
                  <Input
                    id="tmpl-name"
                    placeholder="e.g. Weekly Digest"
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    disabled={savingTemplate}
                    autoFocus
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="tmpl-subj">Default subject</Label>
                  <Input
                    id="tmpl-subj"
                    placeholder="e.g. Your Weekly Digest"
                    value={templateSubject}
                    onChange={(e) => setTemplateSubject(e.target.value)}
                    disabled={savingTemplate}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Choose a template</Label>
                  {selectedNewTemplateTitle ? (
                    <span className="text-xs text-muted-foreground">
                      Selected:{" "}
                      <strong className="font-semibold text-foreground">
                        {selectedNewTemplateTitle}
                      </strong>
                    </span>
                  ) : null}
                </div>

                <div className="rounded-lg border bg-muted/20 p-4">
                  <TemplateChooser
                    purpose="marketing"
                    previewBlocks={MARKETING_EMAIL_BLOCKS}
                    previewRenderContext={MARKETING_PREVIEW_CONTEXT}
                    systemTemplates={systemTemplates}
                    templates={customChooserTemplates}
                    onSelect={(choice) => {
                      setSelectedNewTemplateId(choice.templateId);
                      setSelectedNewTemplateTitle(choice.title);
                    }}
                  />
                </div>
              </div>
            </div>

            <DialogFooter className="px-6 py-4 border-t bg-muted/10">
              <Button
                type="button"
                variant="outline"
                onClick={() => setNewTemplateOpen(false)}
                disabled={savingTemplate}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void handleCreateTemplate()}
                disabled={!templateName.trim() || savingTemplate}
              >
                {savingTemplate ? "Creating…" : "Create template"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(broadcastToDelete)}
          onOpenChange={(open) => {
            if (!open) closeBroadcastDeleteDialog();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete “{broadcastToDelete?.title}”?</DialogTitle>
              <DialogDescription>
                This will permanently delete this broadcast and its email content. This
                action cannot be undone.
              </DialogDescription>
            </DialogHeader>
            {broadcastDeleteError ? (
              <p role="alert" className="text-sm text-destructive">
                {broadcastDeleteError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeBroadcastDeleteDialog}
                disabled={deletingBroadcast}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => void handleDeleteBroadcast()}
                disabled={deletingBroadcast}
              >
                {deletingBroadcast ? "Deleting…" : "Delete broadcast"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(sequenceToDelete)}
          onOpenChange={(open) => {
            if (!open) closeSequenceDeleteDialog();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                Delete “{sequenceToDelete?.title || "Untitled Sequence"}”?
              </DialogTitle>
              <DialogDescription>
                {sequenceToDelete ? sequenceDeleteDescription(sequenceToDelete) : null}
              </DialogDescription>
            </DialogHeader>
            {sequenceDeleteError ? (
              <p role="alert" className="text-sm text-destructive">
                {sequenceDeleteError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeSequenceDeleteDialog}
                disabled={deletingSequence}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => void handleDeleteSequence()}
                disabled={deletingSequence}
              >
                {deletingSequence ? "Deleting…" : "Delete sequence"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(templateToDelete)}
          onOpenChange={(open) => {
            if (!open) closeTemplateDeleteDialog();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete “{templateToDelete?.name}”?</DialogTitle>
              <DialogDescription>
                This will permanently delete this email template. This action cannot be
                undone.
              </DialogDescription>
            </DialogHeader>
            {templateDeleteError ? (
              <p role="alert" className="text-sm text-destructive">
                {templateDeleteError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeTemplateDeleteDialog}
                disabled={deletingTemplate}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => void handleDeleteTemplate()}
                disabled={deletingTemplate}
              >
                {deletingTemplate ? "Deleting…" : "Delete template"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </MailingAddressGate>
      </div>
    </AuthGate>
  );
}
