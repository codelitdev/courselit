"use client";

import { docsUrl } from "@/lib/docs-links";
import {
  Bell,
  Check,
  CheckCircle2,
  Code,
  CreditCard,
  ExternalLink,
  Globe,
  Search,
  Info,
  Key,
  Languages,
  LogIn,
  Mail,
  MailCheck,
  Palette,
  RotateCcw,
  Save,
  HardDrive,
  ScrollText,
  Sparkles,
  Clock,
  Users,
} from "lucide-react";
import type { SchoolPaymentSettings } from "@courselit/api-contract";
import {
  missingPaymentKeys,
  type PaymentKeyField,
  paymentSettingsChanged,
} from "@/lib/payment-keys";
import { NETWORK_ERROR_MESSAGE, responseMessage } from "@/lib/response-message";
import { errorReason, RECENT_AUTHENTICATION_REASON } from "@/lib/sso";
import { RecentSignInDialog } from "@/components/settings/recent-sign-in-dialog";
import {
  type PlatformSectionNavGroup,
  type PlatformSectionNavItem,
  PlatformSectionLayout,
  PlatformTabs,
  PlatformTabsContent,
} from "@courselit/components-library";
import { InlineLoadingScope } from "@/components/loading";
import { ShallowLink } from "@/components/shallow-link";
import { toast } from "sonner";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { PermissionMessage } from "@/components/permission-message";
import { missingSettingsPermission } from "@/lib/school-permissions";
import { AiAssistantSettings } from "@/components/settings/ai-assistant-settings";
import { ApiKeySettings } from "@/components/settings/api-key-settings";
import { AuditLogSettings } from "@/components/settings/audit-log-settings";
import { StorageSettings } from "@/components/settings/storage-settings";
import { TimeZoneSettings } from "@/components/settings/time-zone-settings";
import { BrandingSettings } from "@/components/settings/branding-settings";
import { EmailDeliveryNotice } from "@/components/mails/email-delivery-notice";
import { CheckoutMarketingBoxSettings } from "@/components/mails/checkout-marketing-box-settings";
import { NewsletterSignupSettings } from "@/components/mails/newsletter-signup-settings";
import { MailDeliverySettings } from "@/components/mails/mailing-address-setup";
import { LoginProviderSettings } from "@/components/settings/login-provider-settings";
import { NotificationSettings } from "@/components/settings/notification-settings";
import {
  SettingsCard,
  SettingsCardLoading,
  SettingsSectionLoading,
} from "@/components/settings/settings-card";
import { TeamSettings } from "@/components/settings/team-settings";
import { CodeInjectionSettings } from "@/components/website/code-injection-settings";
import { DomainSettings } from "@/components/website/domain-settings";
import { LanguageSettings } from "@/components/website/language-settings";
import { SearchSettings } from "@/components/website/search-settings";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { CURRENCIES_BY_NAME } from "@/lib/currency-options";

const GENERAL_SETTINGS_TABS = ["payment", "time-zone", "team", "notifications", "login-providers", "api-keys", "ai-assistants", "storage", "audit-log"] as const;
const MAIL_SETTINGS_TABS = ["delivery", "signups"] as const;
const WEBSITE_SETTINGS_TABS = [
  "branding",
  "code-injection",
  "domain",
  "search",
  "language",
] as const;
type SettingsMode = "general" | "website" | "mails";
type SettingsTab =
  | (typeof GENERAL_SETTINGS_TABS)[number]
  | (typeof MAIL_SETTINGS_TABS)[number]
  | (typeof WEBSITE_SETTINGS_TABS)[number];

const PAYMENT_METHODS = [
  { value: "stripe", label: "Stripe" },
  { value: "razorpay", label: "Razorpay" },
] as const;

