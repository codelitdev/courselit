/** API reference text for operations no AI tool describes: what learners do in the community and with their notifications. */
export const LEARNER_COMMUNITY_DESCRIPTIONS: Readonly<Record<string, string>> = {
  // Communities and spaces
  listLearnerCommunities:
    "Lists the launched communities the signed-in learner is an active member of, by name. Each one carries their membership, its billing (paid period, free trial, and when access ends once they have left) and `canLeave`, which is false for members of the school's team.",
  listLearnerSpaces:
    "Lists the spaces the signed-in learner can open through their memberships: the community's spaces, and course discussions, which carry a `productId`. `locked` lists community spaces a member can see but not open, with the `upgradePlanIds` that would open them.",
  followLearnerSpace:
    "Follows a space for the signed-in learner, who is then notified of new posts in it. Needs a `spaceId` from `GET /v1/learner/spaces`; a space they can't open returns 404. Following again changes nothing.",
  unfollowLearnerSpace:
    "Stops following a space, so the signed-in learner no longer hears about new posts in it. The choice is remembered: rejoining the community or changing plan doesn't follow the space again.",
  createLearnerSpacePost:
    "Publishes a post by the signed-in learner in a space (`spaceId` from `GET /v1/learner/spaces`), with optional media, GIFs, videos and a poll. `mediaIds` must be the learner's own uploads from `GET /v1/learner/community-media`. The school's team, the space's followers and anyone mentioned are notified. Returns 403 when the learner may not post there, with the reason `community_member_muted` if they are muted.",
  getLearnerSpacePost:
    "Returns one post in a space the signed-in learner can open, with its author, media, reactions and poll. `canModerate` says whether the learner may moderate the space. Returns 404 when the post is deleted or isn't in that space, or the learner can't open the space.",

  // Events
  listLearnerEvents:
    "Lists the events the signed-in learner may attend: public ones, and those for the community or the courses they have access to. Shows upcoming events unless `when` is `past`, and can be narrowed by `audience` and `productId`. Cancelled events are included, drafts never are.",
  getLearnerEvent:
    "Returns one event the signed-in learner may attend, with their answer. `joinUrl` is null until 15 minutes before the start and again after the end; `recordingUrl` appears once the event is over. An event they may not attend returns 404.",
  setLearnerEventRsvp:
    "Records whether the signed-in learner is `going` or `not_going` to an event from `GET /v1/learner/events`, replacing any earlier answer. In a community with points on, going to a community event earns points, and changing the answer takes them back. Refused with `event_cancelled` or `event_ended` once the event no longer takes answers.",
  getLearnerEventCalendar:
    "Returns a calendar file for an event the signed-in learner may attend. The response is JSON: write its `content` (iCalendar text) to a file called `fileName`.",

  // Feed and saved posts
  listLearnerFeed:
    "Lists posts from every space the signed-in learner can open, or from one with `spaceId`. Pinned posts come first, then `sort` orders the rest by latest `activity` (the default), `newest` or `top`, where `period` sets how far back `top` looks. `isNew` and `newCommentsCount` count from the learner's last visit, or from `since` when you pass it; reading the feed doesn't record a visit, `POST /v1/learner/feed/seen` does.",
  markLearnerFeedSeen:
    "Records that the signed-in learner has just looked at their home feed, or at one space's feed when `spaceId` is given. The two are tracked separately, and `GET /v1/learner/feed` marks later posts and comments by other people as new.",
  searchLearnerFeed:
    "Searches titles, bodies and comments of posts in the spaces the signed-in learner can open. Narrow it to one space with `spaceId`, or to one person's writing with `authorId` (the `profileId` of a post's author). Each post appears once, and its `match` says what matched.",
  listLearnerSavedPosts:
    "Lists the posts the signed-in learner saved, latest saved first, each with its `savedAt`. Deleted posts and posts in spaces they can no longer open are left out. Nobody else sees this list.",
  saveLearnerCommunityPost:
    "Saves a post to the signed-in learner's private list, which `GET /v1/learner/saved-posts` returns. Nobody is notified, and saving again keeps the first save time. Returns 404 when the learner can't open the post.",
  unsaveLearnerCommunityPost:
    "Removes a post from the signed-in learner's saved list. It also works for a post that was deleted or that they can no longer open, and changes nothing when the post wasn't saved.",

  // Direct messages
  listLearnerConversations:
    "Lists the signed-in learner's direct conversations that have at least one message, latest message first, with the other person, a preview and the unread count. `enabled` is false, with an empty list, while the community has direct messages off. A banned or suspended member is refused with `restricted`.",
  getLearnerUnreadMessages:
    "Counts the signed-in learner's conversations with unread messages; `unread` counts conversations, not messages. `enabled` is false when direct messages are off or not open to the learner.",
  startLearnerConversation:
    "Opens the signed-in learner's conversation with another person, creating it if there is none. `memberId` is a profile id, such as an `id` from `GET /v1/learner/communities/{communityId}/members`. Nobody is notified until a message is sent. A new conversation is refused with a reason when they may not message that person, such as `disabled`, `not_member`, `blocked`, `team_only` (members may only message the school's team) or `not_visible` (the person isn't in the directory).",
  getLearnerConversation:
    "Returns one of the signed-in learner's conversations, by an id from `GET /v1/learner/conversations`. `canSend` says whether they can write in it now, and `cannotSendReason` why not. Reading it doesn't mark its messages read.",
  listLearnerDirectMessages:
    "Lists the messages in one of the signed-in learner's conversations, newest first; pass `nextCursor` as `cursor` for older ones. A message a moderator removed stays in the list with `removed` true and empty content. Listing doesn't mark messages read: use `POST /v1/learner/conversations/{conversationId}/read`.",
  sendLearnerDirectMessage:
    "Sends a message from the signed-in learner in one of their conversations and marks that conversation read for them. The other person is notified as their settings allow, but several messages in a row make one notification. Refused with the reason `GET /v1/learner/conversations/{conversationId}` gives as `cannotSendReason`, such as `blocked`, `restricted` or `team_only`.",
  markLearnerConversationRead:
    "Marks every message in one of the signed-in learner's conversations read, so its unread count is zero.",
  reportLearnerDirectMessage:
    "Reports a message the signed-in learner received, with a reason. The school's owner and the staff who moderate the community are notified and see only that message, not the rest of the conversation. A message the learner sent, or one already removed, returns 404; reporting the same message twice is refused with `report_exists`.",
  blockLearnerMember:
    "Blocks a person for the signed-in learner: neither can send the other direct messages until the learner unblocks them. `memberId` is the person's profile id, such as `member.id` in a conversation. The person isn't told, and their posts and comments still show.",
  unblockLearnerMember:
    "Unblocks a person the signed-in learner blocked. It changes nothing when they weren't blocked, and doesn't lift a block the other person set.",

  // Community, directory and moderation
  getLearnerCommunity:
    "Returns a launched community with its member and post counts, and the signed-in learner's membership, or null when they have none. A pending membership also says whether its payment was received or is still awaited. `communityId` may be the community's id or slug.",
  listLearnerCommunityMembers:
    "Lists the people in a community's member directory, by name: active members who chose to show in it, and team members who belong to the community. Filter by `search` (name or headline), by `spaceId` (members who can open that space), or by `planId` where the community allows it; `filters` lists the spaces and plans you can use. Returns 404 while the directory is off, or when the learner is neither an active member nor on the team.",
  getLearnerCommunityMember:
    "Returns a member's directory profile: bio, links, answers to the community's profile fields, and recent posts in spaces the signed-in learner can open. `canMessage` says whether the learner may message them. Someone who doesn't show in the directory returns 404, except the learner's own profile.",
  moderateLearnerCommunityMember:
    "Bans, unbans, mutes or unmutes a member, or removes all their posts and comments, for a signed-in community moderator or a team member who moderates the community. `memberId` is the member's profile id; `days` turns a ban into a suspension or limits a mute, and `removeContent` also clears a banned member's posts and comments. Moderation never stops billing, so `billingContinues` says when a subscription is still active. Refused with `cannot_moderate_self` or `cannot_moderate_owner`, and for moderators who aren't on the team also `cannot_moderate_team_member` and `cannot_moderate_moderator`.",
  getLearnerCommunityProfile:
    "Returns whether the signed-in learner shows in a community's member directory, the profile fields the community asks for, and their answers. `alwaysShown` is true for team members in the community, who show whatever they choose. Only active members and the team may read it.",
  updateLearnerCommunityProfile:
    "Changes whether the signed-in learner shows in a community's member directory, and their answers to its profile fields. `customFields` maps field ids from `GET /v1/learner/communities/{communityId}/profile` to answers and replaces all earlier answers; leave it out to keep them.",
  getLearnerCommunityWelcome:
    "Returns a community's welcome message and getting-started checklist for the signed-in member: whether they have seen the message, whether they dismissed the checklist, and which steps are done (complete profile, introduce yourself, first comment). Returns 403 for anyone who isn't an active member.",
  updateLearnerCommunityWelcome:
    "Records that the signed-in member has seen the community's welcome message (`messageSeen`) or dismissed the getting-started checklist (`checklistDismissed`). Both only accept true and can't be undone.",

  // Points, leaderboard and challenges
  getLearnerCommunityGamification:
    "Returns the signed-in member's points, rank this week and streak, with this week's top members and the challenges that haven't ended. When the community has points turned off, `enabled` is false and the rest is empty or zero.",
  getLearnerCommunityLeaderboard:
    "Lists the members with the most points this week, this month or of all time (`period`), with the signed-in member's own rank and points in `viewer`. Members who don't show in the directory appear without their identity, and muted members aren't ranked. Returns 404 when the community has points turned off.",
  joinLearnerCommunityChallenge:
    "Joins a challenge for the signed-in member, with a `challengeId` from `GET /v1/learner/communities/{communityId}/gamification`. Posts and comments made since the challenge started count, so joining can complete it at once. Joining again changes nothing; a finished challenge is refused with `challenge_ended`.",
  leaveLearnerCommunityChallenge:
    "Takes the signed-in member out of a challenge they joined. A challenge they have already completed is refused with `challenge_completed`.",

  // Posts and comments
  getLearnerCommunityPost:
    "Returns a community post by its id alone, with its author, media, reactions, poll and comment count. The signed-in learner must be able to open the post's space; otherwise it returns 403.",
  updateLearnerCommunityPost:
    "Changes a post. Its author can edit the title, content, media and poll, or move it with `spaceId` to another space they can post in; moderators can pin it (`pinned`) and turn its comments off (`commentsLocked`); either can end the poll with `closePoll`. People newly mentioned are notified. Once anyone has voted, changing the poll's options or removing it is refused with `poll_has_votes`, and a muted member with `community_member_muted`.",
  deleteLearnerCommunityPost:
    "Deletes a post and all its comments, and takes back any points they earned. The signed-in learner must be its author or moderate the space it is in.",
  listLearnerCommunityComments:
    "Lists a post's comments in threads: top-level comments oldest first, each followed by all its replies. `limit` counts threads, so a page can hold more items. Pass `commentId` to start at the thread holding that comment, `nextCursor` as `cursor` to go on, or `previousCursor` as `before` to go back.",
  createLearnerCommunityComment:
    "Adds a comment by the signed-in learner to a post, or a reply when `parentCommentId` is given. `mediaIds` must be their own uploads. The learner then follows the post, and the school's team, the post's author, the author of the comment replied to, the post's other followers and anyone mentioned are notified. Refused with `community_member_muted`, or with `community_post_comments_locked` when a moderator turned comments off.",
  updateLearnerCommunityComment:
    "Changes the text and media of the signed-in learner's own comment or reply. `content` is always required; `mediaIds` replaces the attached media, or keeps it when left out. Only people newly mentioned are notified, and a muted member is refused with `community_member_muted`.",
  deleteLearnerCommunityComment:
    "Deletes a comment or reply, and takes back any points it earned. The signed-in learner must be its author or moderate the space it is in. Replies to it stay, under a placeholder.",

  // Media, mentions and GIFs
  authorizeLearnerCommunityMediaUpload:
    "Starts an upload for a post or comment by the signed-in learner and returns where and how to send the file, valid for 10 minutes. Send the file to `uploadUrl`, then register it with `POST /v1/learner/community-media`. Posts and comments take images, videos and PDFs of up to 100 MB, which are always kept private. Returns 403 when the learner may not post anywhere, or with `upload_not_allowed` when the file is over the school's upload limits.",
  finalizeLearnerCommunityMediaUpload:
    "Registers a file sent through `POST /v1/learner/community-media/upload-authorizations`, using its `uploadId`, and returns the media whose `id` goes in a post's or comment's `mediaIds`. Refused with `upload_not_ready` until the file has arrived, and with `media_already_registered` the second time.",
  listLearnerCommunityMedia:
    "Lists the files the signed-in learner uploaded in this school, newest first; `search` matches the file name or type. Their ids can be used as `mediaIds` in posts and comments.",
  listLearnerMentionSuggestions:
    "Suggests up to 8 people the signed-in learner can @mention: the school's team, people who wrote in spaces the learner can open, and members listed in the directory if they can see it. `search` matches the start of any word in a name. Each `id` is a profile id.",
  searchLearnerGifs:
    "Searches GIFs to add to a post, or lists trending ones when `q` is left out. Put a result's `url` in a post's `gifUrls`. `configured` is false, with no results, when GIF search isn't set up on the server.",

  // Reactions, polls, following and reports
  toggleLearnerCommunityReaction:
    "Adds the signed-in learner's emoji reaction to a post, comment or reply, or removes it when they already reacted with that emoji; `active` gives the result. The author is notified when a reaction is added. A muted member is refused with `community_member_muted`.",
  voteLearnerCommunityPoll:
    "Votes in a post's poll for the signed-in learner with option ids from the post's `poll`, and returns the updated poll. The new choice replaces their earlier one, and an empty `optionIds` takes the vote back. Refused with `poll_closed` after voting ends, and with `single_choice_poll` for more than one option in a single-choice poll.",
  toggleLearnerCommunityPostSubscription:
    "Follows a post for the signed-in learner when `subscribed` is true, so they are notified of new comments, or stops following it when false. Commenting on a post follows it automatically. Its author, and people whose comments get a reply, are notified even if they don't follow it.",
  createLearnerCommunityReport:
    "Reports a post, comment or reply to the people who moderate it, with a reason. The school's owner and the staff who handle such reports are notified; the author isn't. Refused with `own_content` for something the signed-in learner wrote, and with `report_exists` when they already reported it.",

  // Notifications
  listLearnerNotifications:
    "Lists the signed-in learner's in-app notifications, newest first, with the total. `readAt` is null for unread ones, and `href` is where the notification leads. Listing doesn't mark them read.",
  listLearnerNotificationPreferences:
    "Lists every kind of notification a learner can get, with whether the signed-in learner receives it in the app and by email. Kinds they never changed show the defaults: always on in the app, and email off for frequent activity such as new posts and reactions.",
  updateLearnerNotificationPreference:
    "Turns one kind of notification on or off for the signed-in learner. `type` comes from `GET /v1/learner/notification-preferences`, and both `appEnabled` and `emailEnabled` must be sent. Push notifications follow the in-app choice.",
  getLearnerNotificationSettings:
    "Returns whether the signed-in learner's community emails are sent as things happen (`instant`) or gathered into one email a day (`daily`).",
  updateLearnerNotificationSettings:
    "Sets whether the signed-in learner's community emails are sent as things happen (`instant`) or gathered into one email a day (`daily`). Emails about their membership are always sent at once, and in-app notifications don't change. Which kinds are emailed at all is set with `PATCH /v1/learner/notification-preferences/{type}`.",
  markLearnerNotificationRead:
    "Marks one of the signed-in learner's notifications read and returns it. The id comes from `GET /v1/learner/notifications`; marking it again keeps the first `readAt`.",
  markAllLearnerNotificationsRead:
    "Marks all of the signed-in learner's unread notifications in this school read.",
  getLearnerPushConfig:
    "Returns whether push notifications are available on this server, and the `publicKey` a browser needs as its application server key to subscribe. `publicKey` is null when they aren't available.",
  createLearnerPushSubscription:
    "Sends the signed-in learner's notifications to a browser as push notifications. The body is the browser's push subscription, made with the key from `GET /v1/learner/push-subscriptions/config`. If another learner of the school used the same browser, its notifications move to this one. Each learner keeps their 10 latest browsers; returns 404 when push isn't available.",
  removeLearnerPushSubscription:
    "Stops push notifications to one of the signed-in learner's browsers, named by its subscription `endpoint`. Their other browsers and their notification preferences don't change.",

  // Joining and leaving
  leaveLearnerCommunity:
    "Ends the signed-in learner's membership of a community, or withdraws a pending request and refunds what was paid for it. A subscription stops renewing and access stays until `accessEndsAt`, with `left` false, unless its last payment failed, when it ends at once; any other membership ends at once, cancels remaining installments and refunds nothing. Refused with `cannot_leave_linked_admin_membership` for the school's team and `cannot_leave_last_moderator` for the only moderator.",
  listLearnerCommunityPlans:
    "Lists the plans the signed-in learner can choose to join a community, with prices and any free trial on offer. Paid plans are left out while the school can't take payments. Use a plan's id in `POST /v1/learner/communities/{communityId}/checkout`.",
  startLearnerCommunityCheckout:
    "Starts joining a community on a plan from `GET /v1/learner/communities/{communityId}/plans`, or moves a member to another paid plan. Requires an `Idempotency-Key` header; repeating the request with the same key returns the same checkout. A free or fully discounted checkout completes at once, and a paid one returns a `checkoutUrl` or `checkoutData` to pay with; where the community approves its members, a new member stays pending until the school accepts them. Refused with reasons such as `joining_reason_required`, `member_banned`, `membership_rejected`, `already_member` and `provider_unavailable`.",
  getLearnerCommunityCheckout:
    "Returns one of the signed-in learner's community checkouts, by the id `POST /v1/learner/communities/{communityId}/checkout` gave. Read its `status` after the learner returns from paying, since payment is confirmed separately.",
};
