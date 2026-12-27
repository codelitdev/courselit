/**
 * The product documentation, published from `frontlit/docs`. Pages keep the
 * folder and file name of their source: `settings/payments.md` is
 * `docs/settings/payments`.
 */
export const DOCS_BASE_URL = "https://courselit.app/docs";

export function docsUrl(path = ""): string {
  const clean = path.replace(/^\/+|\/+$/g, "");
  return clean ? `${DOCS_BASE_URL}/${clean}` : DOCS_BASE_URL;
}

export type DocsLink = { path: string; text: string };

/**
 * The docs pages shown under each admin screen, most useful first. A new
 * screen, tab or settings section gets its entry here and a
 * `<DocsResources area="…" />` at its end.
 */
export const DOCS_LINKS = {
  account: [{ path: "settings/account", text: "Update your account" }],
  billing: [
    { path: "settings/billing-and-plan", text: "Manage your plan" },
    { path: "getting-started/plans-and-limits", text: "Compare plans and limits" },
  ],
  schools: [{ path: "settings/schools", text: "Switch or add a school" }],
  onboarding: [
    {
      path: "getting-started/setup-checklist",
      text: "Finish setting up your school",
    },
    { path: "getting-started/concepts", text: "Learn the core concepts" },
  ],

  products: [
    { path: "products/create-a-product", text: "Create a course" },
    { path: "products/digital-downloads", text: "Create a digital download" },
  ],
  "product-overview": [
    { path: "products/manage-a-product", text: "Understand the product dashboard" },
    { path: "products/publish-and-visibility", text: "Publish a product" },
  ],
  "course-content": [
    { path: "products/sections-and-lessons", text: "Organize sections and lessons" },
    { path: "products/lesson-types", text: "Choose a lesson type" },
    { path: "products/drip-schedules", text: "Release sections over time" },
  ],
  "download-content": [
    { path: "products/digital-downloads", text: "Add files to a digital download" },
  ],
  "course-settings": [
    { path: "products/payment-plans", text: "Set up payment plans" },
    { path: "products/publish-and-visibility", text: "Control who can find a product" },
    { path: "products/certificates", text: "Issue certificates" },
    { path: "products/discussions", text: "Turn on course discussions" },
  ],
  "download-settings": [
    { path: "products/payment-plans", text: "Set up payment plans" },
    { path: "products/lead-magnets", text: "Offer a lead magnet" },
    { path: "products/publish-and-visibility", text: "Control who can find a product" },
  ],
  "product-customers": [
    { path: "learners/product-customers", text: "Manage a product's customers" },
    { path: "learners/invite-learners", text: "Invite a learner" },
    { path: "learners/membership-status", text: "Understand membership statuses" },
  ],
  lesson: [
    { path: "products/lesson-types", text: "Choose a lesson type" },
    { path: "products/scorm", text: "Add a SCORM lesson" },
    { path: "products/free-preview-lessons", text: "Offer a free preview lesson" },
  ],

  "community-details": [
    { path: "communities/details", text: "Edit your community's details" },
    { path: "communities/plans", text: "Set up community plans" },
    { path: "communities/gamification", text: "Use points and challenges" },
    { path: "communities/member-directory", text: "Turn on the member directory" },
    { path: "communities/direct-messages", text: "Turn on direct messages" },
  ],
  "community-setup": [
    { path: "communities/set-up", text: "Set up a community and go live" },
    { path: "communities/plans", text: "Choose community plans" },
  ],
  "community-memberships": [
    { path: "communities/manage-members", text: "Manage members" },
    { path: "communities/moderation", text: "Ban, suspend or mute a member" },
  ],
  "community-spaces": [
    { path: "communities/spaces", text: "Organize spaces and control access" },
  ],
  "community-posts": [
    { path: "communities/scheduled-posts", text: "Draft and schedule posts" },
  ],
  "community-reports": [
    { path: "communities/moderation", text: "Review reported content" },
  ],
  "community-analytics": [
    { path: "communities/analytics", text: "Understand community analytics" },
  ],
  events: [{ path: "communities/live-events", text: "Create and run live events" }],

  contacts: [
    { path: "marketing/contacts", text: "Find and segment contacts" },
    {
      path: "learners/manage-learners",
      text: "Learn how contacts and learners differ",
    },
  ],
  contact: [
    { path: "marketing/contact-details", text: "Edit a contact" },
    {
      path: "marketing/subscriptions-and-unsubscribing",
      text: "Understand marketing subscriptions",
    },
    { path: "learners/export-learner-data", text: "Export a learner's data" },
    { path: "learners/delete-learner", text: "Delete a learner" },
  ],
  tags: [{ path: "marketing/tags", text: "Manage tags" }],

  "discount-codes": [
    { path: "sales/discount-codes", text: "Create discount codes" },
    { path: "sales/free-trials", text: "Offer a free trial" },
  ],

  broadcasts: [
    { path: "marketing/broadcasts", text: "Send a broadcast" },
    {
      path: "marketing/subscriptions-and-unsubscribing",
      text: "Learn who receives your emails",
    },
  ],
  sequences: [
    { path: "marketing/sequences", text: "Build an email sequence" },
    { path: "marketing/email-editor", text: "Write and design emails" },
  ],
  templates: [
    { path: "marketing/templates", text: "Create email templates" },
    { path: "marketing/email-editor", text: "Write and design emails" },
  ],

  pages: [
    { path: "website/pages", text: "Manage pages" },
    { path: "website/page-editor", text: "Edit a page" },
  ],
  blogs: [{ path: "website/blog", text: "Write and publish blog posts" }],
  media: [{ path: "website/media-library", text: "Use the media library" }],

  "settings-payment": [
    { path: "settings/payments", text: "Set up payments" },
    { path: "products/payment-plans", text: "Add payment plans" },
  ],
  "settings-time-zone": [
    { path: "settings/time-zone", text: "Set your school's time zone" },
  ],
  "settings-team": [
    { path: "settings/team", text: "Manage your team" },
    { path: "settings/permissions", text: "Understand permissions and roles" },
  ],
  "settings-notifications": [
    { path: "settings/notifications", text: "Choose your notifications" },
  ],
  "settings-login-providers": [
    {
      path: "settings/login-providers",
      text: "Choose how learners sign in, including single sign-on",
    },
  ],
  "settings-api-keys": [
    { path: "settings/api-keys", text: "Create and revoke API keys" },
    { path: "developers/first-request", text: "Make your first API request" },
  ],
  "settings-ai-assistants": [
    { path: "settings/ai-assistants", text: "Connect an AI assistant" },
    {
      path: "developers/build-a-course-with-an-assistant",
      text: "Build a course with an assistant",
    },
  ],
  "settings-storage": [{ path: "settings/storage", text: "Set learner upload limits" }],
  "settings-audit-log": [{ path: "settings/audit-log", text: "Read the audit log" }],
  "settings-delivery": [
    { path: "marketing/marketing-settings", text: "Set up marketing email" },
  ],
  "settings-signups": [
    { path: "marketing/marketing-settings", text: "Set up newsletter signups" },
    {
      path: "marketing/subscriptions-and-unsubscribing",
      text: "Learn how contacts opt in and out",
    },
  ],
  "settings-branding": [
    { path: "website/branding-and-themes", text: "Set your branding and theme" },
  ],
  "settings-code-injection": [
    { path: "website/code-injection", text: "Add code to every page" },
    { path: "website/cookie-consent", text: "Ask visitors for cookie consent" },
  ],
  "settings-domain": [{ path: "website/custom-domain", text: "Use a custom domain" }],
  "settings-search": [
    { path: "website/search-engines", text: "Control search engines and AI crawlers" },
  ],
  "settings-language": [
    { path: "website/site-language", text: "Choose your site's language" },
  ],
} satisfies Record<string, DocsLink[]>;

export type DocsArea = keyof typeof DOCS_LINKS;