function isSettingsTab(value: string | null, mode: SettingsMode): value is SettingsTab {
  const tabs =
    mode === "website"
      ? WEBSITE_SETTINGS_TABS
      : mode === "mails"
        ? MAIL_SETTINGS_TABS
        : GENERAL_SETTINGS_TABS;
  return tabs.includes(value as never);
}

type PaymentProvider = NonNullable<SchoolPaymentSettings["provider"]>;

const PROVIDER_LABELS: Record<PaymentProvider, string> = {
  stripe: "Stripe",
  razorpay: "Razorpay",
};

function isPaymentProvider(value: string): value is PaymentProvider {
  return value in PROVIDER_LABELS;
}

/** Whether the saved keys are enough to register a webhook. */
function isConfigured(
  settings: SchoolPaymentSettings[PaymentProvider],
): boolean {
  return settings.secretConfigured;
}

type SchoolItem = {
  id: string;
  name: string;
  currency: string;
  isOwner?: boolean;
  selected?: boolean;
  permissions?: string[];
};


export function SettingsPage({ mode = "general" }: { mode?: SettingsMode }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const pathTab =
    searchParams.get("tab") ??
    (mode === "website"
      ? pathname.split("/")[3] ?? "branding"
      : mode === "mails"
        ? "delivery"
        : pathname.split("/")[2] ?? "payment");
  const requestedTab =
    isSettingsTab(pathTab, mode)
      ? pathTab
      : mode === "website"
        ? "branding"
        : mode === "mails"
          ? "delivery"
          : "payment";
  const pageDetails =
    mode === "website"
      ? {
          title: "Website settings",
          description: "Manage your website branding, domain, code injection, search engine access, and language.",
        }
        : mode === "mails"
          ? {
              title: "Mail settings",
              description: "Set the mailing address used to meet email compliance requirements, and how newsletter signups and buyers are subscribed.",
            }
          : {
              title: "Settings",
              description: "Configure your school, and control who can access it.",
            };

  function selectWebsiteTab(tab: string) {
    if (mode !== "website") return;
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "branding") params.delete("tab");
    else params.set("tab", tab);
    const query = params.toString();
    router.replace(`/website/settings${query ? `?${query}` : ""}`, { scroll: false });
  }

  function selectMailsTab(tab: string) {
    if (mode !== "mails") return;
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "delivery") params.delete("tab");
    else params.set("tab", tab);
    const query = params.toString();
    router.replace(`/marketing/settings${query ? `?${query}` : ""}`, { scroll: false });
  }

  const [currency, setCurrency] = useState("USD");
  const [currencySaving, setCurrencySaving] = useState(false);
  const [currencyError, setCurrencyError] = useState<string | null>(null);
  const [currencySaved, setCurrencySaved] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("");
  const [stripeKey, setStripeKey] = useState("");
  const [stripeSecret, setStripeSecret] = useState("");
  const [razorpayKey, setRazorpayKey] = useState("");
  const [razorpaySecret, setRazorpaySecret] = useState("");
  const [paymentSettings, setPaymentSettings] = useState<SchoolPaymentSettings | null>(null);
  const [webhookRetrying, setWebhookRetrying] = useState(false);
  const [paymentKeyErrors, setPaymentKeyErrors] = useState<
    Partial<Record<PaymentKeyField, string>>
  >({});
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);


  const [schoolId, setSchoolId] = useState<string | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  /** Null until the school loads; the sections then say what is missing. */
  const [permissions, setPermissions] = useState<string[] | null>(null);
  const [canManageSchool, setCanManageSchool] = useState(false);
  const [paymentReauthOpen, setPaymentReauthOpen] = useState(false);
  // Payment settings need commerce:manage. Until the school's permissions
  // load, Payments stays the default so owners don't see the page jump.
  const [canManagePayments, setCanManagePayments] = useState<boolean | null>(null);
  // The same goes for the team (members:read) and login providers (school:read).
  const [canReadMembers, setCanReadMembers] = useState<boolean | null>(null);
  const [canReadSchool, setCanReadSchool] = useState<boolean | null>(null);
  // Sections wait for the school's permissions, and Payments for its saved
  // settings, behind the same loader so nothing shows default values first.
  const [schoolLoaded, setSchoolLoaded] = useState(false);
  const [paymentSettingsLoaded, setPaymentSettingsLoaded] = useState(false);

  const providerSettings = isPaymentProvider(paymentMethod)
    ? paymentSettings?.[paymentMethod]
    : undefined;
  const webhook = providerSettings?.webhook;
  const currencyLocked = paymentSettings?.currencyLocked === true;

  useEffect(() => {
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: SchoolItem[] }) => {
        const items = body.items ?? [];
        const selected = items.find((item) => item.selected) ?? items[0];
        setSchoolLoaded(true);
        if (!selected) {
          setCanManagePayments(false);
          setCanReadMembers(false);
          setCanReadSchool(false);
          return;
        }
        setSchoolId(selected.id);
        setIsOwner(selected.isOwner === true);
        setPermissions(selected.permissions ?? []);
        setCanManageSchool(selected.permissions?.includes("school:write") === true);
        setCanReadMembers(selected.permissions?.includes("members:read") === true);
        setCanReadSchool(selected.permissions?.includes("school:read") === true);
        const paymentsAllowed = selected.permissions?.includes("commerce:manage") === true;
        setCanManagePayments(paymentsAllowed);
        setCurrency(selected.currency || "USD");
        if (!paymentsAllowed) return;
        void fetch("/api/v1/school/payment-settings", {
          credentials: "include",
          cache: "no-store",
          headers: { "x-school-id": selected.id },
        })
          .then((response) => (response.ok ? response.json() : null))
          .then((settings: SchoolPaymentSettings | null) => {
            if (!settings) return;
            setPaymentSettings(settings);
            setPaymentMethod(settings.provider ?? "");
            setStripeKey(settings.stripe?.publishableKey ?? "");
            setRazorpayKey(settings.razorpay?.keyId ?? "");
          })
          .catch(() => {})
          .finally(() => setPaymentSettingsLoaded(true));
      })
      .catch(() => {
        setSchoolLoaded(true);
        setCanManagePayments(false);
        setCanReadMembers(false);
        setCanReadSchool(false);
      });
  }, []);

  /** Whether a payment settings response asks for a recent sign-in. */
  async function needsRecentSignIn(response: Response): Promise<boolean> {
    if (response.status !== 403) return false;
    const body = await response.clone().json().catch(() => null);
    return errorReason(body) === RECENT_AUTHENTICATION_REASON;
  }

  function clearPaymentKeyError(field: PaymentKeyField) {
    setPaymentKeyErrors((errors) => {
      if (!errors[field]) return errors;
      const { [field]: _cleared, ...rest } = errors;
      return rest;
    });
  }

  /** Ask the API to register the provider's webhook again. */
  async function retryWebhook() {
    if (!schoolId || !isPaymentProvider(paymentMethod) || webhookRetrying) return;
    setWebhookRetrying(true);
    try {
      const response = await fetch("/api/v1/school/payment-settings", {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ [paymentMethod]: {} }),
      });
      if (response.ok) setPaymentSettings((await response.json()) as SchoolPaymentSettings);
      else if (await needsRecentSignIn(response)) setPaymentReauthOpen(true);
      else toast.error(await responseMessage(response, "Unable to connect the webhook."));
    } catch {
      toast.error(NETWORK_ERROR_MESSAGE);
    } finally {
      setWebhookRetrying(false);
    }
  }

  async function saveCurrency() {
    if (!schoolId || currencySaving) return;
    setCurrencyError(null);
    setCurrencySaved(false);
    const missingKeys = missingPaymentKeys(
      paymentMethod,
      { stripeKey, stripeSecret, razorpayKey, razorpaySecret },
      paymentSettings,
    );
    setPaymentKeyErrors(missingKeys);
    if (Object.keys(missingKeys).length > 0) return;
    setCurrencySaving(true);
    try {
      const response = await fetch(`/api/v1/schools/${encodeURIComponent(schoolId)}`, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          "x-school-id": schoolId,
        },
        body: JSON.stringify({ currency }),
      });
      const body = (await response.json().catch(() => null)) as {
        currency?: string;
        message?: string;
      } | null;
      if (!response.ok) {
        throw new Error(body?.message ?? "Unable to save the currency.");
      }
      if (body?.currency) setCurrency(body.currency);
      const paymentResponse = await fetch("/api/v1/school/payment-settings", {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          "x-school-id": schoolId,
        },
        body: JSON.stringify({
          provider: paymentMethod || null,
          stripe: paymentMethod === "stripe" ? {
            publishableKey: stripeKey,
            secretKey: stripeSecret,
          } : undefined,
          razorpay: paymentMethod === "razorpay" ? {
            keyId: razorpayKey,
            keySecret: razorpaySecret,
          } : undefined,
        }),
      });
      if (await needsRecentSignIn(paymentResponse)) {
        // Only the currency changed, and that is saved: nothing to repeat.
        const changed = paymentSettingsChanged(
          paymentMethod,
          { stripeKey, stripeSecret, razorpayKey, razorpaySecret },
          paymentSettings,
        );
        if (changed) setPaymentReauthOpen(true);
        else setCurrencySaved(true);
        return;
      }
      if (!paymentResponse.ok) {
        const paymentBody = (await paymentResponse.json().catch(() => null)) as { message?: string } | null;
        throw new Error(paymentBody?.message ?? "Unable to save payment settings.");
      }
      setPaymentSettings((await paymentResponse.json()) as SchoolPaymentSettings);
      setCurrencySaved(true);
    } catch (caught) {
      setCurrencyError(
        caught instanceof Error ? caught.message : "Unable to save the currency.",
      );
    } finally {
      setCurrencySaving(false);
    }
  }

  async function resetPaymentMethod() {
    if (!schoolId || resetting) return;
    setResetting(true);
    setResetError(null);
    try {
      const response = await fetch("/api/v1/school/payment-settings", {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ provider: null }),
      });
      if (await needsRecentSignIn(response)) {
        setResetOpen(false);
        setPaymentReauthOpen(true);
        return;
      }
      if (!response.ok) {
        setResetError(
          await responseMessage(response, "Unable to reset the payment method."),
        );
        return;
      }
      setPaymentSettings((await response.json()) as SchoolPaymentSettings);
      setPaymentMethod("");
      setResetOpen(false);
    } catch {
      setResetError(NETWORK_ERROR_MESSAGE);
    } finally {
      setResetting(false);
    }
  }

  // On a narrow screen, /settings lists the sections and a URL that names one
  // opens it. The section routes (/settings/team) name one too.
  const generalSectionNamed =
    searchParams.has("tab") || (pathname.split("/")[2] ?? "") !== "";
  // Without commerce:manage, Payments is hidden, so open Notifications instead.
  const selectedTab =
    mode === "general" &&
    !generalSectionNamed &&
    requestedTab === "payment" &&
    canManagePayments === false
      ? "notifications"
      : requestedTab;
  const missingPermission =
    mode === "general" && permissions
      ? missingSettingsPermission(selectedTab, { permissions })
      : null;

  function generalSection(
    value: (typeof GENERAL_SETTINGS_TABS)[number],
    label: string,
    icon: ReactNode,
  ): PlatformSectionNavItem {
    return { value, label, icon, href: `/settings?tab=${value}` };
  }

  const generalSectionGroups: PlatformSectionNavGroup[] = [
    {
      key: "general",
      label: "General",
      items: [
        // Reading payment settings needs commerce:manage.
        ...(canManagePayments !== false
          ? [generalSection("payment", "Payments", <CreditCard />)]
          : []),
        // The school's time zone and storage are school settings (school:write).
        ...(canManageSchool
          ? [generalSection("time-zone", "Time zone", <Clock />)]
          : []),
        generalSection("notifications", "Notifications", <Bell />),
        ...(canManageSchool
          ? [generalSection("storage", "Storage", <HardDrive />)]
          : []),
      ],
    },
    {
      key: "access",
      label: "Access & security",
      items: [
        ...(canReadMembers !== false
          ? [generalSection("team", "Team", <Users />)]
          : []),
        ...(canReadSchool !== false
          ? [generalSection("login-providers", "Login providers", <LogIn />)]
          : []),
        // API keys belong to the school; only its owner manages them.
        ...(isOwner ? [generalSection("api-keys", "API keys", <Key />)] : []),
        generalSection("ai-assistants", "AI assistants", <Sparkles />),
        // The audit log is for people who manage the school's settings.
        ...(canManageSchool
          ? [generalSection("audit-log", "Audit log", <ScrollText />)]
          : []),
      ],
    },
  ];

  return (
    <AuthGate>
      <InlineLoadingScope>
      <div className="page-shell">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">{pageDetails.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{pageDetails.description}</p>
        </header>

        {mode === "website" ? (
          <PlatformTabs
            value={selectedTab}
            onValueChange={selectWebsiteTab}
            ariaLabel="Website settings"
            items={[
              { value: "branding", label: "Branding", icon: <Palette className="size-4" /> },
              { value: "code-injection", label: "Code Injection", icon: <Code className="size-4" /> },
              { value: "domain", label: "Domain", icon: <Globe className="size-4" /> },
              { value: "search", label: "Search engines", icon: <Search className="size-4" /> },
              { value: "language", label: "Language", icon: <Languages className="size-4" /> },
            ]}
          >
            <PlatformTabsContent value="branding" className="w-full pt-4">
              <SettingsCard
                icon={<Palette className="size-4 text-muted-foreground" />}
                title="Branding"
                description="Your school's name, subtitle and logo."
              >
                <BrandingSettings />
              </SettingsCard>
            </PlatformTabsContent>
            <PlatformTabsContent value="code-injection" className="w-full pt-4">
              <CodeInjectionSettings />
            </PlatformTabsContent>
            <PlatformTabsContent value="domain" className="w-full pt-4">
              <DomainSettings />
            </PlatformTabsContent>
            <PlatformTabsContent value="search" className="w-full pt-4">
              <SettingsCard
                icon={<Search className="size-4 text-muted-foreground" />}
                title="Search engines"
                description="How search engines treat your site."
              >
                <SearchSettings />
              </SettingsCard>
            </PlatformTabsContent>
            <PlatformTabsContent value="language" className="w-full pt-4">
              <SettingsCard
                icon={<Languages className="size-4 text-muted-foreground" />}
                title="Language"
                description="The language of your site's built-in text."
              >
                <LanguageSettings />
              </SettingsCard>
            </PlatformTabsContent>
          </PlatformTabs>
        ) : null}

        {mode === "mails" ? (
          <PlatformTabs
            value={selectedTab}
            onValueChange={selectMailsTab}
            ariaLabel="Mail settings"
            items={[
                    { value: "delivery", label: "Mail delivery", icon: <Mail className="size-4" /> },
                    {
                      value: "signups",
                      label: "Signups",
                      icon: <MailCheck className="size-4" />,
                    },
                  ]}
          >
          <PlatformTabsContent value="delivery" className="w-full">
          {mode === "mails" && selectedTab === "delivery" ? (
            <div className="space-y-4 pt-4">
              <EmailDeliveryNotice schoolId={schoolId} />
              <SettingsCard
                icon={<Mail className="size-4 text-muted-foreground" />}
                title="Mailing address"
                description="Anti-spam law requires a postal address in every marketing email. It appears in their footer."
              >
                <MailDeliverySettings schoolId={schoolId} />
              </SettingsCard>
            </div>
          ) : null}
          </PlatformTabsContent>

          <PlatformTabsContent value="signups" className="w-full">
          {mode === "mails" && selectedTab === "signups" ? (
            <div className="space-y-4">
              <NewsletterSignupSettings schoolId={schoolId} />
              <CheckoutMarketingBoxSettings schoolId={schoolId} />
            </div>
          ) : null}
          </PlatformTabsContent>
          </PlatformTabs>
        ) : null}

        {mode === "general" ? (
          <PlatformSectionLayout
            groups={generalSectionGroups}
            value={selectedTab}
            mobileView={generalSectionNamed ? "section" : "list"}
            backHref="/settings"
            backLabel="All settings"
            ariaLabel="School settings"
            linkComponent={ShallowLink}
            className="mt-6"
          >
            {!schoolLoaded ? <SettingsSectionLoading /> : null}
            {schoolLoaded ? (
            <>
            {missingPermission ? <PermissionMessage permission={missingPermission} /> : null}
            {mode === "general" && selectedTab === "payment" && canManagePayments === true ? (
              <div className="space-y-6">
              <SettingsCard
                icon={<CreditCard className="size-4 text-muted-foreground" />}
                title="Payments"
                description="Your school's currency and the payment provider learners pay through."
              >
                {!paymentSettingsLoaded ? (
                  <SettingsCardLoading label="Loading payment settings…" />
                ) : (
                <form
                  className="space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveCurrency();
                  }}
                >
                  <div className="space-y-1.5">
                    <Label htmlFor="settings-currency">Currency</Label>
                    <Select
                      value={currency}
                      disabled={currencyLocked}
                      onValueChange={(value) => {
                        setCurrency(value);
                        setCurrencyError(null);
                        setCurrencySaved(false);
                      }}
                    >
                      <SelectTrigger id="settings-currency">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {CURRENCIES_BY_NAME.map((item) => (
                          <SelectItem key={item.isoCode} value={item.isoCode}>
                            {item.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {currencyLocked ? (
                      <p className="text-xs text-muted-foreground">
                        Your school has taken payments, so its currency can no longer be
                        changed.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-end gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <Label htmlFor="settings-payment-method">Payment Method</Label>
                      <Select
                        value={paymentMethod || "none"}
                        onValueChange={(value) => {
                          setPaymentMethod(value === "none" ? "" : value);
                          setPaymentKeyErrors({});
                        }}
                      >
                        <SelectTrigger id="settings-payment-method">
                          <SelectValue placeholder="None" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">None</SelectItem>
                          {PAYMENT_METHODS.map((method) => (
                            <SelectItem key={method.value} value={method.value}>
                              {method.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!paymentMethod}
                      onClick={() => setResetOpen(true)}
                      title="Clear the current payment method and keep saved gateway credentials"
                    >
                      <RotateCcw className="size-4" />
                      Reset
                    </Button>
                  </div>
                  {paymentMethod === "stripe" ? (
                    <>
                      <div className="space-y-1.5">
                        <Label htmlFor="stripe-key">Stripe Publishable Key</Label>
                        <Input
                          id="stripe-key"
                          value={stripeKey}
                          onChange={(event) => {
                            setStripeKey(event.target.value);
                            clearPaymentKeyError("stripePublishableKey");
                          }}
                          aria-invalid={paymentKeyErrors.stripePublishableKey ? true : undefined}
                          aria-describedby={
                            paymentKeyErrors.stripePublishableKey ? "stripe-key-error" : undefined
                          }
                        />
                        {paymentKeyErrors.stripePublishableKey ? (
                          <p id="stripe-key-error" className="text-sm text-destructive">
                            {paymentKeyErrors.stripePublishableKey}
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="stripe-secret">Stripe Secret Key</Label>
                        <Input
                          id="stripe-secret"
                          type="password"
                          autoComplete="off"
                          value={stripeSecret}
                          onChange={(event) => {
                            setStripeSecret(event.target.value);
                            clearPaymentKeyError("stripeSecretKey");
                          }}
                          aria-invalid={paymentKeyErrors.stripeSecretKey ? true : undefined}
                          aria-describedby={
                            paymentKeyErrors.stripeSecretKey ? "stripe-secret-error" : undefined
                          }
                        />
                        {paymentKeyErrors.stripeSecretKey ? (
                          <p id="stripe-secret-error" className="text-sm text-destructive">
                            {paymentKeyErrors.stripeSecretKey}
                          </p>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Stripe&apos;s payment page shows your Stripe account&apos;s public
                        business name. Set it to your school&apos;s name in Stripe under
                        Settings › Business › Public details.
                      </p>
                    </>
                  ) : null}
                  {paymentMethod === "razorpay" ? (
                    <>
                      <div className="space-y-1.5">
                        <Label htmlFor="razorpay-key">Razorpay Key</Label>
                        <Input
                          id="razorpay-key"
                          value={razorpayKey}
                          onChange={(event) => {
                            setRazorpayKey(event.target.value);
                            clearPaymentKeyError("razorpayKeyId");
                          }}
                          aria-invalid={paymentKeyErrors.razorpayKeyId ? true : undefined}
                          aria-describedby={
                            paymentKeyErrors.razorpayKeyId ? "razorpay-key-error" : undefined
                          }
                        />
                        {paymentKeyErrors.razorpayKeyId ? (
                          <p id="razorpay-key-error" className="text-sm text-destructive">
                            {paymentKeyErrors.razorpayKeyId}
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="razorpay-secret">Razorpay Secret Key</Label>
                        <Input
                          id="razorpay-secret"
                          type="password"
                          autoComplete="off"
                          value={razorpaySecret}
                          onChange={(event) => {
                            setRazorpaySecret(event.target.value);
                            clearPaymentKeyError("razorpayKeySecret");
                          }}
                          aria-invalid={paymentKeyErrors.razorpayKeySecret ? true : undefined}
                          aria-describedby={
                            paymentKeyErrors.razorpayKeySecret ? "razorpay-secret-error" : undefined
                          }
                        />
                        {paymentKeyErrors.razorpayKeySecret ? (
                          <p id="razorpay-secret-error" className="text-sm text-destructive">
                            {paymentKeyErrors.razorpayKeySecret}
                          </p>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                  <div className="flex items-center gap-3">
                    <Button type="submit" disabled={!schoolId || currencySaving}>
                      {currencySaving ? "Saving…" : "Save"}
                    </Button>
                    {currencySaved ? (
                      <p className="text-sm text-muted-foreground" role="status">
                        Currency saved.
                      </p>
                    ) : null}
                    {currencyError ? (
                      <p className="text-sm text-destructive" role="alert">
                        {currencyError}
                      </p>
                    ) : null}
                  </div>
                </form>
                )}
              </SettingsCard>
              {isPaymentProvider(paymentMethod) && webhook ? (
                <Card>
                  <CardHeader>
                    <CardTitle>Payment confirmation webhook</CardTitle>
                    <CardDescription className="flex items-start gap-2">
                      <Info className="mt-0.5 size-4 shrink-0" />
                      <span>
                        CourseLit sets this up on your {PROVIDER_LABELS[paymentMethod]} account
                        when you save your keys.{" "}
                        <a
                          className="underline"
                          href={docsUrl("settings/payments")}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Documentation
                        </a>
                        .
                      </span>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {webhook.connected ? (
                      <p className="flex items-start gap-2 text-sm" role="status">
                        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                        <span>
                          Connected. {PROVIDER_LABELS[paymentMethod]} sends payment
                          events to <code className="break-all text-xs">{webhook.url}</code>
                        </span>
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <p
                          className={webhook.error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
                          role={webhook.error ? "alert" : undefined}
                        >
                          {webhook.error ??
                            "Not connected yet. Save your keys to connect it."}
                        </p>
                        {webhook.error && providerSettings && isConfigured(providerSettings) ? (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={webhookRetrying}
                            onClick={() => void retryWebhook()}
                          >
                            {webhookRetrying ? "Connecting…" : "Try again"}
                          </Button>
                        ) : null}
                      </div>
                    )}
                  </CardContent>
                </Card>
              ) : null}
              </div>
            ) : null}
            {mode === "general" && selectedTab === "time-zone" && canManageSchool ? (
              <div className="w-full">
                <SettingsCard
                  icon={<Clock className="size-4 text-muted-foreground" />}
                  title="Time zone"
                  description="Your school's default time zone."
                >
                  <TimeZoneSettings schoolId={schoolId} />
                </SettingsCard>
              </div>
            ) : null}
            {mode === "general" && selectedTab === "notifications" ? (
              <div className="w-full">
                <NotificationSettings schoolId={schoolId} />
              </div>
            ) : null}
            {mode === "general" && selectedTab === "storage" && canManageSchool ? (
              <div className="w-full">
                <SettingsCard
                  icon={<HardDrive className="size-4 text-muted-foreground" />}
                  title="Storage"
                  description="How much learners can upload."
                >
                  <StorageSettings schoolId={schoolId} />
                </SettingsCard>
              </div>
            ) : null}
            {mode === "general" && selectedTab === "team" && canReadMembers === true ? (
              <div className="w-full">
                <TeamSettings schoolId={schoolId} />
              </div>
            ) : null}
            {mode === "general" && selectedTab === "login-providers" && canReadSchool === true ? (
              <div className="w-full">
                <LoginProviderSettings />
              </div>
            ) : null}
            {mode === "general" && selectedTab === "api-keys" && isOwner ? (
              <div className="w-full">
                <ApiKeySettings schoolId={schoolId} />
              </div>
            ) : null}
            {mode === "general" && selectedTab === "ai-assistants" ? (
              <div className="w-full">
                <AiAssistantSettings />
              </div>
            ) : null}
            {mode === "general" && selectedTab === "audit-log" && canManageSchool ? (
              <div className="w-full">
                <SettingsCard
                  icon={<ScrollText className="size-4 text-muted-foreground" />}
                  title="Audit log"
                  description="Who changed what in your school, newest first."
                >
                  <AuditLogSettings schoolId={schoolId} />
                </SettingsCard>
              </div>
            ) : null}
            {!missingPermission ? <DocsResources area={`settings-${selectedTab}`} /> : null}
            </>
            ) : null}
          </PlatformSectionLayout>
        ) : null}
        {mode === "general" ? null : <DocsResources area={`settings-${selectedTab}`} />}

        <RecentSignInDialog
          open={paymentReauthOpen}
          onOpenChange={setPaymentReauthOpen}
          description="Changing how your school takes payments needs a recent sign-in. Sign in again, then repeat the change."
        />
        <Dialog
          open={resetOpen}
          onOpenChange={(open) => {
            if (resetting) return;
            setResetError(null);
            setResetOpen(open);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Reset payment method?</DialogTitle>
              <DialogDescription>
                After reset, all paid plans of all products will fail at checkout with
                an error. Free plans will keep on working.
              </DialogDescription>
            </DialogHeader>
            {resetError ? (
              <p className="text-sm text-destructive" role="alert">
                {resetError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={resetting}
                onClick={() => {
                  setResetError(null);
                  setResetOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={resetting}
                onClick={() => void resetPaymentMethod()}
              >
                {resetting ? "Resetting…" : "Reset"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      </InlineLoadingScope>
    </AuthGate>
  );
}

export default SettingsPage;
