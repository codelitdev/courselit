import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

function read(relative: string) {
  return readFileSync(path.join(import.meta.dir, "../../", relative), "utf8");
}

/** The storefront's English copy lives in the learner message catalogue, not in
 * its components, so checks for learner-facing wording read it from there. */
const learnerCopy = readdirSync(path.join(import.meta.dir, "../../../packages/learner-i18n/src/messages/en"))
  .map((file) =>
    readFileSync(
      path.join(import.meta.dir, "../../../packages/learner-i18n/src/messages/en", file),
      "utf8",
    ),
  )
  .join("\n");

describe("admin and learner surfaces", () => {
  it("posts school, invitation, and course/lesson fields the API accepts", () => {
    const home = read("admin/app/page.tsx");
    const account = read("admin/app/account/page.tsx");
    const schools = read("admin/app/schools/page.tsx");
    const sidebar = read("admin/components/layout/app-sidebar.tsx");
    const settings = read("admin/app/settings/page.tsx");
    const branding = read("admin/app/branding/page.tsx");
    const website = read("admin/app/website/page.tsx");
    const websitePages = read("admin/app/website/pages/page.tsx");
    const websiteBlogs = read("admin/app/website/blogs/page.tsx");
    const websitePageEditor = read("admin/app/website/pages/[pageId]/edit/page.tsx");
    const websiteBlogEditor = read("admin/app/website/blogs/[blogId]/edit/page.tsx");
    const websiteSettings = read("admin/app/website/settings/page.tsx");
    const mailSettings = read("admin/app/marketing/settings/page.tsx");
    const teamSettings = read("admin/components/settings/team-settings.tsx");
    const brandingSettings = read("admin/components/settings/branding-settings.tsx");
    const codeInjectionSettings = read(
      "admin/components/website/code-injection-settings.tsx",
    );
    const shell = read("admin/components/layout/admin-shell.tsx");
    const adminNotificationsBell = read(
      "admin/components/notifications/notifications-bell.tsx",
    );
    const onboardingApi = read("admin/components/onboarding/wizard/api.ts");
    const products = read("admin/app/products/page.tsx");
    const docsLinks = read("admin/lib/docs-links.ts");
    const resources = read("admin/components/resources.tsx");
    const productWorkspace = read("admin/components/products/product-workspace.tsx");
    const productContent = read("admin/components/products/product-content.tsx");
    const productOverview = read("admin/components/products/product-overview.tsx");
    const productSettings = read("admin/components/products/product-settings.tsx");
    const lessonAuthoring = read("admin/components/products/lesson-authoring.tsx");
    const pageLessonEditor = read("admin/components/products/page-lesson-editor.tsx");
    const scormUpload = read("admin/components/products/scorm-lesson-upload.tsx");
    // Sections are released (dripped) from the product content page.
    const sectionAuthoring = read("admin/components/products/product-content.tsx");
    const productPublishing = read("admin/lib/product-publishing.ts");
    const paymentPlanList = read("admin/components/products/payment-plan-list.tsx");
    const paymentPlanDialog = read("admin/components/products/payment-plan-dialog.tsx");
    const featuredImage = read("admin/components/products/product-featured-image.tsx");
    const certificates = read("admin/components/products/product-certificates.tsx");
    const analytics = read("admin/components/products/product-analytics.tsx");
    const mediaPicker = read("admin/components/products/media-picker.tsx");
    const mediaUploader = read("admin/lib/course-media-uploader.ts");
    const mediaLibrary = read("admin/app/media/page.tsx");
    const contentPages = read("admin/components/content/website-page-list.tsx");
    const featuredCard = read("admin/components/featured-card.tsx");
    const pageEditor = read("admin/components/content/website-page-editor.tsx");
    const blogEditor = read("admin/components/content/website-blog-editor.tsx");
    const blogFeaturedImage = read("admin/components/content/blog-featured-image.tsx");
    const writingEditorShell = read(
      "admin/components/content/writing-editor-shell.tsx",
    );
    const writingEditorHeader = read(
      "admin/components/content/writing-editor-document-header.tsx",
    );
    const communities = read("admin/app/communities/page.tsx");
    const communityPage = read("admin/app/community/layout.tsx");
    const communityAdmin = read("admin/components/communities/community-admin.tsx");
    const spacesAdmin = read("admin/components/communities/community-spaces.tsx");
    const acceptInvitation = read("admin/app/invitations/accept/page.tsx");
    const teamInvitation = read("admin/app/team-invitations/[invitationId]/page.tsx");
    const teamInvitationLayout = read(
      "admin/app/team-invitations/[invitationId]/layout.tsx",
    );
    const communityWorkspace = [
      "community-admin",
      "community-setup",
      "community-details",
      "community-members",
      "community-reports",
      "community-previews",
      "community-shared",
    ]
      .map((file) => read(`admin/components/communities/${file}.tsx`))
      .join("\n");
    const communityFeaturedImage = read(
      "admin/components/communities/community-featured-image.tsx",
    );
    const communityPlansPage = read("admin/app/community/plans/page.tsx");
    const learnerSidebar = read("storefront/components/layout/learner-sidebar.tsx");
    const learnerDashboardLayout = read(
      "storefront/components/dashboard/learner-dashboard-layout.tsx",
    );
    const learnerFeed = read("storefront/components/dashboard/learner-feed.tsx");
    const learnerProducts = read(
      "storefront/components/dashboard/learner-products.tsx",
    );
    const learnerCommunityMembership = read(
      "storefront/components/communities/learner-community-membership.tsx",
    );
    const publicCommunitiesCatalog = read(
      "storefront/components/public-communities-catalog.tsx",
    );
    const learnerSpacePost = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/s/[spaceId]/[postId]/page.tsx",
    );
    const learnerCommunityComponent = read(
      "storefront/components/communities/learner-community.tsx",
    );
    const learnerCommunityEditor = read(
      "storefront/components/communities/learner-rich-text-editor.tsx",
    );
    const learnerPostComposer = read(
      "storefront/components/communities/learner-post-composer-dialog.tsx",
    );
    const learnerNotifications = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/account/notifications/page.tsx",
    );
    const learnerNotificationsComponent = read(
      "storefront/components/notifications/learner-notifications.tsx",
    );
    const learnerShell = read("storefront/components/layout/learner-shell.tsx");
    const learnerNotificationsBell = read(
      "storefront/components/notifications/learner-notifications-bell.tsx",
    );
    const learnerAccount = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/account/page.tsx",
    );
    const publicProductPath = [
      "/product/",
      "$",
      "{encodeURIComponent(product.id)}",
    ].join("");
    const publicCommunityPath = [
      "/communities/",
      "$",
      "{encodeURIComponent(community.id)}",
    ].join("");
    expect(home).not.toContain("Create a school to get started");
    expect(home).not.toContain("CreateSchoolDialog");
    expect(account).toContain("@frontlit/media-uploader");
    expect(account).toContain('purpose: "learner_avatar"');
    expect(account).not.toContain('type="file"');
    expect(schools).toContain("New school");
    expect(sidebar).toContain("/settings");
    expect(sidebar).toContain('label: "Website"');
    expect(sidebar.indexOf('href: "/website/pages"')).toBeLessThan(
      sidebar.indexOf('href: "/website/blogs"'),
    );
    expect(sidebar.indexOf('href: "/website/blogs"')).toBeLessThan(
      sidebar.indexOf('href: "/website/settings"'),
    );
    expect(sidebar).toContain('href: "/website/settings"');
    expect(sidebar).toContain('href: "/settings"');
    expect(sidebar).toContain('href: "/marketing/settings"');
    expect(sidebar).not.toContain('{ href: "/settings?tab=mails", label: "Mails" }');
    expect(sidebar).toContain('href: "/media"');
    expect(sidebar).not.toContain('href: "/schools"');
    expect(sidebar).not.toContain('href: "/invitations/accept"');
    expect(settings).toContain('params.set("tab"');
    expect(branding).toContain('redirect("/website/settings/branding")');
    expect(website).toContain('redirect("/website/pages")');
    expect(websitePages).toContain("<WebsitePageList />");
    expect(websiteBlogs).toContain("<WebsitePageList onlyBlogs />");
    expect(websitePageEditor).toContain("<WebsitePageEditor");
    expect(websiteBlogEditor).toContain("<WebsiteBlogEditor");
    expect(websiteSettings).toContain('return <SettingsPage mode="website" />');
    expect(mailSettings).toContain('return <SettingsPage mode="mails" />');
    expect(teamSettings).toContain('"/api/v1/school/team"');
    expect(teamSettings).toContain('"/api/v1/invitations"');
    expect(teamSettings).toContain("PermissionPicker");
    expect(teamSettings).not.toContain("team-invite-role");
    expect(teamSettings).toContain("Pending");
    expect(teamSettings).toContain("Remove team member");
    expect(teamSettings).toContain("Edit permissions");
    expect(teamSettings).toContain("saveMemberPermissions");
    expect(teamSettings).toContain('method: "PATCH"');
    expect(teamSettings).toContain("resendInvitation");
    expect(acceptInvitation).toContain("window.location.search");
    expect(teamInvitation).toContain("/api/v1/team-invitations/preview");
    expect(teamInvitation).toContain('action === "accept"');
    expect(teamInvitation).toContain('action === "reject"');
    expect(teamInvitation).toContain("persistInvitationToken(invitationId");
    expect(teamInvitationLayout).toContain('content="no-referrer"');
    expect(brandingSettings).toContain('"/api/v1/school/website/branding"');
    expect(codeInjectionSettings).toContain('"/api/v1/school/code-injection"');
    expect(settings).toContain('"branding",');
    expect(settings).toContain(
      '"payment", "time-zone", "team", "notifications", "login-providers", "api-keys", "ai-assistants", "storage", "audit-log"] as const',
    );
    expect(settings).toContain('generalSection("notifications"');
    expect(settings).toContain('"audit-log"] as const');
    expect(settings).toContain('generalSection("team"');
    expect(settings).toContain('generalSection("api-keys"');
    expect(settings).toContain('generalSection("payment"');
    expect(settings).toContain("Payment");
    expect(settings).toContain("Code Injection");
    expect(settings).not.toContain('label: "Miscellaneous"');
    expect(settings).toContain("/api/v1/schools/");
    expect(settings).toContain('method: "PATCH"');
    expect(settings).toContain("Currency saved.");
    expect(settings).toContain("/api/v1/school/payment-settings");
    expect(settings).not.toContain("/api/v1/settings/payment");
    expect(shell).toContain(
      'router.replace(body.canCreateSchool === false ? "/schools" : "/onboarding/setup")',
    );
    expect(onboardingApi).toContain("/api/v1/billing/catalog");
    expect(onboardingApi).toContain("/api/v1/schools/subdomain-availability");
    expect(onboardingApi).toContain("/api/v1/school/billing/checkout");
    expect(home).not.toContain("/api/v1/invitations");
    expect(products).toContain("Products");
    expect(products).toContain("<FeaturedCard");
    expect(products).toContain("href={`/products/${product.id}`}");
    expect(contentPages).toContain("<FeaturedCard");
    expect(contentPages).toContain("page.featuredImage");
    expect(contentPages).toContain("page.excerpt");
    expect(contentPages).toContain("/edit");
    expect(contentPages).not.toContain("<Pencil");
    expect(contentPages).not.toContain(">Edit</");
    expect(contentPages).toContain("gap-y-3");
    expect(featuredCard).toContain("FALLBACK_IMAGE");
    expect(featuredCard).toContain("h-36 w-full");
    expect(featuredCard).toContain("flex h-full flex-col");
    expect(products).toContain("gap-y-3");
    expect(products).toContain("/products/new");
    expect(products).toContain("/api/v1/products");
    expect(products).toContain("ITEMS_PER_PAGE = 9");
    expect(read("admin/components/featured-card.tsx")).toContain(
      'const FALLBACK_IMAGE = "/courselit_backdrop_square.webp"',
    );
    expect(products).toContain("setLoading(true)");
    expect(products).toContain("No Products Found");
    expect(products).toContain("You have not added any products yet.");
    expect(products).toContain("customers");
    expect(products).toContain('<DocsResources area="products" />');
    expect(docsLinks).toContain('path: "products/create-a-product"');
    expect(docsLinks).toContain('path: "products/digital-downloads"');
    expect(resources).toContain('target="_blank"');
    expect(productWorkspace).toContain("/api/v1/products/");
    expect(productContent).toContain("lessonsBySection");
    expect(productWorkspace).toContain("Digital download");
    expect(productWorkspace).toContain("Invite a customer");
    expect(productWorkspace).toContain("storefrontUrl");
    expect(productWorkspace).toContain("storefrontOrigin");
    expect(productWorkspace).toContain(publicProductPath);
    expect(productWorkspace).toContain(
      "/pages/${encodeURIComponent(product.salesPage.pageId)}/edit?redirectTo=",
    );
    expect(productWorkspace).toContain("/api/v1/memberships");
    expect(productWorkspace).toContain("school?.storefrontOrigin");
    expect(productSettings).toContain("Type &quot;delete&quot; to confirm");
    // Page lessons are written in the full-screen block editor and saved as content.
    expect(pageLessonEditor).toContain("<LessonPageEditor");
    expect(pageLessonEditor).toContain("<WritingEditorShell");
    expect(pageLessonEditor).toContain("expectedContentVersion");
    expect(pageLessonEditor).toContain("/api/v1/lessons/");
    expect(pageLessonEditor).toContain('method: "DELETE"');
    // Page edits save as a draft; live lessons publish or discard it.
    expect(pageLessonEditor).toContain('"publish-content"');
    expect(pageLessonEditor).toContain('"discard-draft"');
    expect(pageLessonEditor).toContain("Publish changes");
    expect(pageLessonEditor).toContain("Discard your unpublished changes?");
    expect(pageLessonEditor).toContain("lessonStatusNote(lesson)");
    expect(shell).toContain("isFullScreenLessonEditor");
    expect(productContent).toContain("LessonTypeDialog");
    expect(productContent).toContain("createPageLessonAndOpen");
    // SCORM packages and download files keep the lesson form.
    expect(lessonAuthoring).not.toContain("LessonPageEditor");
    expect(lessonAuthoring).toContain("/api/v1/lessons/");
    expect(lessonAuthoring).toContain('method: "DELETE"');
    expect(lessonAuthoring).toContain("Save the lesson first");
    expect(scormUpload).toContain("scormResponseError");
    expect(scormUpload).toContain(
      `Invalid SCORM package: Entry point "\${entryPoint}" not found`,
    );
    expect(scormUpload).toContain("packageFileCount");
    expect(scormUpload).toContain("{packageFileCount ?? 0} files");
    expect(scormUpload).not.toContain("Private MediaLit asset");
    expect(sectionAuthoring).toContain("Days after previous section");
    expect(sectionAuthoring).toContain("Release date");
    expect(productPublishing).toContain("dripDelaySeconds");
    expect(paymentPlanList).toContain('title = "Pricing"');
    expect(paymentPlanList).toContain("Manage your product's pricing plans");
    expect(paymentPlanList).toContain("Archive this payment plan?");
    expect(paymentPlanDialog).toContain("Edit payment plan");
    expect(paymentPlanDialog).toContain("EMI / installments");
    expect(paymentPlanDialog).toContain("One-time Amount");
    expect(paymentPlanDialog).toContain("Subscription Type");
    expect(paymentPlanDialog).toContain("Monthly Payments (All fields required)");
    expect(paymentPlanDialog).toContain("Total:");
    expect(paymentPlanDialog).toContain("getCurrencySymbol");
    expect(paymentPlanDialog).toContain(
      "Currency is managed centrally in School settings.",
    );
    expect(paymentPlanList).toContain("includedProductsSummary(plan)");
    expect(paymentPlanDialog).toContain("All products");
    expect(paymentPlanDialog).toContain("Selected products");
    expect(paymentPlanDialog).toContain(
      "Every published product, including ones you publish later.",
    );
    expect(productWorkspace).toContain("featuredImage");
    expect(featuredImage).toContain("Select featured image");
    expect(featuredImage).toContain("@frontlit/media-uploader");
    expect(featuredImage).toContain("allowUnsplash");
    expect(featuredImage).not.toContain("allowUnsplash={false}");
    expect(certificates).toContain("Offer certificates");
    expect(certificates).toContain("<Switch");
    expect(certificates).toContain("Certificate preview");
    expect(certificates).toContain("signatureImageId");
    expect(certificates).toContain("maxLength={400}");
    expect(certificates).toContain("for completing the course.");
    expect(certificates).toContain("encodeURIComponent(productId)");
    expect(certificates).toContain("A deleted or cross-school asset");
    expect(mediaPicker).toContain('purpose: "lesson_media"');
    expect(mediaPicker).toContain('accessPolicy: "private"');
    expect(mediaPicker).toContain("selectedItem");
    expect(mediaPicker).toContain("getCourseLitMedia");
    expect(mediaPicker).toContain("filterCourseLitMediaAdapters");
    expect(mediaPicker).toContain("mediaMatchesAcceptedTypes");
    expect(mediaPicker).not.toContain("Open media library");
    expect(mediaPicker).not.toContain("disabled={loading || Boolean(value)}");
    expect(mediaPicker).toContain("onChange(null)");
    expect(mediaUploader).toContain("@frontlit/media-uploader");
    expect(mediaUploader).toContain("matchesMime");
    expect(mediaUploader).toContain("filterCourseLitMediaAdapters");
    expect(mediaLibrary).toContain("{item.thumbnailUrl ? (");
    expect(mediaLibrary).toContain("src={item.thumbnailUrl}");
    expect(mediaUploader).toContain("searchCourseLitUnsplash");
    expect(analytics).toContain("People who completed the course");
    expect(productWorkspace).toContain("<DocsResources area={docsArea(view, isDownload)} />");
    expect(docsLinks).toContain('path: "products/sections-and-lessons"');
    expect(analytics).toContain(
      "Your product is empty. Add some content to make it look interesting.",
    );
    expect(analytics).toContain("Edit content");
    expect(productOverview).toContain("<ProductAnalytics");
    expect(products).not.toContain('form.get("body")');
    expect(communities).toContain('redirect("/community")');
    expect(communityPage).toContain("CommunityAdmin");
    expect(communityAdmin).toContain("<CommunitySpaces />");
    expect(spacesAdmin).toContain("<Dialog");
    expect(spacesAdmin).toContain("open={creating || Boolean(editing)}");
    expect(spacesAdmin).toContain(
      '<DialogTitle>{editing ? "Edit space" : "New space"}</DialogTitle>',
    );
    expect(spacesAdmin).toContain('fetch("/api/v1/community"');
    expect(spacesAdmin).toContain("Selected plans or products");
    expect(spacesAdmin).toContain("All community members");
    expect(spacesAdmin).toContain("selectedCommunityPlanIds");
    expect(spacesAdmin).toContain("selectedProductUnlocks");
    expect(spacesAdmin).toContain("Selected direct-purchase plans");
    expect(spacesAdmin).toContain("/api/v1/products/");
    expect(spacesAdmin).toContain("Delete “{deleting?.name}”?");
    expect(spacesAdmin).toContain("Move existing posts to");
    expect(spacesAdmin).toContain("attached media will be preserved");
    expect(spacesAdmin).toContain('variant="destructive"');
    expect(communityWorkspace).toContain("Community");
    expect(communityWorkspace).toContain("/api/v1/community");
    expect(communityWorkspace).not.toContain("New community");
    expect(sidebar).toContain('label: "Community"');
    expect(sidebar).toContain('href: "/community"');
    expect(sidebar).not.toContain('label: "Spaces"');
    expect(communityAdmin).toContain('href: "/community/spaces"');
    expect(sidebar).not.toContain('href: "/spaces"');
    expect(sidebar).not.toContain('label: "Communities"');
    expect(communityWorkspace).toContain("/api/v1/communities");
    expect(communityWorkspace).toContain("/api/v1/community-memberships/");
    expect(communityWorkspace).toContain("/api/v1/community-reports/");
    expect(communityWorkspace).not.toContain("<ArrowLeft");
    expect(sectionAuthoring).not.toContain("<ArrowLeft");
    expect(lessonAuthoring).not.toContain("<ArrowLeft");
    expect(pageLessonEditor).not.toContain("<ArrowLeft");
    expect(acceptInvitation).toContain("useSetBreadcrumb");
    expect(acceptInvitation).not.toContain("Back to dashboard");
    expect(communityWorkspace).toContain("CommunityMediaPreview");
    expect(communityWorkspace).not.toContain("addCategory");
    expect(communityWorkspace).not.toContain("Delete category");
    expect(communityWorkspace).toContain("featuredImage");
    expect(communityWorkspace).toContain("CommunityFeaturedImage");
    expect(communityWorkspace).toContain("RichTextEditor");
    expect(communityWorkspace).toContain('purpose="community_content"');
    expect(communityWorkspace).toContain("community.banner");
    expect(communityWorkspace).toContain("communityRichTextContent");
    expect(communityFeaturedImage).toContain('purpose: "community_artwork"');
    expect(communityFeaturedImage).toContain("@frontlit/media-uploader");
    expect(communityFeaturedImage).toContain("filterCourseLitMediaAdapters");
    expect(communityFeaturedImage).toContain("allowUnsplash");
    expect(communityFeaturedImage).toContain("toMediaRef");
    expect(communityFeaturedImage).not.toContain("fetch(selected.src)");
    expect(communityFeaturedImage).not.toContain("new File([blob]");
    expect(learnerCommunityEditor).toContain("annotateOwnedImages");
    expect(learnerCommunityEditor).toContain("selectedMediaByUrl");
    expect(learnerCommunityEditor).toContain("mediaId");
    expect(communityWorkspace).toContain("Load more reports");
    expect(communityWorkspace).toContain("thumbnailUrl");
    expect(communityWorkspace).toContain("Load more members");
    expect(communityWorkspace).toContain("Welcome banner");
    expect(communityWorkspace).toContain("Make community live");
    expect(communityWorkspace).toContain("Take offline");
    expect(communityWorkspace).toContain("Why they want to join");
    expect(communityWorkspace).toContain("is no longer available.");
    expect(communityWorkspace).not.toContain("Start a discussion");
    expect(communityPlansPage).toContain('redirect("/community")');
    const legacyDashboardLabel = ["My", "content"].join(" ");
    expect(communityWorkspace).not.toContain(legacyDashboardLabel);
    expect(sidebar).not.toContain(legacyDashboardLabel);
    expect(learnerSidebar).not.toContain(`label: "${legacyDashboardLabel}"`);
    expect(learnerSidebar).toContain('href: "/dashboard"');
    expect(learnerSidebar).toContain('label: t("navHome"), icon: Home');
    expect(learnerCopy).toContain('"navHome": "Home"');
    expect(learnerSidebar).toContain("/dashboard/s/");
    expect(learnerSidebar).toContain('href: "/dashboard/products"');
    expect(learnerDashboardLayout).toContain('t("layout.products")');
    expect(learnerDashboardLayout).toContain('tLayout("navHome")');
    expect(learnerDashboardLayout).toContain('t("layout.feed")');
    expect(learnerDashboardLayout).not.toContain("PlatformTabNav");
    expect(learnerDashboardLayout).not.toContain('ariaLabel="Learner content"');
    expect(learnerFeed).toContain("/api/v1/learner/feed");
    expect(learnerFeed).toContain("FeedComposer");
    expect(learnerFeed).toContain("feedResponseSchema");
    expect(learnerFeed).toContain("FeedAnnouncement banner={banner}");
    expect(learnerFeed).not.toContain("Space announcement");
    expect(learnerFeed).not.toContain("Pencil");
    expect(learnerProducts).toContain("/api/v1/learner/products");
    expect(learnerSidebar).not.toContain('href: "/communities"');
    expect(learnerSidebar).toContain('href="/dashboard/account/notifications"');
    expect(learnerSidebar).toContain('href="/dashboard/account/profile"');
    expect(learnerAccount).toContain('redirect("/dashboard/account/profile")');
    // A school has one community, so it is left from the feed, not listed in Account.
    expect(learnerSidebar).not.toContain("/dashboard/account/communities");
    expect(learnerFeed).toContain("<LearnerCommunityMembershipBar />");
    expect(learnerCommunityMembership).toContain("/api/v1/learner/communities?limit=1");
    expect(learnerCommunityMembership).toContain("/leave");
    expect(learnerCopy).toContain("Leave community");
    expect(learnerCommunityMembership).toContain("LearnerAlertDialog");
    expect(publicCommunitiesCatalog).toContain("@frontlit/page-builder/primitives");
    expect(publicCommunitiesCatalog).toContain('publicApiPath(schoolId, "/communities');
    expect(learnerSpacePost).toContain("spaceId");
    expect(learnerSpacePost).toContain("<LearnerSpacePost");
    expect(learnerSpacePost).not.toContain("communityId");
    expect(learnerCommunityComponent).toContain("/api/v1/learner/communities");
    expect(learnerCommunityComponent).toContain("/api/v1/learner/community-posts/");
    // New posts are written from the feed, into a space; this view shows one post.
    expect(learnerCommunityComponent).not.toContain("<LearnerPostComposerDialog");
    expect(learnerCopy).toContain("Posting…");
    expect(learnerCopy).toContain("Post");
    expect(learnerCopy).toContain("Add a comment");
    expect(learnerCommunityComponent).toContain("@frontlit/media-uploader");
    expect(learnerCommunityComponent).toContain(
      "acceptedTypes={COMMUNITY_MEDIA_ACCEPTED_TYPES}",
    );
    expect(learnerCommunityComponent).toContain("reportComment");
    expect(learnerCommunityComponent).toContain("deleteComment");
    expect(learnerCopy).toContain("Deleted");
    expect(learnerCommunityComponent).toContain("comment.deletedAt");
    expect(learnerCommunityComponent).toContain("commentTargetId");
    expect(learnerCommunityComponent).toContain("scrollIntoView");
    expect(learnerCommunityComponent).toContain("id={comment.id}");
    expect(learnerCommunityComponent).toContain("toggleCommentReaction");
    expect(learnerCommunityComponent).toContain("reactionCount");
    expect(learnerCommunityComponent).toContain("commentsCount");
    expect(learnerCopy).toContain("Load more posts");
    expect(learnerCopy).toContain("Load more comments");
    expect(learnerCopy).not.toContain("Discussion categories");
    expect(learnerCommunityComponent).not.toContain("category");
    expect(learnerCommunityComponent).toContain("requestedPostId");
    expect(learnerCommunityComponent).toContain("displayedPosts");
    expect(learnerCommunityComponent).toContain("postId: string");
    expect(learnerCommunityComponent).toContain("LearnerSpacePost");
    expect(learnerCommunityComponent).toContain("/api/v1/learner/spaces/");
    expect(learnerCommunityComponent).toContain("communityDescriptionHasContent");
    expect(learnerCommunityComponent).toContain("TextRenderer");
    expect(learnerCommunityComponent).toContain("LearnerRichTextEditor");
    expect(learnerCopy).toContain("Share something with the community…");
    expect(learnerCopy).toContain("Add a comment…");
    expect(learnerCopy).toContain("Write a reply…");
    expect(learnerCommunityComponent).toContain("showToolbar={false}");
    expect(learnerCommunityEditor).toContain("@frontlit/text-editor");
    expect(learnerCommunityEditor).toContain("@frontlit/media-uploader");
    expect(learnerCommunityEditor).toContain("useLearnerCommunityMediaUploader");
    expect(learnerNotifications).toContain("LearnerNotifications");
    expect(learnerNotificationsBell).toContain("/api/v1/learner/notifications");
    expect(learnerNotificationsComponent).toContain(
      "/api/v1/learner/notification-preferences",
    );
    expect(learnerNotificationsComponent).toContain("Notifications");
    expect(learnerNotificationsComponent).toContain('aria-label={t("notifications.switchLabel", {');
    expect(learnerCopy).toContain('"switchLabel": "{channel}: {activity}"');
    expect(contentPages).toContain("contentStatusLabel");
    expect(contentPages).toContain("encodeURIComponent(page.id)}/edit?redirectTo=");
    expect(contentPages).toContain("encodeURIComponent(page.id)}/edit?redirectTo=");
    expect(contentPages).not.toContain("publishContent");
    expect(pageEditor).toContain("@frontlit/page-builder/builder");
    expect(pageEditor).toContain("/discard-draft");
    expect(pageEditor).toContain("/publish");
    expect(pageEditor).toContain("Publish changes");
    expect(pageEditor).toContain('"/api/v1/school/website/branding"');
    expect(pageEditor).toContain("const pagePatch:");
    // Every save, publish and discard names the version it is based on, and a
    // draft changed elsewhere stops the editor.
    for (const editor of [pageEditor, blogEditor]) {
      expect(editor).toContain("expectedContentVersion }");
      expect(editor).toContain("saves.publish((expectedContentVersion)");
      expect(editor).toContain("saves.discard((expectedContentVersion)");
      expect(editor).toContain("saves.reset(loaded.contentVersion)");
      expect(editor).toContain("<ConflictBar");
    }
    expect(pageEditor).toContain("state.seo.socialImage !== undefined");
    expect(pageEditor).not.toContain("socialImage: state.seo.socialImage ?? null");
    expect(shell).toContain("isFullScreenPageEditor");
    expect(shell).toContain("NotificationsBell");
    expect(adminNotificationsBell).toContain("/api/v1/notifications");
    expect(adminNotificationsBell).toContain("new EventSource");
    expect(adminNotificationsBell).toContain("/api/v1/notifications/stream");
    expect(adminNotificationsBell).toContain("bg-red-500");
    expect(learnerShell).toContain("LearnerNotificationsBell");
    expect(learnerNotificationsBell).toContain("/api/v1/learner/notifications");
    expect(learnerNotificationsBell).toContain("new EventSource");
    expect(learnerNotificationsBell).toContain("/api/v1/learner/notifications/stream");
    expect(learnerNotificationsBell).toContain("bg-red-500");
    expect(pageEditor).toContain("h-dvh min-h-0");
    expect(pageEditor).toContain("min-w-0");
    expect(pageEditor).toContain("overflow-hidden");
    expect(pageEditor).not.toContain('className="h-full min-h-0 w-full"');
    expect(shell).toContain("data-full-screen-editor");
    expect(shell).toContain("h-dvh min-h-0 w-full min-w-0 overflow-hidden");
    expect(blogEditor).toContain("@frontlit/text-editor");
    expect(blogEditor).toContain("RichTextEditor");
    expect(blogEditor).toContain('purpose="blog_artwork"');
    expect(blogEditor).toContain("BlogFeaturedImage");
    expect(blogEditor).toContain("draftFeaturedImage");
    expect(blogFeaturedImage).toContain("@frontlit/media-uploader");
    expect(blogFeaturedImage).toContain('purpose: "blog_artwork"');
    expect(blogFeaturedImage).toContain("Remove image");
    expect(blogFeaturedImage).toContain("filterCourseLitMediaAdapters");
    expect(blogFeaturedImage).toContain("allowUnsplash");
    expect(blogFeaturedImage).not.toContain("allowUnsplash={false}");
    expect(blogEditor).toContain("h-full min-h-0");
    expect(blogEditor).toContain("beforeContent");
    expect(writingEditorShell).toContain("Document settings");
    expect(writingEditorShell).toContain("h-dvh min-h-0 w-full");
    expect(blogEditor).toContain("Publish changes");
    expect(writingEditorHeader).toContain("Add a short description");
    expect(blogEditor).toContain("/discard-draft");
    expect(blogEditor).toContain("/publish");
    const navUser = read("admin/components/layout/nav-user.tsx");
    expect(navUser).toContain('href="/account"');
    expect(navUser).toContain("Account");
  });

  it("manages events with the fields and routes the API accepts", async () => {
    const { createEventBodySchema } = await import("@courselit/api-contract");
    const sidebar = read("admin/components/layout/app-sidebar.tsx");
    const helpers = read("admin/lib/events.ts");
    const editor = read("admin/components/events/event-editor.tsx");
    const list = read("admin/components/events/event-list.tsx");
    expect(sidebar).toContain('href: "/events"');
    expect(sidebar).toContain('anyPermissions: ["products:read", "communities:read"]');
    // Every field the event form sends is one the API takes.
    for (const field of [
      "title",
      "description",
      "startsAt",
      "endsAt",
      "timeZone",
      "joinUrl",
      "recordingUrl",
      "audience",
      "productId",
      "communityPlanIds",
    ]) {
      expect(Object.keys(createEventBodySchema.shape)).toContain(field);
      expect(helpers).toContain(`${field}:`);
    }
    expect(helpers).toContain("zonedWallTimeToUtc");
    expect(list).toContain("/api/v1/events?");
    expect(editor).toContain('"/api/v1/events"');
    expect(editor).toContain("/rsvps?");
    expect(editor).toContain("`${base}/${action}`");
    expect(editor).toContain('method: "DELETE"');
    expect(editor).toContain("nobody is emailed");
  });

  it("keeps the storefront app on learner and public API routes", () => {
    const login = read("storefront/app/schools/[schoolId]/login/page.tsx");
    const home = read("storefront/app/schools/[schoolId]/[[...slug]]/page.tsx");
    const publicPage = read("storefront/components/public-site-page.tsx");
    const publicProductsPage = read(
      "storefront/app/schools/[schoolId]/products/page.tsx",
    );
    const publicProductsCatalog = read(
      "storefront/components/public-products-catalog.tsx",
    );
    const publicProductDetailPage = read(
      "storefront/app/schools/[schoolId]/product/[productId]/page.tsx",
    );
    const publicProductDetail = read("storefront/components/public-product-detail.tsx");
    const publicCheckout = read("storefront/components/public-checkout-session.tsx");
    const publicProductBlocks = read("storefront/components/product-page-blocks.tsx");
    const publicBlogArticlePage = read(
      "storefront/app/schools/[schoolId]/blog/[slug]/[id]/page.tsx",
    );
    const publicBlogPage = read("storefront/app/schools/[schoolId]/blog/page.tsx");
    const publicBlogByIdPage = read(
      "storefront/app/schools/[schoolId]/blog/[slug]/page.tsx",
    );
    const publicCommunityDetailPage = read(
      "storefront/app/schools/[schoolId]/communities/[communityId]/page.tsx",
    );
    const loggedInLayout = read(
      "storefront/app/schools/[schoolId]/(loggedin)/layout.tsx",
    );
    const publicBlogArticle = read("storefront/components/public-blog-article.tsx");
    const publicBlogFeed = read("storefront/components/public-blog-feed.tsx");
    const sitePageRenderer = read("storefront/components/site-page-renderer.tsx");
    const publicPageMetadata = read("storefront/lib/public-page-metadata.ts");
    const themeProvider = read("storefront/app/schools/[schoolId]/layout.tsx");
    const dashboard = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/page.tsx",
    );
    const dashboardLayout = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/layout.tsx",
    );
    const dashboardFeed = dashboard;
    const dashboardSpaceFeed = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/s/[spaceId]/page.tsx",
    );
    const dashboardProducts = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/products/page.tsx",
    );
    const dashboardFeedComponent = read(
      "storefront/components/dashboard/learner-feed.tsx",
    );
    const dashboardProductsComponent = read(
      "storefront/components/dashboard/learner-products.tsx",
    );
    const dashboardLayoutComponent = read(
      "storefront/components/dashboard/learner-dashboard-layout.tsx",
    );
    const learnerShell = read("storefront/components/layout/learner-shell.tsx");
    const learnerSidebar = read("storefront/components/ui/sidebar.tsx");
    const learnerMobileHook = read("storefront/hooks/use-mobile.ts");
    const course = read(
      "storefront/app/schools/[schoolId]/(loggedin)/dashboard/courses/[productId]/page.tsx",
    );
    const lessonPageRenderer = read("storefront/components/lesson-page-renderer.tsx");
    const lessonCompletion = read("storefront/lib/lesson-completion.ts");
    const quizAttempt = read("storefront/lib/quiz-attempt.ts");
    const lessonViewer = read("storefront/components/lesson-viewer.tsx");
    const courseSpaceDiscussion = read(
      "storefront/components/course-space-discussion.tsx",
    );
    const proxy = read("storefront/app/api/[...path]/route.ts");
    const surface = `${login}\n${home}\n${publicPage}\n${publicProductsPage}\n${publicProductsCatalog}\n${publicProductDetailPage}\n${publicProductDetail}\n${publicCheckout}\n${publicProductBlocks}\n${publicBlogArticlePage}\n${publicBlogArticle}\n${themeProvider}\n${sitePageRenderer}\n${dashboard}\n${dashboardLayout}\n${dashboardFeed}\n${dashboardSpaceFeed}\n${dashboardProducts}\n${dashboardFeedComponent}\n${dashboardProductsComponent}\n${dashboardLayoutComponent}\n${course}\n${lessonCompletion}\n${quizAttempt}\n${courseSpaceDiscussion}\n${proxy}`;
    expect(publicPage).toContain("SitePageRenderer");
    expect(publicPage).toContain("SitePageSection");
    expect(publicPage).toContain("loadDataSlots");
    expect(publicProductsPage).toContain('systemRoute="products"');
    expect(home).toContain("publicSystemRouteForSlug");
    expect(publicProductsCatalog).toContain("@frontlit/page-builder/primitives");
    expect(publicProductsCatalog).toContain("useSchoolThemeStyle");
    expect(publicProductsCatalog).toContain('publicApiPath(schoolId, "/products');
    expect(publicProductsCatalog).toContain("/p/");
    expect(publicProductDetailPage).toContain('systemRoute="product"');
    expect(publicProductDetail).toContain("@frontlit/page-builder/primitives");
    expect(publicProductDetail).toContain("publicApiPath(schoolId, `/products/");
    expect(publicProductDetail).toContain(
      'publicApiPath(schoolId, "/checkout-sessions")',
    );
    expect(publicProductDetail).not.toContain("/api/v1/storefront/");
    expect(publicCheckout).toContain("/api/v1/learner/checkout-sessions/");
    expect(learnerCopy).toContain("Check status again");
    expect(learnerCopy).toContain("Payment verified successfully");
    expect(publicCheckout).toContain("session.checkoutId");
    expect(publicProductBlocks).toContain("ProductCurriculumBlock");
    expect(learnerCopy).toContain("Continue learning");
    expect(publicBlogArticlePage).toContain("getPublicArticleBySlug");
    expect(publicBlogArticlePage).toContain("encodeURIComponent(article.slug)");
    expect(publicBlogArticlePage).toContain("redirect(");
    expect(publicBlogPage).toContain('systemRoute="blog"');
    expect(publicBlogByIdPage).toContain("blogId === slug");
    expect(publicBlogByIdPage).toContain('systemRoute="blog"');
    expect(publicBlogByIdPage).toContain("encodeURIComponent(article.slug)");
    expect(publicBlogByIdPage).toContain("redirect(");
    expect(publicCommunityDetailPage).toContain('systemRoute="community"');
    expect(loggedInLayout).toContain("LoggedInRoute");
    expect(publicBlogArticle).toContain("@frontlit/text-editor");
    expect(publicBlogArticle).toContain("TextRenderer");
    expect(publicBlogArticlePage).toContain("openGraph");
    expect(publicPageMetadata).toContain("imageUrl");
    expect(publicPageMetadata).toContain("page?.socialImage");
    expect(publicPageMetadata).toContain("page?.robotsAllowed === null");
    expect(publicBlogFeed).toContain("PageCardImage");
    expect(publicBlogFeed).toContain("featuredImage");
    expect(publicBlogFeed).toContain("href={`/blog/");
    expect(publicBlogFeed).toContain("post.slug");
    expect(themeProvider).toContain("getSettings(schoolId)");
    expect(themeProvider).toContain("CodeInjector");
    expect(themeProvider).toContain("codeSnippets");
    expect(home).not.toContain('window.location.replace("/login")');
    expect(publicPage).not.toContain('window.location.replace("/login")');
    expect(surface).toContain("THEME_MODE_KEY");
    expect(surface).toContain("localStorage.setItem");
    expect(surface).toContain("onThemeModeChange");
    expect(dashboard).toContain("<LearnerFeed");
    expect(dashboardLayout).toContain("LearnerDashboardLayout");
    expect(dashboardLayoutComponent).toContain("isSpacePost");
    expect(dashboardFeed).toContain("LearnerFeed");
    expect(dashboardSpaceFeed).toContain("spaceId={spaceId}");
    expect(dashboardProducts).toContain("LearnerProducts");
    expect(dashboardFeedComponent).toContain("/api/v1/learner/feed");
    expect(dashboardFeedComponent).toContain("FeedComposer");
    expect(dashboardProductsComponent).toContain("/api/v1/learner/products");
    expect(dashboardProductsComponent).toContain("LearnerProductCard");
    expect(learnerShell).toContain("<SidebarProvider defaultOpen={true}>");
    expect(learnerShell).toContain("<SidebarTrigger");
    expect(learnerSidebar).toContain("style={{ width: sidebarGapWidth }}");
    expect(learnerSidebar).toContain("style={{ width: sidebarPanelWidth }}");
    expect(learnerSidebar).toContain('aria-expanded={state === "expanded"}');
    expect(learnerMobileHook).toContain("setIsMobile(mql.matches)");
    expect(dashboardProductsComponent).toContain("BadgeCheck");
    expect(dashboardProductsComponent).toContain("BookOpen");
    expect(learnerCopy).toContain("Digital download");
    expect(dashboardProductsComponent).toContain("CourseLitLoading");
    expect(dashboard).not.toContain('name="schoolId"');
    expect(login).not.toContain('name="schoolId"');
    // The browser proxy never lets the client or the request host pick a
    // school for the API: learner routes get x-school-id from host resolution.
    expect(proxy).toContain('headers.delete("x-school-id")');
    expect(proxy).toContain("resolveSchoolForRequest");
    expect(read("storefront/lib/learner-sign-in.ts")).toContain(
      "/api/v1/learner/auth/email-code",
    );
    // Learners never sign in through Better Auth on a school's host.
    expect(surface).not.toContain("/api/auth/");
    expect(proxy).not.toContain("courselit.session_token");
    expect(surface).toContain("publicApiPath(");
    expect(surface).not.toContain("/api/v1/products/");
    expect(surface).toContain("/api/v1/learner/memberships");
    expect(surface).toContain("/api/v1/learner/lessons/");
    expect(courseSpaceDiscussion).toContain("<LearnerFeed");
    expect(courseSpaceDiscussion).toContain("spaceId={spaceId}");
    expect(courseSpaceDiscussion).toContain("canonical space");
    expect(course).toContain("previewToken ?");
    expect(course).toContain("encodeURIComponent(previewToken)");
    // Pages render through the lesson profile; embeds use the package's sandboxed frame.
    expect(lessonViewer).toContain("<LessonPageRenderer");
    expect(lessonPageRenderer).toContain("profile={lessonProfile}");
    expect(surface).not.toContain("/api/auth/");
    expect(surface).not.toContain("/api/v1/schools");
    expect(surface).not.toContain("/v1/api-keys");
    expect(proxy).toContain('path[0] !== "v1"');
  });
});
