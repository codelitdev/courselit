"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { CourseLitBadgeStrip } from "@/components/courselit-badge";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import { useSignedInVisitor } from "@/components/use-header-account";
import {
  LearnerButton as Button,
  LearnerCardImage,
  LearnerHeader1,
  LearnerHeader2,
  LearnerHeader3,
  LearnerText2,
} from "@/components/themed-page-builder";

type Certificate = {
  id: string;
  verificationId: string;
  schoolName: string;
  learnerName: string;
  productTitle: string;
  issuedAt: string;
  title: string;
  subtitle: string;
  description: string;
  signatureName: string;
  signatureDesignation: string | null;
  signatureImageUrl: string | null;
  logoUrl: string | null;
};

export default function CertificateVerificationPage() {
  const t = useTranslations("certificates");
  const format = useFormatter();
  const params = useParams<{ verificationId: string }>();
  const schoolId = useSchoolId();
  const [certificate, setCertificate] = useState<Certificate | null>(null);
  const [state, setState] = useState<"loading" | "found" | "missing">("loading");
  const signedIn = useSignedInVisitor();

  useEffect(() => {
    void fetch(
      publicApiPath(
        schoolId,
        `/certificates/${encodeURIComponent(params.verificationId)}`,
      ),
      { cache: "no-store" },
    ).then(async (response) => {
      if (!response.ok) {
        setState("missing");
        return;
      }
      setCertificate((await response.json()) as Certificate);
      setState("found");
    });
  }, [schoolId, params.verificationId]);

  return (
    <main className="certificate-page">
      <header className="certificate-toolbar">
        <div>
          {certificate ? (
            <LearnerText2 className="font-semibold">
              {certificate.schoolName}
            </LearnerText2>
          ) : null}
          <LearnerText2 className="text-muted-foreground">
            {t("verification")}
          </LearnerText2>
        </div>
        <div className="flex items-center gap-4">
          {signedIn ? null : (
            <Link
              href="/login"
              className="text-sm font-medium text-primary hover:underline"
            >
              {t("learnerSignIn")}
            </Link>
          )}
          {state === "found" ? (
            <Button type="button" onClick={() => window.print()}>
              {t("print")}
            </Button>
          ) : null}
        </div>
      </header>
      <section className="certificate-sheet">
        {state === "loading" ? (
          <CourseLitLoading label={t("checking")} />
        ) : null}
        {state === "missing" ? (
          <LearnerText2 role="alert">
            {t("notVerified")}
          </LearnerText2>
        ) : null}
        {state === "found" && certificate ? (
          <>
            {certificate.logoUrl ? (
              <LearnerCardImage
                className="certificate-logo w-auto"
                src={certificate.logoUrl}
                alt={t("schoolLogo")}
              />
            ) : null}
            <LearnerText2 className="certificate-kicker">
              {t("verified")}
            </LearnerText2>
            <LearnerHeader1 className="certificate-title">
              {certificate.title}
            </LearnerHeader1>
            <div className="certificate-rule" />
            <LearnerText2 className="certificate-subtitle">
              {certificate.subtitle}
            </LearnerText2>
            <LearnerHeader2 className="certificate-recipient">
              {certificate.learnerName}
            </LearnerHeader2>
            <LearnerText2 className="certificate-description">
              {certificate.description}
            </LearnerText2>
            <LearnerHeader3 className="certificate-product">
              {certificate.productTitle}
            </LearnerHeader3>
            <div className="certificate-footer">
              <div>
                {certificate.signatureImageUrl ? (
                  <LearnerCardImage
                    className="certificate-signature-image w-auto"
                    src={certificate.signatureImageUrl}
                    alt={t("signature")}
                  />
                ) : null}
                <div className="certificate-line" />
                <LearnerText2>{certificate.signatureName}</LearnerText2>
                {certificate.signatureDesignation ? (
                  <LearnerText2 className="certificate-meta">
                    {certificate.signatureDesignation}
                  </LearnerText2>
                ) : null}
              </div>
              <div>
                <div className="certificate-line" />
                <LearnerText2>{t("completionDate")}</LearnerText2>
                <LearnerText2 className="certificate-meta">
                  {format.dateTime(new Date(certificate.issuedAt), { dateStyle: "long" })}
                </LearnerText2>
              </div>
            </div>
            <LearnerText2 className="certificate-id">
              {t("id", { id: certificate.id })}
            </LearnerText2>
          </>
        ) : null}
      </section>
      {/* A certificate is a document of its own: no CourseLit badge on it. */}
      <CourseLitBadgeStrip badge={false} />
    </main>
  );
}
