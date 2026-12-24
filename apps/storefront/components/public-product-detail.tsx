"use client";

import { checkoutRefusal, useLearnerErrorMessage } from "@/lib/learner-errors";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import type { ThemeStyle } from "@frontlit/page-builder/models";
import type { MediaRef } from "@courselit/api-contract";
import { Caption, Header1, Text2 } from "@frontlit/page-builder/primitives";
import { type TextEditorContent, TextRenderer } from "@frontlit/text-editor";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import { LearnerCard, LearnerCardImage } from "@/components/themed-page-builder";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { learnerHeaders } from "@/lib/school";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";
import {
  ProductCurriculumBlock,
  type ProductPlan,
  ProductPurchaseBlock,
} from "./product-page-blocks";

type PublicProduct = {
  id: string;
  slug: string;
  kind: "course" | "download";
  title: string;
  description: string;
  enrolled: boolean;
  featuredImage: MediaRef | null;
  sections: Array<{ id: string; title: string }>;
  lessons: Array<{
    id: string;
    title: string;
    status: string;
    sectionId: string | null;
    requiresEnrollment: boolean;
  }>;
};

function ProductDescription({ value, theme }: { value: string; theme: ThemeStyle }) {
  const labels = useTextEditorLabels();
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as TextEditorContent;
    if (parsed.type === "doc" && Array.isArray(parsed.content)) {
      return (
        <TextRenderer
          json={parsed}
          theme={theme}
          className="lesson-rich-text"
          labels={labels}
        />
      );
    }
  } catch {
    // Descriptions created before rich-text support are plain strings.
  }
  return <Text2 theme={theme}>{value}</Text2>;
}

export function PublicProductDetail({ productId }: { productId: string }) {
  const theme = useSchoolThemeStyle();
  const schoolId = useSchoolId();
  const t = useTranslations("catalog");
  const errorText = useLearnerErrorMessage();
  const [product, setProduct] = useState<PublicProduct | null>(null);
  const [plans, setPlans] = useState<ProductPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void Promise.all([
      fetch(publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}`), {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      }),
      fetch(publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}/plans`), {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      }),
    ])
      .then(async ([productResponse, plansResponse]) => {
        if (!active) return;
        if (!productResponse.ok) {
          setError(t("product.unavailable"));
          return;
        }
        setProduct((await productResponse.json()) as PublicProduct);
        if (plansResponse.ok) {
          const body = (await plansResponse.json()) as { items?: ProductPlan[] };
          setPlans(body.items ?? []);
          setSelectedPlanId(null);
        }
      })
      .catch(() => {
        if (active) setError(t("product.loadFailed"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [productId, schoolId, t]);

  async function choosePlan(plan: ProductPlan) {
    setError(null);
    setBusyPlanId(plan.id);
    try {
      const response = await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
        method: "POST",
        credentials: "include",
        headers: learnerHeaders({
          "content-type": "application/json",
        }),
        body: JSON.stringify({ productId, planId: plan.id }),
      });
      if (!response.ok) {
        throw checkoutRefusal(
          response.status,
          await response.json().catch(() => null),
          t("startCheckoutFailed"),
        );
      }
      const body = (await response.json()) as { id?: string };
      if (!body.id) throw new Error(t("createCheckoutFailed"));
      window.location.assign(`/checkout?session=${encodeURIComponent(body.id)}`);
    } catch (caught) {
      setError(errorText(caught, t("continueFailed")));
    } finally {
      setBusyPlanId(null);
    }
  }

  if (loading) return <CourseLitLoading label={t("product.loading")} />;
  if (error || !product) {
    return <Text2 theme={theme}>{error ?? t("product.unavailable")}</Text2>;
  }

  return (
    <div className="flex flex-col gap-16">
      <section id="checkout" className="scroll-mt-24">
        <div className="grid items-center gap-10 md:grid-cols-2">
          {product.featuredImage ? (
            <LearnerCardImage
              theme={theme}
              src={product.featuredImage.thumbnailUrl ?? product.featuredImage.url}
              alt={product.featuredImage.alt || product.title}
              className="aspect-[4/3] w-full border object-cover"
            />
          ) : (
            <LearnerCard className="hidden aspect-[4/3] border-dashed bg-muted/30 p-0 md:block">
              <span aria-hidden />
            </LearnerCard>
          )}
          <div className="flex flex-col items-start gap-4">
            <Caption theme={theme}>
              {product.kind === "course" ? t("course") : t("digitalDownload")}
            </Caption>
            <Header1 theme={theme}>{product.title}</Header1>
            <ProductDescription value={product.description} theme={theme} />
            <ProductPurchaseBlock
              plans={plans}
              theme={theme}
              busyPlanId={busyPlanId}
              selectedPlanId={selectedPlanId}
              onSelectPlan={setSelectedPlanId}
              onChoosePlan={(plan) => void choosePlan(plan)}
              continueHref={
                product.enrolled
                  ? `/course/${encodeURIComponent(product.slug)}/${encodeURIComponent(product.id)}`
                  : undefined
              }
              continueLabel={
                product.kind === "download"
                  ? t("product.openDownload")
                  : t("product.continueLearning")
              }
            />
          </div>
        </div>
      </section>

      {product.kind === "course" ? (
        <ProductCurriculumBlock product={product} theme={theme} />
      ) : null}
      <Link href="/products" className="w-fit">
        <Text2 theme={theme} className="hover:underline">
          {t("product.allProducts")}
        </Text2>
      </Link>
    </div>
  );
}
