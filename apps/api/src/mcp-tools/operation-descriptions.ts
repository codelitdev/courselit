/**
 * What each generated MCP tool tells the model. Every contract operation that
 * has no hand-written tool needs an entry here (a test enforces it), so a new
 * REST operation cannot reach MCP without a description a person wrote.
 *
 * Keep them to what the model needs to choose and call the tool: what it does,
 * which ids it takes and where to get them, and any side effect.
 */
export const OPERATION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  // Communities
  getCommunity:
    "Reads one community by communityId (from get_school_community), including its settings.",
  getSchoolCommunity:
    "Reads the school's main community, if it has one, without needing its id.",
  updateCommunity:
    "Changes a community's name, description, privacy or other settings.",
  deleteCommunity:
    "Permanently deletes a community and everything in it: posts, comments and memberships. Confirm with the user first.",
  getCommunityDirectorySettings:
    "Reads a community's member directory settings: whether the directory is on, whether members may filter it by plan, and the profile fields members can fill in. Needs the communityId from get_school_community.",
  updateCommunityDirectorySettings:
    "Turns a community's member directory on or off, sets whether members may filter it by plan (which can reveal what people pay), and replaces its profile fields (text or single-choice, up to 10; keep a field's id to keep members' answers, leave a field out to remove it). Turning the directory on lets members see each other's profiles. Confirm with the user first.",
  getCommunityWelcomeSettings:
    "Reads a community's welcome flow settings: the welcome message new members see once in the app and are emailed when they join, and whether they see the getting-started checklist (complete profile, introduce yourself, first comment). Needs the communityId from get_school_community.",
  updateCommunityWelcomeSettings:
    "Sets a community's welcome message (plain text, blank lines between paragraphs, up to 5000 characters; empty turns it off) and turns the getting-started checklist on or off. Members who join afterwards get the message by email and see it once on Home; members who already joined are not emailed.",
  getCommunityGamificationSettings:
    "Reads a community's gamification settings: whether points, leaderboards, streaks and challenges are on (off by default), the points each activity earns (post, comment, reaction received, poll vote, event RSVP) and the daily cap on points from reactions. Needs the communityId from get_school_community.",
  updateCommunityGamificationSettings:
    "Turns a community's gamification (points, leaderboards, streaks and challenges) on or off, and sets the points each activity earns (0 to 100 each: post, comment, reactionReceived, pollVote, eventRsvp) and the most points a member can get from reactions in one day. New values apply to activity from now on; points already earned keep their value. Turning it on shows members a leaderboard and their streak.",
  getCommunityLeaderboard:
    "Lists a community's members with the most points this week, this month or of all time (period: week, month or all), with their rank. Only active members who aren't muted are ranked. Weeks start on Monday in the school's time zone.",
  listCommunityChallenges:
    "Lists a community's time-boxed challenges, latest starting first, with their goal (a number of posts or comments, optionally in one space), dates, bonus points, status (upcoming, active, ended) and how many members joined and completed each.",
  createCommunityChallenge:
    "Creates a time-boxed community challenge: a title, optional description, start and end times (ISO 8601), a goal of goalCount posts or comments (goal: posts or comments), an optional spaceId (from list_spaces) whose posts or comments count, and optional bonus points awarded on completion. Members see it on Home and join it themselves; nobody is emailed.",
  updateCommunityChallenge:
    "Changes a community challenge's title, description, dates, goal, space or bonus points. Members who already completed it keep their completion and bonus.",
  deleteCommunityChallenge:
    "Deletes a community challenge, with who joined it and completed it. Bonus points already awarded stay with members. Confirm with the user first.",
  getCommunityMessagingSettings:
    "Reads a community's direct message settings: whether members can send each other private messages, and whether they may message everyone or only the school's team. Needs the communityId from get_school_community.",
  updateCommunityMessagingSettings:
    "Turns private direct messages between community members on or off, and sets whom members may message: everyone in the community, or only the school's team (the team can always message anyone, and members can always write back to it). Messages stay private; staff only see a message when a member reports it. Confirm with the user first.",
  listCommunityMembers:
    "Lists a community's members with their roles, membership status, last seen time, posts count and total paid. Filter by status, or search by name or email. The first page also gives statusCounts: how many members have each status for the search. Each member also says whether they are on a free trial (trialing, trialEndsAt, trialConvertedAt); pass trialing 'true' to list only active members on a free trial.",
  exportCommunityMembers:
    "Exports a community's members as CSV text (name, email, status, role, plan, joined, last seen, posts, total paid), with the same status and search filters as list_community_members. Holds up to 10,000 members; truncated says when there were more.",
  bulkUpdateCommunityMembers:
    "Approves, rejects or removes community members, each exactly as update_community_membership would, and returns a result per member. Name up to 100 members with membershipIds, or pass match (the list's status and search filters) to act on every matching member: each match call handles up to 100 and returns nextCursor, so call again with it as cursor until it is null. approve and reject apply to waiting join requests, remove to active members; reject and remove need a rejectionReason, which learners are told. Rejecting paid requests refunds them; removing members cancels their community billing. Confirm with the user first.",
  inviteCommunityMember:
    "Invites a person to a community by email. They receive an invitation. Confirm with the user first.",
  updateCommunityMembership:
    "Changes a member's role or status in a community: approve or reject a join request, or remove or restore a member. A request on a paid plan can't be approved until its payment arrives (payment_not_received). Rejecting a paid join request refunds its payment; rejecting or removing a member cancels their community billing. A banned member's status can't be changed here (member_banned): use unban_community_member. Needs the membershipId from list_community_members.",
  banCommunityMember:
    "Bans a community member, or suspends them when days is given (1 to 3650). They lose access at once and can't rejoin through a free join, checkout or invite, with the same account or email, until unbanned or the suspension ends. removeContent also removes all their posts and comments. Billing is not touched: billingContinues says when their subscription keeps renewing, which the school must cancel itself. The owner can't be banned. Confirm with the user first.",
  unbanCommunityMember:
    "Lifts a community member's ban or suspension: they get back the access they had. Fails with member_not_banned when they aren't banned. Confirm with the user first.",
  muteCommunityMember:
    "Mutes a community member: they can still read but can't post, comment or react, for days (1 to 3650) or until unmuted. Confirm with the user first.",
  unmuteCommunityMember:
    "Unmutes a community member so they can post, comment and react again. Fails with member_not_muted when they aren't muted. Confirm with the user first.",
  removeCommunityMemberContent:
    "Removes all of a community member's posts (with their comments) and comments in the community at once, the same way deleting each would, and returns how many were removed. Confirm with the user first.",
  listCommunityMemberModeration:
    "Lists a community member's moderation history, newest first: bans, suspensions, mutes, their lifting and content removals, with who acted, the reason and when a suspension or mute ends. Needs the membershipId from list_community_members.",
  listCommunityPosts:
    "Lists the posts in a community, pinned first and then newest first. Pass a spaceId (from list_spaces) to list one space's posts, newest first. Pass search to find posts whose title, body or comments contain the words (quote a phrase, -word excludes, or between alternatives; words match as prefixes), ordered by sort (relevance or newest); each result's match says whether the post or which comment matched, with a snippet. authorId (an author's profileId) keeps only posts and comments by that person.",
  updateCommunityPost:
    "Edits a community post's title or body, pins it, or turns its comments off or on.",
  deleteCommunityPost:
    "Permanently deletes a community post and its comments. Confirm with the user first.",
  listCommunityComments:
    "Lists the comments on a community post in thread order: limit top-level comments, oldest first, each followed by its replies. Pass commentId to get the page that starts with that comment's thread, nextCursor as cursor for later threads, or previousCursor as before for earlier ones.",
  updateCommunityComment: "Edits a community comment's text.",
  deleteCommunityComment:
    "Permanently deletes a community comment. Confirm with the user first.",
  listCommunityReports: "Lists the reports moderators have received for a community.",
  listProductDiscussionReports:
    "Lists the reports learners have made about posts, comments and replies in a course's discussion.",
  updateCommunityReport:
    "Resolves or dismisses a moderation report. Needs the reportId from list_community_reports or list_product_discussion_reports.",

  // Events
  listEvents:
    "Lists the school's scheduled live events (webinars, calls, workshops) with their RSVP counts. Filter by status (draft, published, cancelled), when (upcoming: not yet ended, soonest first; past: ended, latest first) or productId.",
  createEvent:
    "Creates a draft live event. startsAt and endsAt are ISO 8601 instants (UTC or with an offset); timeZone is the IANA zone it is scheduled in (e.g. Europe/Berlin), shown to attendees beside their own time. joinUrl is the meeting link (Zoom, Google Meet, YouTube Live or any URL). audience is public (anyone), community (members of the school's community; communityPlanIds from list_community_plans narrows it to those plans) or product (learners of productId from list_products). Publish it with publish_event.",
  getEvent: "Reads one event by eventId (from list_events), with its RSVP counts.",
  updateEvent:
    "Changes an event's title, description, times, time zone, join link, recording link or audience. Moving a published event's start time sends its reminder emails again for the new time.",
  publishEvent:
    "Publishes a draft event: its audience sees it on the school's site and can RSVP, and attendees get reminder emails 24 hours and 1 hour before it starts. Confirm with the user first.",
  cancelEvent:
    "Cancels a published event and emails everyone who said they were going (unless it has already ended). It stays listed as cancelled. Confirm with the user first.",
  deleteEvent:
    "Permanently deletes an event and its RSVPs, without emailing anyone; cancel_event first to tell attendees. Confirm with the user first.",
  listEventRsvps:
    "Lists who answered an event's RSVP (name, email, contactId, going or not_going), newest answer first. Filter by response.",

  // Spaces
  listSpaces: "Lists the school's spaces, in their display order.",
  createSpace:
    "Creates a space. Its logo is an icon name from the space icon list (for example MessagesSquare, Megaphone, Lightbulb); it defaults to MessagesSquare.",
  getSpace: "Reads one space by spaceId.",
  updateSpace:
    "Changes a space's name, description, icon (logo, an icon name from the space icon list) or visibility, including whether members whose plan doesn't open it still see it listed as locked (showWhenLocked).",
  orderSpaces:
    "Sets the display order of the school's spaces. Pass every spaceId in the order wanted.",
  deleteSpace:
    "Permanently deletes a space and its posts. Confirm with the user first.",
  createSpacePost:
    "Publishes a post in a space as the connected user, including a space where only admins can post (for announcements). Takes a spaceId from list_spaces, or a course's discussionSpaceId from get_product. The space's followers are notified and may be emailed. Confirm with the user first.",
  listCommunityPostDrafts:
    "Lists the team's unpublished community posts: drafts and scheduled posts (status 'draft' or 'scheduled'), with each one's space and scheduled time. Learners never see them.",
  createCommunityPostDraft:
    "Saves a community post as a draft in a space (spaceId from list_spaces) without publishing it or notifying anyone. Title and content may be left empty for now.",
  getCommunityPostDraft:
    "Reads one draft or scheduled community post by draftId (from list_community_post_drafts).",
  updateCommunityPostDraft:
    "Changes a draft or scheduled post's space, title or content. A scheduled post keeps its schedule.",
  deleteCommunityPostDraft:
    "Deletes a draft or scheduled post and its schedule. Published posts are not affected. Confirm with the user first.",
  scheduleCommunityPostDraft:
    "Schedules a draft to be published at scheduledAt (ISO 8601 with offset, in the future) in timeZone (IANA, such as Europe/Berlin); repeat 'weekly' publishes it again every week at the same local time. When it goes out, followers are notified and may be emailed. Confirm with the user first.",
  unscheduleCommunityPostDraft:
    "Cancels a post's schedule (including a weekly one) and keeps it as a draft.",
  publishCommunityPostDraft:
    "Publishes a draft or scheduled post now as the team member who wrote it. The space's followers are notified and may be emailed. A one-off draft is then removed; a weekly one stays scheduled. Confirm with the user first.",

  // Sales pages and analytics
  getSalesPage:
    "Reads the sales page for a product or community: resourceType is 'product' or 'community', resourceId is its id.",
  getProductAnalytics:
    "Reads enrolment, completion and revenue figures for one product, plus free trials started and converted in the period and their conversion rate.",
  getCommunityAnalytics:
    "Reads the community's health for a period (range: 1d, 7d, 30d, 90d, 1y or lifetime; default 30d), optionally for members on one plan (planId): members now; daily, weekly and monthly active members (posted, commented, reacted, opened a feed or signed in); posts, comments, joins and leaves with growth on the previous period; churn rate; per-week counts; the busiest spaces; community revenue less refunds, revenue per member, and MRR. Money is in the school's currency's minor unit.",
  getSchoolOverview:
    "Reads the school's headline numbers: customers, products, revenue and recent activity, plus free trials started and converted in the period and their conversion rate. A trial counts as revenue only once it converts.",

  // Contacts and segments
  createContact: "Adds a contact (a person on the school's mailing list) by email.",
  importContacts:
    "Imports up to 1000 contacts at once, e.g. rows from another platform's CSV export. Matches existing contacts by email and only ever makes a subscription stricter. Importing anyone as subscribed needs consentConfirmed: true, which means the user confirmed these people agreed to marketing email; ask them first.",
  filterPreviewContacts:
    "Counts and previews the contacts that match a set of filters without saving a segment. Use it to check a filter before create_contact_segment, or a broadcast's audience by passing its excludeFilter too.",
  createContactSegment:
    "Saves a named segment: a set of filters that always matches the contacts who fit them.",
  listContactCookieConsents:
    "Lists one contact's cookie banner decisions on the school's website, newest first: when, which categories they accepted, how (accept all, reject all or custom), the banner revision and the wording it showed, with their anonymized IP address and browser.",
  listContactConsent:
    "Lists a contact's marketing email consent history, newest first: each opt-in, opt-out and suppression with where it happened (source), the wording the person saw, who made it, and when.",
  getContactSegment: "Reads one contact segment and its filters by segmentId.",
  updateContactSegment: "Renames a segment or changes its filters.",
  deleteContactSegment:
    "Deletes a segment. The contacts in it are not deleted. Confirm with the user first.",
  getContactSegmentMembers: "Lists the contacts currently in a segment.",
  listContactTags:
    "Lists every tag carried by at least one contact, with how many contacts carry it.",
  getContactTagReferences:
    "Shows the segments, broadcasts, sequences and signup forms that use a tag, and how many contacts carry it. Check this before delete_contact_tag.",
  renameContactTag:
    "Renames a tag on every contact and in the segments, sequences and signup forms that use it. Renaming to an existing tag merges the two. Confirm with the user first.",
  deleteContactTag:
    "Removes a tag from every contact. Segments, sequences and signup forms that name it are left untouched. Check get_contact_tag_references first and confirm with the user first.",
  exportContactData:
    "Exports everything the school holds about one contact (contactId, from list_contacts), to answer a data access request: profile, memberships, purchases, progress, quiz results, certificates, community content, notification settings, uploads and email history. The result carries personal data and is recorded in the audit log. Use format json (the default); zip is for the download button. Confirm with the user first.",
  grantLearnerMembership:
    "Gives a contact access to a product or community without a payment. Confirm with the user first.",

  // Certificates
  getProductCertificateTemplate:
    "Reads the certificate template a product awards on completion.",
  upsertProductCertificateTemplate:
    "Sets which certificate template a product awards, creating the link if it does not exist.",
  listCertificateTemplates: "Lists the school's certificate templates.",
  createCertificateTemplate: "Creates a certificate template.",
  updateCertificateTemplate: "Changes a certificate template's design or text.",

  // Discount codes
  listCoupons:
    "Lists the school's discount codes: each one's code, discount (percentOff, or amountOffMinor in the school currency's minor unit), the plans it applies to, its dates and limits, its state (active, scheduled, expired, used_up or disabled), how many purchases used it, the revenue those purchases brought in (net of refunds) and the discount given, all in minor units.",
  getCoupon:
    "Reads one discount code by id, with its redemptions, the revenue it brought in and the discount it gave (minor units).",
  createCoupon:
    "Creates a discount code learners type at checkout (letters, digits, - and _; matched ignoring case). Give discountType percent with percentOff (1-100), or fixed with amountOffMinor in the school currency's minor unit (500 is $5.00). appliesTo all covers every plan; selected covers the productIds, communityIds and planIds given. Optional startsAt/endsAt (ISO dates), maxRedemptions and maxRedemptionsPerCustomer. For subscription and installment plans, duration once discounts the first payment, repeating the first durationPayments (2 or more) and forever every payment. A 100% code on a one-time plan, or on every payment, gives access without payment. Share it as the checkout link /checkout?coupon=CODE, or ?coupon=CODE on any page.",
  updateCoupon:
    "Changes a discount code: any field createCoupon takes, e.g. status disabled to stop it being used, or a new endsAt. Purchases already made keep their price.",
  deleteCoupon:
    "Deletes a discount code. Purchases made with it keep the code and the discount on their payments and invoices, but its redemption count is lost; prefer setting status to disabled. Confirm with the user first.",

  // Pricing plans
  listPlans:
    "Lists a product's pricing plans, including archived ones. trialDays is a subscription plan's free trial in days (null for none); trialIssue says why checkout can't offer that trial now (for example trial_unsupported after a payment provider change), or is null.",
  createPlan:
    "Creates a pricing plan for a product: free, one-time, subscription or payment plan. Subscription plans can have a free trial: trialDays (1-90, and within the payment provider's limit; null for none) and trialRequiresPaymentMethod (false lets learners start without a card, only where getSchoolPaymentSettings' trials.paymentMethod is optional). Each learner gets one trial per product or community; a trial change applies to new sign-ups only.",
  updatePlan:
    "Changes a product plan's name, price or terms, including its free trial (trialDays, trialRequiresPaymentMethod; subscription plans only). Subscription plans can have a free trial: trialDays (1-90, and within the payment provider's limit; null for none) and trialRequiresPaymentMethod (false lets learners start without a card, only where getSchoolPaymentSettings' trials.paymentMethod is optional). Each learner gets one trial per product or community; a trial change applies to new sign-ups only. Changing a plan away from subscription removes its trial. Confirm with the user first.",
  setDefaultPlan: "Makes a plan the one shown first on a product's checkout.",
  archivePlan:
    "Stops selling a product plan. Existing customers keep access. Confirm with the user first.",
  setPlanOrderBump:
    "Offers another product as a one-click add-on at checkout for a one-time product plan (an order bump), replacing any existing offer on that plan. The add-on is sold through its own active one-time plan, at that plan's price or at specialAmountMinor if lower. headline and description are shown to learners as written, in the school's language; leave headline null for a translated default. Learners who already own the add-on don't see it. Confirm with the user first.",
  removePlanOrderBump:
    "Stops offering the add-on at checkout for a product plan. Past purchases are unaffected. Confirm with the user first.",
  listCommunityPlans:
    "Lists a community's pricing plans, including archived ones. A plan with includesAllProducts true gives members every published product, including ones published later; otherwise includedProducts lists the product IDs it gives. trialDays is a subscription plan's free trial in days (null for none); trialIssue says why checkout can't offer that trial now (for example trial_needs_open_community while the community requires approval), or is null.",
  createCommunityPlan:
    "Creates a pricing plan for a community: free, one-time or subscription. Set includesAllProducts to give members every published product, now and later, or pass the product IDs in includedProducts to give only those (empty gives none). includedProducts is ignored when includesAllProducts is true. Subscription plans can have a free trial: trialDays (1-90, and within the payment provider's limit; null for none) and trialRequiresPaymentMethod (false lets learners start without a card, only where getSchoolPaymentSettings' trials.paymentMethod is optional). Each learner gets one trial per product or community; a trial change applies to new sign-ups only. A community that requires approval can't offer a trial (conflict trial_needs_open_community). Set recommended to badge it \"Recommended\" on the join page (taking the badge off any other plan).",
  updateCommunityPlan:
    "Changes a community plan's name, price, terms or included products (includesAllProducts, or the includedProducts list), or whether it is badged recommended on the join page (one plan at most). Changing the included products grants or removes those products for the plan's current members. Also sets the plan's free trial (trialDays, trialRequiresPaymentMethod; subscription plans only, and not while the community requires approval); a trial change applies to new sign-ups only. Confirm with the user first.",
  setDefaultCommunityPlan:
    "Makes a plan the one shown first on a community's checkout. It does not badge the plan recommended; use recommended on update_community_plan for that.",
  archiveCommunityPlan:
    "Stops selling a community plan. Existing members keep access. Confirm with the user first.",
  setCommunityPlanOrderBump:
    "Offers a product as a one-click add-on at checkout for a one-time community plan (an order bump), replacing any existing offer on that plan. Only for communities that accept members automatically. The add-on is sold through its own active one-time plan, at that plan's price or at specialAmountMinor if lower. headline and description are shown to learners as written, in the school's language; leave headline null for a translated default. Confirm with the user first.",
  removeCommunityPlanOrderBump:
    "Stops offering the add-on at checkout for a community plan. Past purchases are unaffected. Confirm with the user first.",

  // Customers
  listProductCustomers:
    "Lists the customers enrolled in a product. Each shows whether it is on a free trial (trialing, trialEndsAt, trialConvertedAt); pass trialing 'true' to list only customers on a free trial.",
  getProductCustomerProgress:
    "Reads one customer's lesson-by-lesson progress through a product.",
  cancelProductCustomerSubscription:
    "Cancels a customer's subscription to a product so they are not charged again. Confirm with the user first.",
  removeProductCustomerAccess:
    "Removes a customer's access to a product. Confirm with the user first.",
  createPreviewGrant:
    "Creates a short-lived link that lets someone preview an unpublished product as a learner would see it.",

  // Course content
  listSections: "Lists a product's sections in order, without their lessons. Use get_product to read the lessons.",
  createSection: "Adds a section to a product.",
  updateSection: "Renames a section or changes its settings.",
  deleteSection: "Deletes a section and its lessons. Confirm with the user first.",
  reorderSections:
    "Sets the order of a product's sections. Pass every sectionId in the order wanted.",
  getLessonContentFormat:
    "Describes what a lesson page may hold, as Markdown: the text syntax, every block tag (<Video>, <Audio>, <PDF>, <File>, <Image>, <Embed>, <Callout>, <Quiz>) with its props and an example, and the size limits. Blocks this school may not add now are listed with the reason (for example trial). Read it before writing lesson Markdown.",
  getLesson:
    "Reads one lesson with its page as Markdown (markdown) and as JSON (content), plus contentVersion for the next update. For a page this is its draft when it has one (hasUnpublishedChanges is true), else what learners read. The Markdown includes the quiz's correct answers and IDs.",
  createLesson:
    'Adds a lesson to a product. Course lessons are pages (type page, the default) or SCORM; download products take file lessons only. Send a page as Markdown in markdown: headings ## to ####, lists, links, tables, and block tags such as <Video media="med_…" />, <Callout type="tip">…</Callout> and at most one <Quiz>; call get_lesson_content_format for every tag. Leave quiz, question and option IDs out; the saved lesson returns them. For several page lessons at once, prefer apply_course_outline.',
  updateLesson:
    "Changes a lesson's title, page, published state or other settings. Send the page as Markdown in markdown (or JSON in content, not both), and with it expectedContentVersion, the contentVersion you last read; if someone changed the lesson since, the call fails with a conflict, so read it again with get_lesson and reapply the change. Start from the Markdown get_lesson returns and keep the quiz, question and option IDs in it, so learners' attempts stay attached. A page change is saved as a draft that learners don't see until publish_lesson_content, or until status becomes published, which makes the lesson live with its draft.",
  publishLessonContent:
    "Publishes a lesson page's draft so learners see it. Fails if the draft has an incomplete quiz. Pass expectedContentVersion to publish only the version you read. Confirm with the user first.",
  discardLessonDraft:
    "Throws away a lesson page's unpublished draft and goes back to what learners read. Confirm with the user first.",
  deleteLesson: "Deletes a lesson. Confirm with the user first.",
  reorderLessons:
    "Sets the order of lessons within a product's sections. Pass the lessonIds in the order wanted.",
  searchUnsplash:
    "Searches Unsplash for stock photos. Results can be used as an image URL, but are not added to the media library.",

  // School settings
  getSchoolPaymentSettings:
    "Reads the school's payment settings: the payment provider, its saved keys (secrets are not returned), whether its payment webhook is connected, and what the provider can do for free trials (trials: supported, paymentMethod always or optional, maxDays).",
  updateSchoolPaymentSettings:
    "Changes the school's payment provider or its keys. The chosen provider must end up with both keys (Stripe: publishableKey and secretKey; Razorpay: keyId and keySecret), counting keys already saved; otherwise it is refused with the missing field. Saving a provider's keys also registers the payment webhook on that account. This changes how customers pay. Confirm with the user first.",
  getSchoolPlanFeatures:
    "Lists the features the school's CourseLit plan includes (for example scorm or audit_log) and the largest file staff may upload (maxUploadBytes, null for no limit), to explain why an action or upload is refused.",
  listSchoolAuditEvents:
    "Lists the school's audit log, newest first: who changed what and when. Needs the Business plan. Billing events are not included.",
  getSchoolCodeInjection:
    "Lists the school's code snippets, the custom code added to every public page, in injection order: each one's id, name (shown to visitors as a service in the cookie banner), code, location (head or body) and the cookie consent category its code waits for (necessary, preferences, analytics or marketing).",
  updateSchoolCodeInjection:
    "Replaces the school's whole list of code snippets (`codeSnippets`, up to 30, in injection order). Each snippet has a name (up to 100 characters, e.g. \"Google Analytics\"), code (up to 16384 characters), location (head or body) and category (necessary, preferences, analytics or marketing): its code waits until a visitor accepts that category, and necessary runs at once, so never use necessary for code that tracks visitors or sets non-essential cookies. Keep a snippet's `id` to update it; leave it out to add one; leave a snippet out to delete it, so read the current list first. The code runs for all visitors. Confirm with the user first.",
  getCookieConsentSettings:
    "Reads the storefront's cookie consent banner: whether it asks visitors for consent, its title, description and privacy policy link (null means the default), each category's description and the services listed under it (read-only: the names of the code snippets that wait for that category), the categories the school's code snippets use, and the current revision.",
  updateCookieConsentSettings:
    "Changes the storefront's cookie consent banner: turning consent on or off, its title, description, privacy policy link, or a category's description (null restores the default). The services listed under each category come from the code snippets' names, so rename a snippet to change them. Changing what the banner shows asks every visitor again; turning it off runs all custom code without consent. Confirm with the user first.",
  updateSchool:
    "Changes school settings: the learner-side language (`locale`: en, es, fr, de, pt-BR or it; your own content is not translated), currency, the school's time zone (`timeZone`, an IANA name such as Europe/Berlin; new events and scheduled posts default to it), whether to hide the CourseLit badge, the learner upload limit, and search visibility (`hideFromSearch` keeps every crawler out before launch; `blockAiTraining`, on by default, blocks AI training crawlers while AI search stays allowed), whether the default subdomain permanently redirects visitors to the custom domain (`redirectDefaultDomain`; needs a verified custom domain, and learners signed in on the subdomain have to sign in again on the custom domain), and how checkout shows the \"Email me about other courses\" box (`checkoutMarketingBox`: `ticked`, the default, subscribes buyers unless they untick it; `unticked` subscribes only those who tick it; `hidden` never subscribes buyers at checkout).",
  listSchoolHosts:
    "Lists the custom domains attached to the school and their verification status.",
  createSchoolHost:
    "Attaches a custom domain to the school and returns the DNS records to add. Once verified, the default subdomain redirects to it; turn that off with `redirectDefaultDomain` in update_school.",
  verifySchoolHost:
    "Checks the DNS records for a custom domain and marks it verified when they are right.",
  deleteSchoolHost:
    "Detaches a custom domain from the school. Confirm with the user first.",
  getSchoolLoginMethods:
    "Reads which sign-in methods the school's learners can use (email codes, Google, single sign-on) and which are on right now.",
  updateSchoolLoginMethods:
    "Turns learner sign-in with email codes or Google on or off. Turning a method off signs out learners who used it. At least one method always stays on. This changes how learners sign in. Confirm with the user first.",
  listSsoConnections:
    "Lists the school's single sign-on connections with their status, verified email domains and the values to enter at the identity provider. Secrets are never returned.",
  getSsoConnection:
    "Reads one single sign-on connection: status, identity provider settings, domains and the DNS record to publish for each, and whether it was tested and the plan allows it. Secrets are never returned.",

  // Website
  listSchoolWebsitePages: "Lists the school website's pages with their publish status.",
  createSchoolWebsitePage: "Creates a draft page on the school website.",
  getSchoolWebsitePage:
    "Reads one website page, including its draft and published content, plus contentVersion for the next update.",
  updateSchoolWebsitePage:
    "Changes a website page's draft: title, slug, SEO or layout. A layout replaces the whole page, so read the page first and send its header and footer back. Text, lists and links a block leaves out stay empty, and a block name that doesn't exist is refused. Pass expectedContentVersion, the contentVersion you last read: if someone changed the page since, the call fails with a conflict, so read it again and reapply the change. Without it the last write wins. Nothing goes live until publish_school_website_page.",
  deleteSchoolWebsitePage:
    "Permanently deletes a website page. Confirm with the user first.",
  publishSchoolWebsitePage:
    "Publishes a page's draft so visitors see it. Pass expectedContentVersion to publish only the version you read. Confirm with the user first.",
  discardSchoolWebsitePage:
    "Throws away a page's unpublished draft and goes back to the published version. Pass expectedContentVersion to discard only the version you read. Confirm with the user first.",
  getSchoolWebsiteBranding:
    "Reads the website's branding: site title, tagline, logo and the active theme.",
  updateSchoolWebsiteBranding:
    "Changes the website's title, tagline, logo or active theme.",
  listSchoolWebsiteBrandingThemes: "Lists the school's custom website themes.",
  createSchoolWebsiteBrandingTheme: "Creates a custom website theme.",
  updateSchoolWebsiteBrandingTheme:
    "Changes a custom website theme's colours and styles.",
  listSchoolWebsiteBlogs: "Lists the school's blog posts with their publish status.",
  createSchoolWebsiteBlog: "Creates a draft blog post.",
  getSchoolWebsiteBlog:
    "Reads one blog post, including its draft and published content, plus contentVersion for the next update.",
  updateSchoolWebsiteBlog:
    "Changes a blog post's draft: title, slug, body or SEO. Pass expectedContentVersion, the contentVersion you last read: if someone changed the post since, the call fails with a conflict, so read it again and reapply the change. Without it the last write wins. Nothing goes live until publish_school_website_blog.",
  deleteSchoolWebsiteBlog:
    "Permanently deletes a blog post. Confirm with the user first.",
  publishSchoolWebsiteBlog:
    "Publishes a blog post's draft so visitors see it. Pass expectedContentVersion to publish only the version you read. Confirm with the user first.",
  unpublishSchoolWebsiteBlog:
    "Takes a published blog post off the site; its writing stays as a draft to publish again later. Confirm with the user first.",
  discardSchoolWebsiteBlog:
    "Throws away a blog post's unpublished draft and goes back to the published version. Pass expectedContentVersion to discard only the version you read. Confirm with the user first.",

  // Email
  getMailingSettings:
    "Reads the school's mailing address (postalAddress), the postal address printed in every marketing email's footer. It is null until it is set.",
  updateMailingSettings:
    "Sets the school's mailing address, printed in every marketing email's footer and required before any marketing email goes out. Send postalAddress: line1, optional line2, city (required), optional region and postalCode, and an ISO 3166-1 alpha-2 country code.",
  getNewsletterSignupSettings:
    "Reads whether newsletter signups on the school's website use double opt-in (doubleOptIn): a confirmation email first, subscribed only once the link in it is clicked.",
  updateNewsletterSignupSettings:
    "Turns double opt-in for the school's newsletter signup forms on or off (doubleOptIn). With it on, each signup gets a confirmation email and is subscribed only after clicking its link. Turning it on fails while the school can't send email.",
  getSchoolEmailDelivery:
    "Reads whether the school's email is set up to send, and what is still missing.",
  listMailSequences: "Lists the school's email sequences with their status.",
  createMailSequence: "Creates a draft email sequence.",
  getMailSequence: "Reads one email sequence and its emails by sequenceId.",
  updateMailSequence:
    "Renames a broadcast or sequence, or changes its settings, including who gets it: filter and excludeFilter take the same filters as filter_preview_contacts, so preview the audience there first. An empty filters list means every subscribed contact.",
  deleteMailSequence:
    "Permanently deletes an email sequence. Confirm with the user first.",
  getMailSequenceStats:
    "Reads a sequence's delivery numbers: sent, opened, clicked and unsubscribed.",
  listMailSequenceSubscribers:
    "Lists the contacts (name and email) who have received a sequence, a page at a time.",
  startMailSequence:
    "Starts a sequence, which begins emailing real contacts. Confirm with the user first.",
  pauseMailSequence: "Pauses a running sequence. Emails already sent are not recalled.",
  createMailSequenceEmail: "Adds an email to a sequence.",
  updateMailSequenceEmail:
    "Changes an email in a sequence: subject, body or delay. In a running sequence, contacts get the change straight away. Confirm with the user first.",
  deleteMailSequenceEmail:
    "Removes an email from a sequence. Confirm with the user first.",
  sendMailSequenceTestEmail:
    "Sends one sequence email to a test address so it can be checked before the sequence starts.",
  listSystemMailTemplates:
    "Lists the built-in emails the school sends automatically, such as sign-in codes and receipts.",
  listMailTemplates: "Lists the school's saved email templates.",
  createMailTemplate: "Saves a new email template.",
  duplicateMailTemplate: "Copies an email template under a new name.",
  getMailTemplate: "Reads one email template by templateId.",
  updateMailTemplate: "Changes an email template's name or content.",
  deleteMailTemplate:
    "Permanently deletes an email template. Confirm with the user first.",
};
