"use client";

import { AlertTriangle, BadgeCheck, DollarSign, Info, Package, Save } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { hasConfiguredPaymentProvider } from "@courselit/api-contract/payment-readiness";
import type { TrialCapability } from "@courselit/api-contract/payment-trials";
import { Button } from "@/components/ui/codelit/button";
import { CourseLitLoadingIcon } from "@/components/loading";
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
import { Checkbox } from "@/components/ui/codelit/checkbox";
import { Switch } from "@/components/ui/codelit/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
import {
  formatMoney,
  majorToMinor,
  minorToMajor,
  priceDecimals,
} from "@courselit/api-contract/money";
import {
  type IncludedProductsMode,
  includedProductsBody,
  includedProductsMode,
} from "./included-products";
import { type IncludableProduct, IncludedProductsPicker } from "./included-products-picker";
import type { School, StorefrontPlan } from "./product-types";
import {
  type PlanResourceKind,
  planNamePlaceholder,
} from "@/lib/plan-name-placeholder";
import {
  initialTrialForm,
  planTrialCapability,
  type TrialFormState,
  trialBody,
  trialControls,
} from "@/lib/plan-trial";

export type PlanRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

type PaymentPlanDialogProps = {
  createPath: string;
  planPath: (planId: string) => string;
  school: School;
  plan: StorefrontPlan | null;
  open: boolean;
  request: PlanRequest;
  onOpenChange: (open: boolean) => void;
  onSaved: (plan: StorefrontPlan) => Promise<void> | void;
  entityLabel?: "product" | "community";
  /** Plan type preselected when creating a new plan. */
  initialKind?: StorefrontPlan["kind"];
  /** What the plan sells, for the plan-name example. */
  resourceKind?: PlanResourceKind;
  /** Community plans: new members need approval, so trials can't be turned on. */
  communityRequiresApproval?: boolean;
};

type PlanKind = StorefrontPlan["kind"];
type PaymentProvider = "stripe" | "razorpay";

export type PaymentSettings = {
  provider?: PaymentProvider | null;
  stripe?: {
    publishableKey?: string;
    secretConfigured?: boolean;
  };
  razorpay?: {
    keyId?: string;
    secretConfigured?: boolean;
  };
  /** What the selected provider can do for free trials. */
  trials?: TrialCapability;
};

const NO_TRIALS: TrialCapability = { supported: false, reason: "no_payment_provider" };

/** The same rule the API enforces before it saves a paid plan. */
export { hasConfiguredPaymentProvider };

function initialAmount(plan: StorefrontPlan | null, currency: string) {
  if (!plan) return "0";
  const amount =
    plan.kind === "one_time"
      ? plan.oneTimeAmount
      : plan.kind === "installment"
        ? plan.emiAmount
        : plan.kind === "subscription"
          ? plan.billingInterval === "year"
            ? plan.subscriptionYearlyAmount
            : plan.subscriptionMonthlyAmount
          : null;
  return (amount ?? minorToMajor(plan.amountMinor, currency)).toFixed(
    priceDecimals(currency),
  );
}

export function getCurrencySymbol(currency: string) {
  try {
    return (
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
      })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value ?? currency
    );
  } catch {
    return currency;
  }
}

