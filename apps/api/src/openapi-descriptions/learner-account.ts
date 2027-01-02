/** API reference text for operations no AI tool describes: learners' sign-in, products, checkout and account, and public routes. */
export const LEARNER_ACCOUNT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  authorizeLearnerAvatarMediaUpload:
    "Prepares an upload for the signed-in learner's profile photo and returns the URL, method, headers and form fields to send the file with, valid for 10 minutes. Accepts JPEG, PNG and WebP images up to 2 MB; others are refused with `unsupported_avatar_type` or `file_too_large`. Once the file is uploaded, save it with `POST /v1/learner/profile-media`.",
  finalizeLearnerAvatarMediaUpload:
    "Saves a photo the signed-in learner has uploaded, using the `uploadId` from `POST /v1/learner/profile-media/upload-authorizations`, and returns the media item. The profile doesn't change yet: send the returned `id` as `avatarMediaId` to `PATCH /v1/learner/me`. Refused with `upload_not_ready` while the file can't be read, and `media_already_registered` when the upload was saved before.",
  listLearnerProducts:
    "Lists the published products the signed-in learner has active access to, sorted by title. Each item has the learner's completed lesson count, certificate id, whether they have downloaded it, and their subscription, if any.",
  cancelLearnerProductSubscription:
    "Cancels the signed-in learner's subscription for a product at the payment provider, effective at the end of the paid period or free trial, or at once when the last payment failed. Needs a product id with a subscription from `GET /v1/learner/products`; calling it again returns the same cancelling subscription. Installment plans are refused with `installment_plan_not_cancellable`, and `provider_unavailable` means nothing was cancelled.",
  listPublicProducts:
    "Lists a school's published public products, most recently updated first, with the price shown in the catalog. Products hidden from the catalog are left out but can still be read by id. Filter with `kind` (`course` or `download`), and pass `nextCursor` as `cursor` for the next page.",
  getCaptchaConfig:
    "Returns the captcha provider and the site key needed to show its widget; both are null when captcha is off. When it is on, send the widget's token in the `x-captcha-response` header to the newsletter, lead magnet and learner email code endpoints, which otherwise refuse with `captcha_required` or `captcha_failed`.",
  getDashboardSignInMethods:
    "Lists the ways school owners and team members can sign in to the dashboard. `email` (a one-time code) is always there, and `google` only when this installation has Google sign-in set up. How learners sign in is each school's own choice and isn't reported here.",
  resolvePublicHost:
    "Finds the school that owns a website host, given in `host` as a verified custom domain or a platform subdomain. Returns the `schoolId` that the other public endpoints need, and `offline: true` when the school's website isn't available to visitors. Returns 404 for a host no school uses.",
  createCheckoutSession:
    "Opens a checkout for one plan of a product or community and returns its price, any free trial and the extra product offered with it. Send either `productId` with a `planId` from `GET /v1/public/{schoolId}/products/{productId}/plans`, or `communityId` with one from `GET /v1/public/{schoolId}/communities/{communityId}/plans`. Nothing is charged and no sign-in is needed; the session lasts 30 minutes, and a signed-in learner pays with `POST /v1/learner/checkout-sessions/{sessionId}/checkout`.",
  getCheckoutSession:
    "Reads a checkout session made with `POST /v1/public/{schoolId}/checkout-sessions`: its items, price, discount and status. After the learner returns from paying, read `checkoutStatus` for the result of the payment. An expired session returns 404, unless its payment was started recently.",
  applyCheckoutSessionCoupon:
    "Applies a discount code to an open checkout session, replacing any code already on it, and returns the session with the new price. A code that can't be used is refused with a reason such as `coupon_not_found`, `coupon_expired`, `coupon_used_up` or `coupon_not_applicable`; `coupon_trial_unsupported` means the learner's free trial is available and can't be combined with a code. Once payment has started, the answer is `checkout_session_started`.",
  removeCheckoutSessionCoupon:
    "Removes the discount code from a checkout session and returns the session at its normal price. Sessions without a code are returned unchanged; once payment has started, the call is refused with `checkout_session_started`.",
  setCheckoutSessionOrderBump:
    "Adds the extra product offered in the session's `orderBump` to the checkout and returns the new total. Nothing is charged until the learner pays. Refused with `order_bump_unavailable` when the checkout has no such offer, `order_bump_already_owned` when the learner has the product, and `checkout_session_started` once payment has started.",
  removeCheckoutSessionOrderBump:
    "Takes the extra product off a checkout session and returns the new total. The offer itself stays available and can be added again; once payment has started, the call is refused with `checkout_session_started`.",
  listPublicCommunities:
    "Always returns 404: schools have no public community catalog. Read one community by its id or slug with `GET /v1/public/{schoolId}/communities/{communityId}` instead; `GET /v1/public/{schoolId}/site/sitemap` lists the slugs of the communities search engines may index.",
  listPublicEvents:
    "Lists a school's events that are open to everyone, either `upcoming` (the default, including events in progress) or `past`. Community and product events are left out, even for signed-in learners. Join links and recordings are only given to a signed-in learner of the school; `signInToJoin` and `signInToWatch` tell visitors when signing in would give them one.",
  getPublicEvent:
    "Reads one public event by the id from `GET /v1/public/{schoolId}/events`. A signed-in learner of the school also gets their RSVP, the join link from 15 minutes before the start until the end, and the recording afterwards. Drafts and events for a community or product return 404.",
  getPublicEventCalendar:
    "Returns a public event as a calendar (.ics) file: a JSON object with the file name, content type and file content. Needs an event id from `GET /v1/public/{schoolId}/events`; the calendar entry links to the event's page, not to the meeting.",
  getPublicCommunity:
    "Reads a community by its id or slug, with its description, featured image, and member and post counts. A signed-in learner of the school also gets their own membership. Returns 404 when the community is turned off.",
  listPublicCommunityPlans:
    "Lists the plans a community can be joined with, including prices, free trials, the published products each plan includes and the spaces it unlocks. Takes the community's id or slug. Paid plans are left out while the school can't accept payments.",
  getPublicSiteSettings:
    "Reads what is needed to show a school's website: branding, theme, language, code snippets, cookie banner settings and the site's address. Code snippets are left empty with `ownerOnlyCodeInjection: true` while the school's plan keeps them private.",
  getPublicSitePage:
    "Reads the published version of a website page by the `slug` query parameter, with its layout blocks and search engine details. An empty slug is the home page; other slugs are listed in `GET /v1/public/{schoolId}/site/sitemap`. Returns 404 when no published page has the slug, or when it is the sales page of an unpublished product.",
  getPublicSiteSitemap:
    "Lists the slug, title and last update of a school's published pages, public products, communities and blog posts, for building a sitemap. Pages, products and communities hidden from search engines are left out.",
  listPublicSiteBlogs:
    "Lists all of a school's published blog posts, newest first, with their content and author. The list isn't paged.",
  getPublicSiteBlog:
    "Reads one published blog post by its slug, from `GET /v1/public/{schoolId}/site/blogs`. Drafts return 404.",
  subscribeNewsletter:
    "Signs an email address up for a school's marketing emails and adds it to the school's contacts. Returns `subscribed`, or `confirmation_sent` when the school asks people to confirm: they are emailed a link and are subscribed only after `POST /v1/public/{schoolId}/newsletter/confirm`. When `GET /v1/public/captcha` returns a site key, the `x-captcha-response` header is required.",
  unsubscribeNotificationEmails:
    "Turns off a learner's notification emails with the token from an unsubscribe link in one of those emails; no sign-in is needed. The link covers either one notification type or all of them, and `changedTypes` lists the ones that were on before. Marketing emails are not affected.",
  resubscribeNotificationEmails:
    "Turns a learner's notification emails back on, with the same token used to unsubscribe. For a link that covers all notifications, send the `changedTypes` from `POST /v1/public/{schoolId}/notification-emails/unsubscribe/{token}` as `types` to restore only those; without `types`, every type is turned on.",
  confirmNewsletterSubscription:
    "Completes a newsletter signup with the token from the confirmation email, and subscribes the person to the school's marketing emails. An invalid or expired token is refused with a 400; sign up again with `POST /v1/public/{schoolId}/newsletter/subscribe` to get a new email.",
  listPublicPlans:
    "Lists the active plans a published product can be bought with, including price, billing interval and free trial. Takes the product's id or slug, from `GET /v1/public/{schoolId}/products`. Paid plans are left out while the school can't accept payments.",
  getPublicProduct:
    "Reads a published product by its id or slug, with its sections and published lessons. Lesson content is included only where the caller may open it: free preview lessons for everyone, and unlocked lessons for a signed-in learner with access, for whom `enrolled` is true.",
  getPublicLoginMethods:
    "Lists the ways learners can sign in to a school right now: `email`, `google` or `sso`, with the name to show for single sign-on. Use it to decide which sign-in options to offer.",
  signUpForLeadMagnet:
    "Gives an email address free access to a lead magnet product, signs it up for the school's marketing emails and emails a link to the product; a school that confirms newsletter signups also sends a confirmation email. The product must be published, marked as a lead magnet and have one active plan, a free one, or the answer is 404. When `GET /v1/public/captcha` returns a site key, the `x-captcha-response` header is required.",
  getPublicLessonMedia:
    "Returns the URL and file details of a lesson's main video, audio, document or other file. Free preview lessons are open to everyone; other lessons need a signed-in learner with access and are refused with `not_enrolled`, or with `lesson_locked` and the `availableAt` time when they open later. Links to private files are temporary, so request them again when needed. With `stored=true` only access and the file's details are checked and no fresh link is made, so the `url` of a private file may not open. Lesson ids come from `GET /v1/public/{schoolId}/products/{productId}`.",
  getPublicLessonMediaItem:
    "Returns the URL and file details of one file used in a lesson: its main file, or one placed in its content, where the `mediaId` comes from. The lesson's access rules apply, with `not_enrolled` or `lesson_locked` when the caller can't open it. Files the published lesson doesn't use return 404.",
  getLearnerScormRuntime:
    "Reads the signed-in learner's saved SCORM state for a lesson, so the package can resume where they left off; it is empty before the first save. Needs a SCORM lesson of a product from `GET /v1/learner/products`. Lessons that haven't opened yet are refused with `lesson_locked`.",
  updateLearnerScormRuntime:
    "Saves SCORM values for the signed-in learner and returns the full state. Send one `element` and `value`, or up to 100 in `updates`, keyed by dotted SCORM paths such as `cmi.core.lesson_status`; other saved values are kept. This doesn't complete the lesson: call `POST /v1/learner/lessons/{lessonId}/complete` for that.",
  getLearnerQuizAttempt:
    "Reads the signed-in learner's latest attempt at a lesson's quiz: score, pass or fail, and their answers. Returns null when they haven't attempted the current quiz, including after the school replaces it. Correct answers are included only when the quiz is set to show them.",
  evaluateLearnerQuiz:
    "Grades the signed-in learner's answers to a lesson's quiz, saves the attempt and returns the score and whether they passed. Send the quiz's id as `quizId` and, in `answers`, the chosen option ids for each question id, all from the lesson's content. A learner can make 30 attempts in 10 minutes per product; `quiz_changed` means the quiz was replaced and the lesson must be read again. Passing doesn't complete the lesson.",
  learnerRequestEmailCode:
    "Emails a 6-digit sign-in code, valid for 10 minutes, to an address for the school named in the `X-School-ID` header. Exchange it at `POST /v1/learner/auth/email-code/verify`. Asking again within 30 seconds is refused with `sign_in_code_cooldown`, too many codes with `sign_in_code_limit`, and an address that must use single sign-on with `sso_required`. When `GET /v1/public/captcha` returns a site key, the `x-captcha-response` header is required.",
  learnerVerifyEmailCode:
    "Checks the code from `POST /v1/learner/auth/email-code` and signs the learner in, creating their account at the school if they are new. Needs the `X-School-ID` header; the response sets the learner session cookie, and `needsName` is true when the learner still has to give their name. A wrong, used or expired code is refused with `invalid_code`, and a code stops working after 5 attempts.",
  learnerStartGoogleSignIn:
    "Starts Google sign-in for the school in the `X-School-ID` header and returns a `url`, valid for 10 minutes, to open in the learner's browser. Send the school website's `host` and a random `nonce` of at least 32 characters, and keep the nonce in the `courselit.login.nonce` cookie. After Google, the browser returns to `/auth/complete` on that host with a ticket for `POST /v1/auth/tickets/consume`. Refused with `sign_in_method_disabled` when the school doesn't offer Google.",
  learnerStartSsoSignIn:
    "Starts single sign-on with the identity provider of the school in the `X-School-ID` header and returns a `url` to open in the learner's browser. Takes the same `host`, `nonce` and optional `next` as `POST /v1/learner/auth/google`, and ends the same way, with a ticket for `POST /v1/auth/tickets/consume`. Refused with `sso_not_available` when the school has no active single sign-on.",
  consumeSchoolAuthTicket:
    "Finishes a Google or single sign-on sign-in by exchanging the ticket the browser returned with for a learner session, set as a cookie. Needs the `X-School-ID` header and the `courselit.login.nonce` cookie holding the nonce the sign-in was started with. A ticket works once and for one minute; otherwise it is refused with `invalid_ticket`.",
  learnerSignOut:
    "Ends the current learner session and clears its cookie. Other sessions of the learner stay signed in, and the call succeeds even without a session.",
  learnerMe:
    "Reads the signed-in learner's profile at the school: name, email, photo, bio, headline, location, links and whether they get marketing emails. Returns 401 without a valid session, so it also tells whether someone is signed in.",
  getLearnerSiteCodeInjection:
    "Reads the code snippets a school adds to its website, with the cookie banner settings they run behind. Only the school's owner, signed in to the website as a learner, may read them; anyone else gets a 403. It lets owners preview code that `GET /v1/public/{schoolId}/site/settings` leaves out while the plan keeps it private.",
  recordLearnerCookieConsent:
    "Saves a visitor's cookie banner choice in the school's consent log. No sign-in is needed, but the `X-School-ID` header is; send the visitor's `consentId` (a UUID your site keeps in a cookie), the accepted categories and the `revision` from the `cookieConsent` part of `GET /v1/public/{schoolId}/site/settings`. Refused with `unknown_revision` or `categories_do_not_match_action` when they don't fit the banner.",
  linkLearnerCookieConsent:
    "Attaches cookie choices made before signing in to the signed-in learner, using the `consentId` they were saved with in `POST /v1/learner/site/cookie-consent`. Returns how many entries were linked; entries that already belong to a learner are not changed.",
  updateLearnerProfile:
    "Changes the signed-in learner's name, photo, bio, headline, location, links or marketing email choice; fields left out keep their value, and `links` replaces the whole list. For a new photo, send the `avatarMediaId` from `POST /v1/learner/profile-media`, or null to remove it. Setting `emailUpdatesEnabled` subscribes the learner to the school's marketing emails or unsubscribes them.",
  exportLearnerData:
    "Returns a copy of the personal data the school holds about the signed-in learner. `format` is `json` (the default) or `zip`, which returns the same data as a base64-encoded archive with a CSV file per list. Limited to 5 exports an hour.",
  requestLearnerAccountDeletion:
    "Records the signed-in learner's request to delete their account and notifies the school's owner and the team members who can delete contacts. Nothing is deleted until the school does it. Asking again within 7 days returns the earlier request without a new notification; the school's owner is refused with `school_owner`.",
  cancelLearnerAccountDeletionRequest:
    "Withdraws the signed-in learner's account deletion request and tells the school to keep the account. Succeeds without doing anything when there is no request.",
  createLearnerMembership:
    "Gives the signed-in learner access to a product without payment and returns the membership; calling it again is safe. The published product needs a free plan, or no plans at all and not be sold through a paid community plan; otherwise the call is refused with `checkout_required` and the learner has to buy it with `POST /v1/public/{schoolId}/checkout-sessions`. `membership_rejected` means the school has refused this learner.",
  learnerCreateDownloadLink:
    "Creates a download token, valid for 2 days, for a download product the signed-in learner has access to. Fetch the files as a zip from `/v1/learner/downloads/{token}` with the same learner's session. Product ids come from `GET /v1/learner/products`; products of another kind return 404.",
  learnerCheckout:
    "Starts a payment for one product plan for the signed-in learner and returns the provider's `checkoutUrl` or `checkoutData` to pay with; access is given once the payment succeeds. Free plans and fully discounted purchases give access at once. Needs an `Idempotency-Key` header, and repeating a key returns the same checkout. Refused with `already_member` when the learner has access, `subscription_past_due` when a renewal is unpaid, and `provider_unavailable` when the school can't take payments.",
  startLearnerCheckoutSession:
    "Starts the payment for a session from `POST /v1/public/{schoolId}/checkout-sessions` as the signed-in learner, with its discount code and extra product, and returns the provider's `checkoutUrl` or `checkoutData`. Purchases with nothing to pay complete at once. Calling it again for the same session returns the same payment, so no idempotency key is needed. Refused with `already_member`, `checkout_session_already_claimed` when another learner started it, or `joining_reason_required` when a community asks for one.",
  getLearnerCheckout:
    "Reads the status of a product checkout the signed-in learner started, by the `id` from `POST /v1/learner/checkout`. Use it after the learner returns from paying to see whether the payment went through. Community checkouts are read with `GET /v1/learner/community-checkouts/{checkoutId}`.",
  learnerCompleteLesson:
    "Marks a lesson complete for the signed-in learner; completing a course's last lesson also issues its certificate, if it has one, and returns its id. Needs access to the lesson's product. Refused with `need_to_pass` until the lesson's quiz is passed, `live_session_not_started` before its last live session begins, `scorm_content_incomplete` until its SCORM package reports that the learner completed or passed it, and while it reports a failed test, and `lesson_locked` before it opens.",
  stripeWebhook:
    "Receives events from a school's own Stripe account and updates purchases: it gives access after a payment, renews or ends subscriptions, and records refunds and disputes. Called by Stripe, not by API clients; the raw body must carry a valid `Stripe-Signature` header. Repeated events are acknowledged with `duplicate: true`, and events unrelated to the school's sales with `status: ignored`.",
  razorpayWebhook:
    "Receives events from a school's own Razorpay account and updates purchases, subscriptions and the learner's access to match. Called by Razorpay, not by API clients; the raw body must carry a valid `X-Razorpay-Signature` header. Repeated events are acknowledged with `duplicate: true`, and events unrelated to the school's sales with `status: ignored`.",
  listLearnerProgress:
    "Lists the signed-in learner's progress in the product given by the required `productId` query parameter, from `GET /v1/learner/products`, with when each lesson was started and completed. Lessons without progress are left out, and the list is empty when they have no access to the product.",
  listLearnerPurchases:
    "Lists the signed-in learner's payments for products and communities at this school, newest first, with the plan, items, discount, refunded amount and status. Free trials that haven't been charged yet are included, without a `paymentId`. For a subscription, `subscription` says whether it still renews and, once cancelled, when access ends. Returns at most the latest 200.",
  listLearnerCertificates:
    "Lists the certificates issued to the signed-in learner, oldest first, each with a `verificationId` that others can check at `GET /v1/public/{schoolId}/certificates/{verificationId}`. Revoked certificates are included, with `revokedAt` set.",
  verifyCertificate:
    "Confirms that a school issued a certificate and returns the learner's name, the course, the issue date and the certificate's design. Accepts the `verificationId` or the certificate's id. Unknown and revoked certificates return 404.",
};
