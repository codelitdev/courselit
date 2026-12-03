import { describe, expect, test } from "bun:test";
import type { LearnerLocale } from "@courselit/learner-i18n";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExternalLoginButton } from "./auth/external-login-button";
import { LearnerIntlTestProvider } from "./learner-intl-test-provider";
import { PublicBlogArticle } from "./public-blog-article";
import { PublicBlogFeed } from "./public-blog-feed";
import { PublicLoginBlock } from "./public-login-block";
import { LegalPagesProvider, SchoolProvider } from "./school-context";
import type { PublicArticle } from "@/lib/courselit-public";

function render(node: ReactNode, locale: LearnerLocale = "en") {
  return renderToStaticMarkup(
    <LearnerIntlTestProvider locale={locale}>
      <SchoolProvider schoolId="sch_1">
        <LegalPagesProvider value={{ terms: true, privacy: false }}>{node}</LegalPagesProvider>
      </SchoolProvider>
    </LearnerIntlTestProvider>,
  );
}

const article: PublicArticle = {
  blogId: "b1",
  slug: "hello",
  title: "Hola mundo",
  content: null,
  excerpt: null,
  featuredImage: null,
  meta: { tags: ["news"] },
  author: { name: "Ana", imageUrl: null },
  createdAt: "2026-03-15T10:00:00.000Z",
  publishedAt: "2026-03-15T10:00:00.000Z",
  updatedAt: "2026-04-02T10:00:00.000Z",
};

describe("sign-in in the school's language", () => {
  test("keeps the English sign-in form", () => {
    const html = render(<PublicLoginBlock />);
    expect(html).toContain("Enter your email to sign in or create an account");
    expect(html).toContain("Get code");
    expect(html).toContain('By continuing, you agree to the <a class="underline" href="/terms">Terms</a>.');
  });

  test("shows the sign-in form in Spanish, with the terms link inside the sentence", () => {
    const html = render(<PublicLoginBlock />, "es");
    expect(html).toContain("Ingresa tu correo electrónico para iniciar sesión o crear una cuenta");
    expect(html).toContain("Obtener código");
    expect(html).toContain('Al continuar, aceptas los <a class="underline" href="/terms">Términos</a>.');
    expect(html).not.toContain("Get code");
  });

  test("labels the Google button in French", () => {
    const html = render(<ExternalLoginButton provider="google" onClick={() => undefined} />, "fr");
    expect(html).toContain("Continuer avec Google");
  });
});

describe("blog in the school's language", () => {
  test("formats the article dates and labels in German", () => {
    const html = render(<PublicBlogArticle article={article} />, "de");
    expect(html).toContain("15. März 2026");
    expect(html).toContain("Aktualisiert am 2. Apr. 2026");
    expect(html).toContain('aria-label="Artikel-Tags"');
  });

  test("keeps English dates for an English school", () => {
    const html = render(<PublicBlogArticle article={article} />);
    expect(html).toContain("Mar 15, 2026");
    expect(html).toContain("Updated Apr 2, 2026");
  });

  test("names the blog after the site in French", () => {
    const html = render(<PublicBlogFeed items={[]} siteTitle="Acme" />, "fr");
    expect(html).toContain("Blog de Acme");
    expect(html).toContain("Aucun article publié pour le moment.");
  });
});
