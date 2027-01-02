/** API reference text for operations no AI tool describes: the school, its team, billing, products, contacts and media. */
export const SCHOOL_DESCRIPTIONS: Readonly<Record<string, string>> = {
  health:
    "Reports that the API process is running, with its service name and version. It needs no credentials and doesn't check the database; use `GET /ready` for that.",
  ready:
    "Checks whether the API can serve requests, including whether its database is reachable. Answers 200 when ready and 503 when not, with each check's result in `checks`. It needs no credentials.",
  getSupportChatSettings:
    "Reads whether the in-app support chat is available and, when it is, what the admin app needs to load it. The chat exists only on the hosted product, so `enabled` can be false. Works only from a signed-in browser session.",
  createSupportSession:
    "Starts a support chat session for the signed-in team member and returns the `token` the chat opens with. The person's name and email, the school's name and address, the `page` they are on and any `error` you send are shared with CourseLit support. Works only from a signed-in browser session; answers 404 when the chat is off (see `GET /v1/support/chat`) and `support_unavailable` when a session can't be started.",
  listAdminNotifications:
    "Lists the signed-in team member's own notifications in this school, newest first, up to 50 a page; pass `nextCursor` back as `cursor` for the next page. Unread ones have a null `readAt`. Works only from a signed-in browser session.",
  markAdminNotificationRead:
    "Marks one of the signed-in team member's notifications as read and returns it. Takes the `notificationId` from `GET /v1/notifications`; one that is already read keeps its original read time. Works only from a signed-in browser session.",
  markAllAdminNotificationsRead:
    "Marks every unread notification of the signed-in team member in this school as read. Other team members' notifications don't change. Works only from a signed-in browser session.",
  listProducts:
    "Lists the school's courses and downloads, drafts included, most recently updated first, with each product's customer count and lifetime sales in the currency's minor unit. Filter with `kind` (`course` or `download`), and pass `nextCursor` back as `cursor` for the next page of up to 50.",
  listContacts:
    "Lists the school's contacts, learners and newsletter subscribers alike, a page at a time with the `total`. Search with `q`, or narrow the list with a `segmentId` from `GET /v1/contact-segments` or a `filter` (a contact filter as a JSON string). Segments and filters are refused with `email_not_ready` until the school's email is set up.",
  getContact:
    "Reads one contact's profile, account status, last activity, marketing subscription and tags. Takes the `contactId` from `GET /v1/contacts`.",
  updateContact:
    "Changes a contact's name, bio, avatar or status; fields you leave out stay as they are. Takes the `contactId` from `GET /v1/contacts`, and an avatar must be a public PNG, JPEG or WebP image from `GET /v1/media` (otherwise `avatar_media_not_found`). Setting `status` to `deactivated` signs the person out everywhere at the school; the owner (`cannot_deactivate_school_owner`), your own account (`cannot_deactivate_own_account`) and team members you may not manage (`contact_is_team_member`) are refused.",
  updateContactMarketing:
    "Subscribes a contact to the school's marketing email or unsubscribes them, and sets their tags. Takes the `contactId` from `GET /v1/contacts`; `tags` replaces the whole list, so include the ones to keep. A subscription change is recorded in the contact's consent history.",
  deleteContact:
    "Permanently deletes a contact and their personal data. It first cancels their product and community subscriptions with the payment provider, then ends their sessions and erases the account in the background; payments and invoices are kept without the person's details. Takes the `contactId` from `GET /v1/contacts`. Refused with `provider_unavailable` when a product subscription can't be cancelled, `cannot_delete_school_owner` for the owner, and `contact_is_team_member` for team members you may not manage.",
  listContactSegments:
    "Lists the school's saved contact segments with the filter each one applies. Use a segment's `id` as `segmentId` in `GET /v1/contacts`. `unsupportedCount` says how many more segments exist whose filters can't be shown here.",
  createProduct:
    "Creates a course or a download as an unlisted draft, together with its sales page. Without a `slug` the address is made from the title. A course starts without sections and a download with one section for its files; `leadMagnet` is for downloads only and also adds a free plan. Refused with `slug_taken` when the address is in use. Publish it later with `PATCH /v1/products/{productId}`.",
  updateProduct:
    "Changes a product's title, address, description, image, privacy, certificate, discussions or lead magnet setting, or publishes and unpublishes it with `status`. Takes the `productId` from `GET /v1/products`. Publishing needs an active plan or a community plan that includes the product (`payment_plan_required`), at least one published lesson or file (`course_lessons_required`, `download_files_required`) and, unless a free plan lets people in, a connected payment provider (`payment_provider_required`). Publishing also gives the product to members of community plans that include every product.",
  deleteProduct:
    "Permanently deletes a product with its sections, lessons, sales page and certificate template, and any media file that nothing else uses. Takes the `productId` from `GET /v1/products`. Refused with `product_financial_history` once it has a payment or subscription, and with `product_checkout_open` while a buyer may still be on its payment page; set it back to draft instead.",
  getProduct:
    "Reads one product for its authors, with all its sections and lesson summaries, drafts included, and whether an active community plan includes it. Takes the `productId` from `GET /v1/products`.",
  readPreviewProduct:
    "Reads a product as a learner would see it, before it is published and with draft lessons included. Send the `token` from `POST /v1/products/{productId}/preview` in the `x-preview-token` header; it works only for that product. An expired token, or one for another product, answers 404.",
  getPreviewLessonMedia:
    "Returns the URL and details of a lesson's own media file, such as its video, audio or package, in a product preview. Needs the `lessonId` from `GET /v1/preview/products/{productId}` and the `token` from `POST /v1/products/{productId}/preview` in the `x-preview-token` header. URLs of private files expire, so request a new one rather than storing it.",
  getPreviewLessonMediaItem:
    "Returns the URL and details of one media item that a lesson uses, either its own file or one placed in its content, in a product preview. Needs the `token` from `POST /v1/products/{productId}/preview` in the `x-preview-token` header; media the lesson doesn't use answers 404. URLs of private files expire, so request a new one rather than storing it.",
  processScormPackage:
    "Reads an uploaded SCORM package, sets it as the lesson's file in place of any earlier one, and returns its version, title and entry point. When `scoCount` is above 1, learners can only open the first activity. Needs a `lessonId` of a SCORM lesson from `GET /v1/products/{productId}` and the `mediaId` of the zip file from `POST /v1/media`. Refused with `plan_required` when the school's plan doesn't include SCORM, `scorm_package_too_large` above 300 MB, and `scorm_manifest_missing` or `scorm_entry_point_not_found` for a broken package.",
  authorizeMediaUpload:
    "Starts a file upload and returns where and how to send the file: `uploadUrl`, `uploadProtocol`, `uploadMethod`, `uploadHeaders` and `uploadFields`. After sending the file there, save it with `POST /v1/media`, passing the `uploadId` and `authorizationToken` from this response. Files are private unless `accessPolicy` is `public`. Refused with `plan_limit_reached` when the file is too large or doesn't fit in the plan's storage, and with `unsupported_media_type` when `purpose` doesn't take that type of file.",
  finalizeMediaUpload:
    "Saves an uploaded file to the media library and returns the media item, whose `id` other endpoints take as `mediaId`. Needs the `uploadId` and `authorizationToken` from `POST /v1/media/upload-authorizations`, after the file has been sent. Refused with `invalid_upload_authorization` when the token is wrong or expired, `media_content_mismatch` when the content isn't the type that was declared, and `media_already_registered` when the file is already saved; a file that fails the checks is discarded.",
  listMedia:
    "Lists the school's media files, newest first, up to 50 a page, with how many places use each one. `category` is `library` (the default) for files the team added or `user_uploads` for files learners uploaded; `search` matches the file name and type, and `accessPolicy` keeps only public or private files. Pass `nextCursor` back as `cursor` for the next page.",
  getMedia:
    "Reads one media file's details, including its URL, size, alt text, access and how many places use it. Takes the `mediaId` from `GET /v1/media`.",
  updateMedia:
    "Changes a media file's alt text, caption or access; the file itself can't be replaced. Takes the `mediaId` from `GET /v1/media`. Only images, video, audio and PDFs can be made public; other types are refused with `unsupported_public_type`.",
  deleteMedia:
    "Permanently deletes a media file from the library and from storage. Takes the `mediaId` from `GET /v1/media`. Refused with `media_in_use` while anything uses it; `GET /v1/media/{mediaId}/references` lists where.",
  listMediaReferences:
    "Lists the places that use a media file, such as lessons, products, pages and community posts, as a `resourceType` and `resourceId`. Takes the `mediaId` from `GET /v1/media`; a file can be deleted only when this list is empty.",
  getBillingCatalog:
    "Lists the CourseLit plans a school can buy, with prices in minor units, billing intervals, what each plan allows and the free trial days the signed-in account would get. These are the plans schools pay CourseLit for, not the plans a school sells. `POST /v1/school/billing/checkout` needs the `catalogRevision` from here. Works with a browser session or OAuth, not an API key.",
  getEntitlement:
    "Reads which paid CourseLit plan the school has and the status of that subscription; `entitled` is true only when a paid plan is active. Needs the `billing:read` permission. Works with a browser session or OAuth, not an API key.",
  listSchools:
    "Lists the schools whose team the signed-in account belongs to, and whether the account may create another one (`canCreateSchool`). Use a school's `id` in the `X-School-Id` header to choose the school for other requests. Works with a browser session or OAuth, not an API key.",
  listSchoolTeam:
    "Lists the school's team members with their permissions, the invitations still waiting for an answer, and the caller's own membership as `viewer`. The `id` values here are what the other team endpoints take. Works only from a signed-in browser session.",
  removeSchoolTeamMember:
    "Removes someone from the school's team, which ends their admin access at once and any community moderator role; they stay a contact of the school. Pass the member's `id` from `GET /v1/school/team` as `userId`. The owner can't be removed (`owner_cannot_be_removed`), and team members can't remove someone who holds permissions they may not grant themselves. Works only from a signed-in browser session.",
  updateSchoolTeamMember:
    "Replaces a team member's permissions with the list you send. Pass the member's `id` from `GET /v1/school/team` as `userId`, and its `version` as `expectedVersion` to be refused with `version_conflict` if someone changed the member meanwhile. You can't change the owner or yourself, or grant permissions you may not pass on. Works only from a signed-in browser session.",
  leaveSchoolTeam:
    "Takes the signed-in person off the school's team, which ends their admin access at once and any community moderator role. The owner is refused with `sole_owner` and has to hand over the school first with `POST /v1/school/team/transfer-ownership`. Works only from a signed-in browser session.",
  transferSchoolOwnership:
    "Makes another team member the owner of the school. The previous owner stays on the team without any permissions until the new owner grants some. Takes the member's `id` from `GET /v1/school/team` as `targetMemberId`. Only the owner can do this, from a browser session signed in within the last 10 minutes (`recent_authentication_required`).",
  createSchoolTeamInvitation:
    "Invites someone to the school's team by email with the permissions you list, and emails them a link that works for 7 days. At least one permission is needed (`permissions_required`), and you can't grant ones you may not pass on. Refused with `already_member` or `already_invited` when it applies, `sso_linked_account` when the address belongs to a learner with single sign-on, and `invite_limit_reached` or `too_many_pending_invites` when the school sends too many. Works only from a signed-in browser session.",
  resendSchoolTeamInvitation:
    "Emails a pending team invitation again with a new link that works for 7 days; the earlier link stops working. Takes the `invitationId` from `GET /v1/school/team`. Counts toward the school's daily invitations, so it can be refused with `invite_limit_reached`. Works only from a signed-in browser session.",
  revokeSchoolTeamInvitation:
    "Cancels a pending team invitation, so its link stops working. The invited person isn't told. Takes the `invitationId` from `GET /v1/school/team`; an invitation that was already answered or cancelled answers 404. Works only from a signed-in browser session.",
  createSsoConnection:
    "Creates a SAML connection through which the school's learners can sign in with their organization's identity provider. Send the provider's `metadataXml`, or at least its `idpEntityId` (`idp_entity_id_required`). It starts as a draft: add and verify a domain, test it, then turn it on with `POST /v1/sso/connections/{connectionId}/activate`. A school can have 10 connections (`too_many_connections`), and the owner is emailed about the change. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  updateSsoConnection:
    "Changes a connection's name, sign-in URL, certificates, subject attribute, enforcement or session length. Takes the `connectionId` from `GET /v1/sso/connections`. Changing the sign-in URL, certificates or subject attribute of a connection that is on sends it back to draft and signs out everyone who came through it, until it is tested and turned on again. The identity provider's entity ID can't change (`idp_entity_id_immutable`); create a new connection instead. The owner is emailed. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  deleteSsoConnection:
    "Permanently deletes a connection with its domains and learners' links to it, and signs out everyone who came through it. Takes the `connectionId` from `GET /v1/sso/connections`. The learners' accounts stay, and the owner is emailed. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  addSsoDomain:
    "Adds an email domain to a connection and returns the DNS TXT record (`verificationRecord`) that proves the school owns it. Publish the record, then call `POST /v1/sso/connections/{connectionId}/domains/{domain}/verify`. Takes the `connectionId` from `GET /v1/sso/connections`. Refused with `domain_already_added` when any of the school's connections has the domain, and `too_many_domains` above 20. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  verifySsoDomain:
    "Looks up the domain's DNS TXT record and marks the domain as verified when it is found. A missing record isn't an error: the response has `verified` set to false, so try again once DNS has updated. Takes a domain added with `POST /v1/sso/connections/{connectionId}/domains`; a school gets 30 checks an hour. Keep the record in place, because it is checked again every week. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  deleteSsoDomain:
    "Removes an email domain and its verification from a connection. Adding it again gives a new DNS record to publish. Takes the `connectionId` and domain from `GET /v1/sso/connections`, and the owner is emailed. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  startSsoConnectionTest:
    "Starts a test sign-in for a draft or active connection and returns the `url` to open in the browser within 10 minutes. The test doesn't sign anyone in as a learner. `returnUrl` must be a page of the admin app (`return_url_not_allowed`); the browser comes back to it with the test's id in the `ssoTest` query parameter, for `GET /v1/sso/connections/{connectionId}/test-results/{requestId}`. Refused with `incomplete_configuration` when the sign-in URL or certificate is missing. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  getSsoConnectionTestResult:
    "Reads what the identity provider sent in a test sign-in: whether it worked, the reason if not, and the subject, email, name and attributes. The `requestId` is the `ssoTest` value on the return URL of `POST /v1/sso/connections/{connectionId}/test`. Only the person who started the test can read it, for 15 minutes; after that it answers 404. Works only from the owner's signed-in browser session.",
  activateSsoConnection:
    "Turns a connection on, so learners can sign in through it. It needs complete settings (`incomplete_configuration`), a verified domain (`no_verified_domain`), a passed test of the current settings (`not_tested`), a plan with single sign-on (`plan_required`) and no other connection turned on (`another_connection_active`). If it is required for its domains, learners on them who signed in another way are signed out. The owner is emailed. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  disableSsoConnection:
    "Turns a connection off and signs out everyone who came through it. Its settings, domains and learners' links stay, so it can be turned on again with `POST /v1/sso/connections/{connectionId}/activate`. The owner is emailed. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  unlinkSsoIdentity:
    "Removes the link between a learner's account and their identity provider, and ends their single sign-on sessions. The account and its purchases stay. Pass the contact's `id` from `GET /v1/contacts` as `schoolAccountId`; a learner without a link answers 404. The owner is emailed. Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  createSchool:
    "Creates a school owned by the signed-in account and selects it for the browser session. On the hosted product it stays offline until `POST /v1/school/billing/checkout` is completed, and an account can create only so many a day (`school_creation_limit`); a self-hosted installation has one school, created by its super admin (`school_limit_reached`). Refused with `subdomain_taken` when the address is in use; check it first with `GET /v1/schools/subdomain-availability`. Works only from a signed-in browser session.",
  checkSchoolSubdomain:
    "Checks whether a `subdomain` can be used for a new school. When it can't, `reason` is `invalid` or `taken`, and a taken one comes with up to three free `suggestions`. Nothing is reserved, so `POST /v1/schools` can still find it taken. Works only from a signed-in browser session.",
  startSchoolBillingCheckout:
    "Starts buying a CourseLit plan for the school and returns the `checkoutUrl` where the owner pays. Take `plan`, `interval` and `catalogRevision` from `GET /v1/billing/catalog`; an outdated revision is refused with `billing_catalog_changed`. A school that already has a plan is refused with `active_subscription_exists`, and a self-hosted one with `billing_not_available`. Works only from the owner's signed-in browser session.",
  getSchoolBillingPlan:
    "Reads the school's CourseLit plan: its price, status, trial and period end, and whether it can be cancelled or resumed now. On a self-hosted installation `billingAvailable` is false and there is no plan. Works only from the owner's signed-in browser session.",
  getSchoolBillingUsage:
    "Reads how much storage the school uses and how many marketing emails it has sent this month, next to what its plan allows. `allowed` is null when unlimited, and `used` is null when the count can't be read right now. Works only from the owner's signed-in browser session.",
  cancelSchoolBillingPlan:
    "Schedules the school's CourseLit plan to end when the paid period does; the school keeps the plan until then. A new owner can cancel a plan the previous owner pays for, but not resume it. Undo it before that date with `POST /v1/school/billing/resume`. Refused with `billing_not_available` on a self-hosted installation. Works only from the owner's signed-in browser session.",
  resumeSchoolBillingPlan:
    "Undoes a scheduled cancellation, so the school's CourseLit plan renews and is charged as before. It works while `canResume` is true in `GET /v1/school/billing`. Refused with `plan_paid_by_previous_owner` when someone who owned the school before pays for the plan; a new plan can be bought once it ends. Refused with `billing_not_available` on a self-hosted installation. Works only from the owner's signed-in browser session.",
  getSchoolOnboarding:
    "Reads how far the setup wizard is, its saved draft, and the checklist of what the school still has to do, such as connecting payments or publishing legal pages. Checklist items are worked out from the school's current state. Works only from the owner's signed-in browser session.",
  updateSchoolOnboarding:
    "Saves the setup wizard's step, status and draft, hides the checklist or the resume prompt, or marks checklist items as done with `markDone`. The top-level fields of `draft` are merged into the saved draft; anything you leave out stays as it is. Works only from the owner's signed-in browser session.",
  getMarketingPreference:
    "Reads whether the signed-in user gets CourseLit's own product news by email, and whether they have been asked yet. `available` is false on an installation that doesn't send any, such as a self-hosted one. This is not about a school's newsletters. Works only from a signed-in browser session.",
  updateMarketingPreference:
    "Subscribes the signed-in user to CourseLit's own product news, or unsubscribes them. `subscribed` can still be false in the answer to a request to subscribe, when the address can't get marketing email because of an earlier spam complaint. Refused with `email_not_verified`, `marketing_not_available`, or `mail_unavailable` when nothing was saved and it should be tried again. Limited to 10 changes an hour. Works only from a signed-in browser session.",
  listAiConnections:
    "Lists the AI assistants the signed-in user has given access to their account, with when each was connected and last used, and the `mcpUrl` for connecting another. Only the user's own connections are listed. Works only from a signed-in browser session.",
  disconnectAiConnection:
    "Removes an AI assistant's access to the signed-in user's account and deletes its tokens; it has to be authorized again to reconnect. Takes the `connectionId` from `GET /v1/ai-connections`. Works only from a signed-in browser session.",
  selectSchool:
    "Chooses the school that requests from the signed-in account use when they don't send an `X-School-Id` header. Takes a school's `id` from `GET /v1/schools`; a school whose team the account isn't on is refused. Works only from a signed-in browser session.",
  listApiKeys:
    "Lists the school's API keys that haven't been revoked, expired ones included, with their permissions, who created them and when they were last used. The keys themselves are never shown again, only a `prefix` to recognize them by. Works only from the owner's signed-in browser session.",
  createApiKey:
    "Creates an API key for this school with exactly the permissions you list. The full `key` is only in this response, so store it now. `expiresAt` is optional and at most about two years ahead (`api_key_expiry_out_of_range`); a school can have 50 active keys (`api_key_limit_reached`). Only the owner can do this, from a browser session signed in within the last 10 minutes.",
  revokeApiKey:
    "Revokes an API key at once, so requests with it are refused; this can't be undone. Pass the key's `id` from `GET /v1/api-keys` as `publicId`. Works only from the owner's signed-in browser session.",
  createInvitation:
    "Invites someone to the school's team by email with the permissions you list, and emails them a link that works for 7 days. It does the same as `POST /v1/school/team/invitations`, with the same limits and refusals, such as `permissions_required`, `already_member` and `already_invited`. Works only from a signed-in browser session.",
  previewTeamInvitation:
    "Shows a team invitation before it is answered: the school's name, who sent it, the permissions and when it expires. Takes the `invitationId` and `token` from the emailed link. The signed-in account's verified email must be the invited address, and an expired, answered or cancelled invitation answers 404. Works only from a signed-in browser session.",
  acceptTeamInvitation:
    "Adds the signed-in account to the school's team with the invitation's permissions and returns the `schoolId`. Takes the `invitationId` and `token` from the emailed link. The account's verified email must be the invited address, and an expired, answered or cancelled invitation answers 404. Refused with `already_member`, `sso_linked_account`, or `inviter_ineligible` when whoever sent it may no longer grant these permissions. Works only from a signed-in browser session.",
  rejectTeamInvitation:
    "Declines a team invitation, so its link stops working; the school can invite the person again. Takes the `invitationId` and `token` from the emailed link. The signed-in account's verified email must be the invited address. Works only from a signed-in browser session.",
  acceptInvitation:
    "Accepts a team invitation with only its `token`, adds the signed-in account to the school's team and returns the `schoolId`. The account's own verified email must be the invited address, whatever `email` you send. `POST /v1/team-invitations/accept` does the same with the `invitationId` as well, and refuses for the same reasons. Works only from a signed-in browser session.",
  revokeInvitation:
    "Cancels a pending team invitation, so its link stops working. Takes the `invitationId` from `GET /v1/school/team`, and does the same as `DELETE /v1/school/team/invitations/{invitationId}`. Works only from a signed-in browser session.",
  listStaffNotificationPreferences:
    "Lists every kind of notification a team member can get, such as new sales, enrolments and community activity, and whether the signed-in person gets each one in the app and by email. Preferences are per person and school. Works only from a signed-in browser session.",
  updateStaffNotificationPreference:
    "Turns one kind of notification on or off for the signed-in person, in the app and by email. Takes the `type` from `GET /v1/notification-preferences`, and needs both `appEnabled` and `emailEnabled`. Other team members aren't affected. Works only from a signed-in browser session.",
};