export function MoneyInput({
  id,
  symbol,
  currency,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  symbol: string;
  currency: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  // A step of one smallest chargeable amount: 0.01 for USD, 1 for JPY.
  const step = String(10 ** -priceDecimals(currency));
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        aria-label={`${placeholder} (${currency})`}
        type="number"
        min={step}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      <InputGroupAddon align="inline-start">
        <InputGroupText>{symbol}</InputGroupText>
      </InputGroupAddon>
      <InputGroupAddon align="inline-end">
        <InputGroupText>{currency}</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

export function PaymentPlanDialog({
  createPath,
  planPath,
  school,
  plan,
  open,
  request,
  onOpenChange,
  onSaved,
  entityLabel = "product",
  initialKind = "free",
  resourceKind,
  communityRequiresApproval = false,
}: PaymentPlanDialogProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<PlanKind>("free");
  const [amount, setAmount] = useState("0");
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [installments, setInstallments] = useState("3");
  const [saving, setSaving] = useState(false);
  const [paymentProviderConfigured, setPaymentProviderConfigured] = useState(false);
  const [paymentSettingsLoading, setPaymentSettingsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [includedProducts, setIncludedProducts] = useState<string[]>([]);
  const [includedMode, setIncludedMode] = useState<IncludedProductsMode>("selected");
  const [products, setProducts] = useState<IncludableProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [recommended, setRecommended] = useState(false);
  const [trialCapability, setTrialCapability] = useState<TrialCapability>(NO_TRIALS);
  const [trialForm, setTrialForm] = useState<TrialFormState>(() =>
    initialTrialForm(null),
  );
  const [trialTouched, setTrialTouched] = useState(false);
  const showIncludedProducts = entityLabel === "community";

  useEffect(() => {
    if (!open) return;
    setName(plan?.name ?? "");
    setIncludedProducts(plan?.includedProducts ?? []);
    setIncludedMode(includedProductsMode(plan));
    setDescription(plan?.description ?? "");
    setKind(plan?.kind ?? initialKind);
    setAmount(initialAmount(plan, school.currency || "USD"));
    setInterval(plan?.billingInterval ?? "month");
    setInstallments(String(plan?.installmentCount ?? 3));
    setRecommended(plan?.recommended ?? false);
    setTrialForm(initialTrialForm(plan));
    setTrialTouched(false);
    setError(null);
  }, [open, plan, initialKind, school.currency]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setPaymentProviderConfigured(false);
    setTrialCapability(NO_TRIALS);
    setPaymentSettingsLoading(true);
    void request<PaymentSettings>("/api/v1/school/payment-settings")
      .then((settings) => {
        if (!active) return;
        setPaymentProviderConfigured(hasConfiguredPaymentProvider(settings));
        setTrialCapability(planTrialCapability(settings));
      })
      .catch(() => {
        if (!active) return;
        setPaymentProviderConfigured(false);
        setTrialCapability(NO_TRIALS);
      })
      .finally(() => {
        if (active) setPaymentSettingsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, request]);

  useEffect(() => {
    if (!open || !showIncludedProducts) return;
    let active = true;
    setProductsLoading(true);
    void (async () => {
      const items: IncludableProduct[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ limit: "50" });
        if (cursor) query.set("cursor", cursor);
        const page = await request<{
          items?: IncludableProduct[];
          nextCursor?: string | null;
        }>(`/api/v1/products?${query}`);
        items.push(...(page.items ?? []));
        cursor = page.nextCursor ?? null;
      } while (cursor);
      return items.filter(
        (product) => product.kind === "course" || product.kind === "download",
      );
    })()
      .then((items) => {
        if (active) setProducts(items);
      })
      .catch(() => {
        if (active) setProducts([]);
      })
      .finally(() => {
        if (active) setProductsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, request, showIncludedProducts]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmedName = name.trim();
    const parsedAmount = kind === "free" ? 0 : Number(amount);
    const parsedInstallments = kind === "installment" ? Number(installments) : null;

    if (!trimmedName) {
      setError("Name is required.");
      return;
    }
    if (kind !== "free" && !paymentProviderConfigured) {
      setError("Configure a payment method before creating a paid plan.");
      return;
    }
    if (!Number.isFinite(parsedAmount) || (parsedAmount <= 0 && kind !== "free")) {
      setError("Enter a valid amount greater than zero.");
      return;
    }
    const decimals = priceDecimals(currency);
    const scaled = parsedAmount * 10 ** decimals;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      setError(
        decimals === 0
          ? `${currency} prices are whole numbers.`
          : `Use at most ${decimals} decimal places for ${currency}.`,
      );
      return;
    }
    if (
      kind === "installment" &&
      (typeof parsedInstallments !== "number" ||
        !Number.isInteger(parsedInstallments) ||
        parsedInstallments < 2 ||
        parsedInstallments > 60)
    ) {
      setError("Installments must be a whole number between 2 and 60.");
      return;
    }
    const trialFields = trialBody({
      kind,
      capability: trialCapability,
      form: trialForm,
      hadTrial: Boolean(plan?.trialDays),
      initial: initialTrialForm(plan),
      touched: trialTouched,
      blocked: trialBlocked,
    });
    if ("error" in trialFields) {
      setError(trialFields.error);
      return;
    }

    setSaving(true);
    setError(null);
    const body = {
      name: trimmedName,
      description,
      type: kind === "one_time" ? "onetime" : kind === "installment" ? "emi" : kind,
      kind,
      oneTimeAmount: kind === "one_time" ? Number(parsedAmount) : null,
      emiAmount: kind === "installment" ? Number(parsedAmount) : null,
      emiTotalInstallments: kind === "installment" ? parsedInstallments : null,
      subscriptionMonthlyAmount:
        kind === "subscription" && interval === "month" ? Number(parsedAmount) : null,
      subscriptionYearlyAmount:
        kind === "subscription" && interval === "year" ? Number(parsedAmount) : null,
      amountMinor: majorToMinor(parsedAmount, currency) ?? 0,
      billingInterval:
        // CourseLit's source EMI model is monthly payments without a
        // separately persisted frequency. The API keeps its historical
        // adapter default internally, while subscriptions expose frequency.
        kind === "subscription" ? interval : null,
      installmentCount: kind === "installment" ? parsedInstallments : null,
      ...trialFields.body,
      ...(showIncludedProducts
        ? { ...includedProductsBody(includedMode, includedProducts), recommended }
        : {}),
    };

    try {
      const saved = plan
        ? await request<StorefrontPlan>(planPath(plan.id), {
            method: "PATCH",
            body: JSON.stringify(body),
          })
        : await request<StorefrontPlan>(createPath, {
            method: "POST",
            body: JSON.stringify(body),
          });
      await onSaved(saved);
      onOpenChange(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save the payment plan.",
      );
    } finally {
      setSaving(false);
    }
  }

  const currency = school.currency || "USD";
  const symbol = getCurrencySymbol(currency);
  const paidPlanTypesDisabled = paymentSettingsLoading || !paymentProviderConfigured;
  const trial = trialControls({
    kind,
    capability: trialCapability,
    communityRequiresApproval,
  });
  const trialBlocked = trial.show && trial.blockedReason !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{plan ? "Edit payment plan" : "New payment plan"}</DialogTitle>
          <DialogDescription>
            Configure the basic details and pricing structure for this {entityLabel}.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="space-y-6">
          <section className="space-y-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-medium">
                <Info className="size-4 text-primary" /> Basic Information
              </div>
              <p className="text-sm text-muted-foreground">
                The plan name and description are shown to learners at checkout.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="payment-plan-name">Name</Label>
              <Input
                id="payment-plan-name"
                required
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={planNamePlaceholder(
                  resourceKind ?? (entityLabel === "community" ? "community" : undefined),
                )}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="payment-plan-description">Description</Label>
              <Textarea
                id="payment-plan-description"
                maxLength={2_000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Enter plan description"
              />
            </div>
          </section>

          <section className="space-y-4 border-t pt-6">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-medium">
                <DollarSign className="size-4 text-primary" /> Pricing
              </div>
              <p className="text-sm text-muted-foreground">
                Currency is managed centrally in School settings.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="payment-plan-type">Payment type</Label>
              {paymentSettingsLoading ? (
                <CourseLitLoadingIcon size={14} />
              ) : null}
              <Select
                value={kind}
                onValueChange={(value) => setKind(value as PlanKind)}
              >
                <SelectTrigger id="payment-plan-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="free">Free</SelectItem>
                  <SelectItem value="one_time" disabled={paidPlanTypesDisabled}>
                    One time
                  </SelectItem>
                  <SelectItem value="subscription" disabled={paidPlanTypesDisabled}>
                    Subscription
                  </SelectItem>
                  <SelectItem value="installment" disabled={paidPlanTypesDisabled}>
                    EMI / installments
                  </SelectItem>
                </SelectContent>
              </Select>
              {!paymentSettingsLoading && !paymentProviderConfigured ? (
                <p className="text-xs text-muted-foreground">
                  Configure a payment method in School settings to enable paid plans.
                </p>
              ) : null}
            </div>
            {kind === "one_time" ? (
              <div className="space-y-1.5">
                <Label htmlFor="payment-plan-amount">One-time Amount</Label>
                <MoneyInput
                  id="payment-plan-amount"
                  symbol={symbol}
                  currency={currency}
                  value={amount}
                  onChange={setAmount}
                  placeholder="Enter amount"
                />
              </div>
            ) : null}
            {kind === "subscription" ? (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="payment-plan-interval">Subscription Type</Label>
                  <Select
                    value={interval}
                    onValueChange={(value) => setInterval(value as "month" | "year")}
                  >
                    <SelectTrigger id="payment-plan-interval">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="month">Monthly</SelectItem>
                      <SelectItem value="year">Yearly</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="payment-plan-amount">
                    {interval === "month" ? "Monthly Amount" : "Yearly Amount"}
                  </Label>
                  <MoneyInput
                    id="payment-plan-amount"
                    symbol={symbol}
                    currency={currency}
                    value={amount}
                    onChange={setAmount}
                    placeholder={
                      interval === "month"
                        ? "Enter monthly amount"
                        : "Enter yearly amount"
                    }
                  />
                </div>
                <TrialFields
                  controls={trial}
                  form={trialForm}
                  onChange={(next) => {
                    setTrialForm(next);
                    setTrialTouched(true);
                  }}
                  orphanedTrialDays={
                    // Only once the provider is known: while settings load, or
                    // when they failed to, the trial may be fine.
                    !trial.show &&
                    trialForm.enabled &&
                    !paymentSettingsLoading &&
                    paymentProviderConfigured
                      ? (plan?.trialDays ?? null)
                      : null
                  }
                />
              </div>
            ) : null}
            {kind === "installment" ? (
              <div className="space-y-3">
                <Label>Monthly Payments (All fields required)</Label>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center rounded-md border">
                      <Input
                        id="payment-plan-installments"
                        type="number"
                        min="2"
                        max="60"
                        step="1"
                        value={installments}
                        onChange={(event) => setInstallments(event.target.value)}
                        placeholder="Enter number"
                        className="border-0 focus-visible:ring-0"
                      />
                      <span className="pr-2 text-sm text-muted-foreground">
                        payments
                      </span>
                    </div>
                  </div>
                  <span className="pt-2 text-muted-foreground">×</span>
                  <div className="min-w-0 flex-1">
                    <MoneyInput
                      id="payment-plan-amount"
                      symbol={symbol}
                      currency={currency}
                      value={amount}
                      onChange={setAmount}
                      placeholder="Enter amount"
                    />
                  </div>
                </div>
                <p className="text-sm text-muted-foreground">
                  Total:{" "}
                  <span className="font-medium text-foreground">
                    {formatMoney(
                      (majorToMinor(Number(amount) || 0, currency) ?? 0) *
                        (Number(installments) || 0),
                      currency,
                    )}
                  </span>
                </p>
              </div>
            ) : null}
          </section>

          {showIncludedProducts ? (
            <section className="space-y-4 border-t pt-6">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Package className="size-4 text-primary" /> Included Products
                </div>
                <p className="text-sm text-muted-foreground">
                  Products members on this plan get. Changing this updates current
                  members too.
                </p>
              </div>
              <div
                role="radiogroup"
                aria-label="Included products"
                className="grid gap-2.5 sm:grid-cols-2"
              >
                {(
                  [
                    {
                      value: "all",
                      title: "All products",
                      description:
                        "Every published product, including ones you publish later.",
                    },
                    {
                      value: "selected",
                      title: "Selected products",
                      description: "Only the products you choose.",
                    },
                  ] as const
                ).map((option) => {
                  const on = includedMode === option.value;
                  return (
                    <label
                      key={option.value}
                      className={`flex cursor-pointer items-start gap-3 rounded-[var(--radius)] border px-4 py-3.5 transition-colors ${
                        on ? "border-primary bg-[var(--primary-soft)]" : "hover:border-input"
                      }`}
                    >
                      <input
                        type="radio"
                        name="payment-plan-included-products"
                        className="mt-1 accent-[var(--primary)]"
                        checked={on}
                        onChange={() => setIncludedMode(option.value)}
                      />
                      <span className="flex flex-col gap-0.5">
                        <b className="text-[14.5px] font-semibold">{option.title}</b>
                        <span className="text-[13px] text-muted-foreground">
                          {option.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {includedMode === "selected" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="payment-plan-products">Products</Label>
                  <IncludedProductsPicker
                    id="payment-plan-products"
                    products={products}
                    selected={includedProducts}
                    loading={productsLoading}
                    onChange={setIncludedProducts}
                  />
                  <p className="text-xs text-muted-foreground">
                    {includedProducts.length === 0
                      ? "No products are included with this plan."
                      : "Members on this plan get these products."}
                  </p>
                </div>
              ) : null}
            </section>
          ) : null}

          {showIncludedProducts ? (
            <section className="flex items-start justify-between gap-4 border-t pt-6">
              <div className="space-y-1">
                <Label
                  htmlFor="payment-plan-recommended"
                  className="flex items-center gap-2 font-medium"
                >
                  <BadgeCheck className="size-4 text-primary" /> Recommended
                </Label>
                <p className="text-sm text-muted-foreground">
                  Badge this plan &ldquo;Recommended&rdquo; on the join page. Only one plan
                  can have it.
                </p>
              </div>
              <Switch
                id="payment-plan-recommended"
                checked={recommended}
                onCheckedChange={setRecommended}
              />
            </section>
          ) : null}

          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              aria-label={saving ? "Saving" : "Save"}
              disabled={
                saving ||
                !name.trim() ||
                (kind !== "free" &&
                  (paymentSettingsLoading || !paymentProviderConfigured))
              }
            >
              {saving ? <CourseLitLoadingIcon size={16} /> : <Save className="size-4" />}
              {saving ? null : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TrialFields({
  controls,
  form,
  onChange,
  orphanedTrialDays,
}: {
  controls: ReturnType<typeof trialControls>;
  form: TrialFormState;
  onChange: (form: TrialFormState) => void;
  /** A trial saved earlier that the current provider can't offer. */
  orphanedTrialDays: number | null;
}) {
  if (!controls.show) {
    if (!orphanedTrialDays) return null;
    return (
      <div
        className="flex items-start gap-2 rounded-md bg-[var(--warning-soft)] px-3 py-2.5 text-sm text-[var(--warning)]"
        role="status"
      >
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <div className="space-y-1.5">
          <p>
            This plan has a {orphanedTrialDays}-day free trial your payment provider
            can't offer, so checkout sells it without the trial.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange({ ...form, enabled: false })}
          >
            Remove the trial
          </Button>
        </div>
      </div>
    );
  }
  // A blocked trial can still be turned off, never on.
  const toggleDisabled = controls.blockedReason !== null && !form.enabled;
  return (
    <div className="space-y-3 rounded-[var(--radius)] border p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="payment-plan-trial">Free trial</Label>
          <p className="text-xs text-muted-foreground">
            Learners get access free for a while, then pay. Changes apply to new
            sign-ups only.
          </p>
        </div>
        <Switch
          id="payment-plan-trial"
          checked={form.enabled}
          disabled={toggleDisabled}
          onCheckedChange={(enabled) => onChange({ ...form, enabled })}
        />
      </div>
      {controls.blockedReason ? (
        <p className="text-xs text-muted-foreground" role="note">
          {controls.blockedReason}
        </p>
      ) : null}
      {form.enabled && !controls.blockedReason ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="payment-plan-trial-days">Length (days)</Label>
            <Input
              id="payment-plan-trial-days"
              type="number"
              min="1"
              max={controls.maxDays}
              step="1"
              value={form.days}
              onChange={(event) => onChange({ ...form, days: event.target.value })}
              className="max-w-32"
            />
            <p className="text-xs text-muted-foreground">
              From 1 to {controls.maxDays} days.
            </p>
          </div>
          {controls.showCardOption ? (
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="payment-plan-trial-card"
                className="mt-0.5"
                checked={form.requiresCard}
                onCheckedChange={(checked) =>
                  onChange({ ...form, requiresCard: checked === true })
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor="payment-plan-trial-card">
                  Require a card to start the trial
                </Label>
                <p className="text-xs text-muted-foreground">
                  Without a card, learners who don't add one lose access when the trial
                  ends.
                </p>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
