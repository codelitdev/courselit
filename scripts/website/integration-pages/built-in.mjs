// Integrations that are part of CourseLit, or use its API and assistant server.
// See code-snippets.mjs for the ones that work by pasting code.
const EVERY_PLAN = "Every plan, and self-hosted";
const MCP = "https://api.courselit.app/mcp";

export const builtIn = [
  {
    slug: "stripe",
    name: "Stripe",
    group: "payments",
    title: "Sell online courses with your Stripe account",
    description:
      "Connect your own Stripe account to CourseLit and sell courses, downloads and memberships. Subscriptions, instalments and trials, with no CourseLit fee.",
    hero: "Learners pay into your own Stripe account. We don't touch the money or take a share of it.",
    card: "Take payments in your own Stripe account, with no fee from us.",
    facts: [
      ["How it connects", "Your Stripe API keys"],
      ["Plan", EVERY_PLAN],
      ["CourseLit's fee on sales", "None. Stripe's own fees apply"],
      ["Ways to charge", "One time, subscription, instalments and free trials"],
    ],
    steps: [
      [
        "Copy your keys from Stripe",
        "In the Stripe dashboard, find your API keys. You need the publishable key and the secret key.",
      ],
      [
        "Save them in CourseLit",
        "Open Settings, then Payments. Check your currency, choose Stripe, paste both keys and click Save.",
      ],
      [
        "Look for Connected",
        "CourseLit creates the webhook on your Stripe account for you. The card on the same page says Connected when it's done.",
      ],
    ],
    body: `## What you can charge for

Add one or more plans to a course, a download or your community:

- **One time:** a single payment for access.
- **Subscription:** monthly or yearly, with a free trial of up to 90 days if you want one.
- **Instalments:** 2 to 60 monthly payments for a bigger course.

You can add [discount codes](/docs/sales/discount-codes) and offer one more product at checkout.

## Check these before you launch

**Your business name.** Stripe's payment page shows the public business name from your Stripe account. Change it in Stripe if buyers would see something they don't recognise.

**Your currency.** Every price in your school uses one currency, and you can't change it after your first payment.

**A real purchase.** Buy your own course at a low price with a real card, then refund it in Stripe. It takes five minutes and you'll see exactly what a buyer sees.

## Tax and refunds

The money is in your account, so tax is yours to handle too. CourseLit doesn't collect or file sales tax or VAT for you. If you'd rather not deal with that, talk to an accountant before you sell abroad.`,
    faq: [
      [
        "Does CourseLit add a fee on top of Stripe?",
        "No, not on any plan. You pay Stripe's own fees and your CourseLit subscription, and nothing per sale.",
      ],
      [
        "Can I use Stripe and Razorpay at the same time?",
        "No. A school uses one payment provider at a time.",
      ],
      [
        "Is my secret key safe?",
        "It's never shown again after you save it. To replace it, paste a new one and save.",
      ],
    ],
    docs: [
      ["Set up payments", "/docs/settings/payments"],
      ["Plans and prices", "/docs/products/payment-plans"],
      ["Free trials", "/docs/sales/free-trials"],
    ],
    related: ["razorpay", "google-analytics", "zoom"],
  },
  {
    slug: "razorpay",
    name: "Razorpay",
    group: "payments",
    title: "Sell courses in India with Razorpay",
    description:
      "Connect your Razorpay account to CourseLit and sell courses in rupees with one-time payments, subscriptions and instalments. CourseLit takes no cut of sales.",
    hero: "Charge in rupees through your own Razorpay account, with no cut for us.",
    card: "Charge in rupees through your own Razorpay account.",
    facts: [
      ["How it connects", "Your Razorpay key and secret key"],
      ["Plan", EVERY_PLAN],
      ["CourseLit's fee on sales", "None. Razorpay's own fees apply"],
      ["Ways to charge", "One time, subscription, instalments and free trials"],
    ],
    steps: [
      [
        "Create keys in Razorpay",
        "In the Razorpay dashboard, generate an API key. Copy the key and its secret.",
      ],
      [
        "Save them in CourseLit",
        "Open Settings, then Payments. Set your currency, choose Razorpay, paste both values and click Save.",
      ],
      [
        "Look for Connected",
        "CourseLit sets up the payment confirmation webhook. The card on the same page says Connected.",
      ],
    ],
    body: `## Things that work differently from Stripe

**Free trials.** Razorpay has no trial setting, so CourseLit starts a subscription whose first payment is on the day the trial ends. To confirm the payment method, the learner approves a ₹5 payment that Razorpay refunds straight away. Mention that on your sales page, so nobody is surprised.

**UPI for subscriptions.** Razorpay offers UPI on a subscription only when the price is under its own limit. Above that, learners use another method.

**Discount codes.** On subscriptions and instalments, a code has to apply to **every payment**. Codes that cover only the first few are refused at checkout.

**Failed renewals.** Access continues while Razorpay tries the payment again, and stops when Razorpay gives up.

## Pricing a course in rupees

Instalments help with a price that feels high in one go. A ₹12,000 course becomes six payments of ₹2,000. You can offer both plans on the same course and let buyers choose.

Set the currency to Indian rupees before your first sale. It can't be changed after that.

## GST

CourseLit takes the payment and keeps a record of the purchase. It doesn't calculate GST or create GST invoices, so plan for that with your accountant.`,
    faq: [
      [
        "Can I sell to learners outside India?",
        "That depends on your Razorpay account. Ask Razorpay to turn on international payments, and remember that your prices stay in one currency.",
      ],
      [
        "Can I switch from Razorpay to Stripe later?",
        "You can change provider in Settings. Think about learners with active subscriptions first, because those live in your Razorpay account.",
      ],
    ],
    docs: [
      ["Set up payments", "/docs/settings/payments"],
      ["Free trials on Razorpay", "/docs/sales/free-trials"],
      ["Discount codes", "/docs/sales/discount-codes"],
    ],
    related: ["stripe", "google-analytics", "zoom"],
  },
  {
    slug: "zoom",
    name: "Zoom",
    group: "teach",
    title: "Run live classes on Zoom in your course",
    description:
      "Add Zoom, Google Meet or Microsoft Teams classes to a CourseLit lesson or event. Learners see it in their own time and get the link just before it starts.",
    hero: "Put live classes inside your course. Learners see the time in their own zone and join with one button.",
    card: "Put live classes in lessons and events. Meet and Teams work too.",
    facts: [
      ["How it connects", "Paste the meeting link. No account to connect"],
      ["Plan", EVERY_PLAN],
      ["Also works with", "Google Meet, Microsoft Teams, YouTube Live and others"],
      ["When the link shows", "From 15 minutes before the start until the end"],
    ],
    steps: [
      [
        "Schedule the meeting",
        "Create it in Zoom as you normally do, and copy the invite link.",
      ],
      [
        "Add it to a lesson or an event",
        "In a lesson, insert a Live session block. For a webinar or community call, open Events and click New event.",
      ],
      [
        "Set the time and publish",
        "Enter the start, the length and the link. CourseLit shows each learner the time in their own time zone.",
      ],
    ],
    body: `## Lesson or event?

Use a **Live session** in a lesson when the call is part of the course, such as week three of a cohort. Learners can't mark the lesson complete before the session has started.

Use an **event** when people should say whether they're coming. Events have RSVPs, and everyone who says yes gets a reminder 24 hours before and another one hour before. You can open an event to anyone, to your community, or to the learners of one course.

| | Live session in a lesson | Event |
| --- | --- | --- |
| Who can join | People enrolled in the course | Anyone, members or a course's learners |
| RSVP | No | Yes |
| Reminder emails | No, learners can add it to their calendar | 24 hours and 1 hour before |
| Recording | Add a video to the lesson afterwards | Add a recording link to the event |

## The link stays private

The join button appears 15 minutes before the start and goes away at the end. Calendar entries and reminder emails link to your site, not to the meeting. Someone who shares the page can't hand out the link early.

Learners can still copy the link once it's visible. For paid sessions, turn on Zoom's waiting room as well.

## What it doesn't do

CourseLit doesn't create Zoom meetings or read attendance from Zoom. You schedule in Zoom and paste the link. To see who came, use Zoom's own report.`,
    faq: [
      [
        "Do I need a paid Zoom plan?",
        "CourseLit works with any Zoom link. Zoom decides how long a meeting can last and how many people can join on your plan.",
      ],
      [
        "Does it work with Google Meet and Microsoft Teams?",
        "Yes, in the same way. Paste the link, and the button in the lesson names the service, such as Join on Zoom.",
      ],
    ],
    docs: [
      ["Live events", "/docs/communities/live-events"],
      ["Live sessions in lessons", "/docs/products/lesson-types"],
    ],
    related: ["youtube", "stripe", "google-sign-in"],
  },
  {
    slug: "youtube",
    name: "YouTube and Vimeo",
    group: "teach",
    title: "YouTube and Vimeo videos in your courses",
    description:
      "Use YouTube or Vimeo videos in CourseLit lessons, pages and community posts by pasting a link. Learn when to link a video and when to upload it instead.",
    hero: "Already have your videos online? Paste a link and teach with them today.",
    card: "Paste a link to use your videos in lessons and on pages.",
    facts: [
      ["How it connects", "Paste the video's link"],
      ["Plan", EVERY_PLAN],
      ["Where it works", "Lessons and website pages. YouTube in community posts too"],
      ["Or upload", "Files up to 1 GB on Pro and 2 GB on Business"],
    ],
    steps: [
      [
        "Copy the video's link",
        "Use the normal address of the video on YouTube or Vimeo.",
      ],
      [
        "Add a Video block",
        "Open a lesson, insert a Video block and paste the link. You don't need any embed code.",
      ],
      [
        "Preview the lesson",
        "Play it as a learner would. If it doesn't play, check that the video allows embedding.",
      ],
    ],
    body: `## Link or upload?

**Link to YouTube** for videos you're happy for anyone to see: a free preview, a welcome message, or an introduction on your sales page. It costs nothing, and new people can find you there.

**Upload to CourseLit** for lessons people pay for. Uploaded files are private, so only people who can open the lesson can open the video. An unlisted YouTube video is different: anyone with the link can watch it, including friends of a learner who copies it.

**Vimeo** sits in between. Depending on your Vimeo plan, you can limit which websites may show a video. Add your school's domain there.

## Mix them in one lesson

A lesson is a page, so you can put a YouTube clip at the top, your own uploaded demonstration below it, then a PDF and a quiz. See everything a [lesson can hold](/courses).

## Working with an assistant

If you build courses with [Claude](/integrations/claude) or [ChatGPT](/integrations/chatgpt), give them the links. They can add YouTube and Vimeo videos to lessons, but they can't upload files for you.`,
    faq: [
      [
        "Can I use a YouTube playlist?",
        "Add the videos one by one, each in its own lesson or block. That way learners can track their progress.",
      ],
      [
        "Will YouTube show ads in my lessons?",
        "YouTube decides that. If ads or suggested videos would distract your learners, upload the file instead.",
      ],
    ],
    docs: [["Lesson types and blocks", "/docs/products/lesson-types"]],
    related: ["zoom", "claude", "google-analytics"],
  },
  {
    slug: "google-sign-in",
    name: "Google sign-in",
    group: "signin",
    title: "Google sign-in for your online school",
    description:
      "Let learners sign in to your CourseLit school with their Google account. Turn it on with a switch in Settings, next to email codes. No passwords needed.",
    hero: "One less thing to remember. Learners use the Google account they're already signed in to.",
    card: "Let learners sign in with their Google account.",
    facts: [
      ["How it connects", "A switch in Settings"],
      ["Plan", "Every plan. Self-hosted schools add their own Google keys"],
      ["Passwords", "None. The other option is a code by email"],
      ["Who it's for", "Learners on your school's website"],
    ],
    steps: [
      [
        "Open Login providers",
        "In your dashboard, go to Settings, then Login providers.",
      ],
      [
        "Turn on Google",
        "Use the switch in the Google row. It takes effect straight away.",
      ],
      [
        "Check your sign-in page",
        "Open your school's sign-in page in a private window. The Google button sits below the email form.",
      ],
    ],
    body: `## Keep email codes on too

CourseLit has no passwords. Learners get a one-time code by email, or use Google. Leave both on unless you have a reason not to: some people buy with a work address that isn't a Google account.

If someone bought with one email address and signs in to Google with another, they'll be treated as a different person. When a learner says their course has vanished, check this first.

## Turning it off

You can turn Google off at any time, as long as another way to sign in stays on. Learners who used it are signed out at once, and can come back with a code sent to the same address.

## If you need company accounts

Google sign-in accepts any Google account. If only people from one company should get in with their work account, you want [single sign-on](/single-sign-on). It works with Google Workspace, [Okta](/integrations/okta) and [Microsoft Entra ID](/integrations/microsoft-entra-id), and it's part of Business and self-hosted CourseLit.`,
    faq: [
      [
        "Do I need a Google Cloud project?",
        "Not on our cloud. If you host CourseLit yourself, you create Google keys once and add them to your server's settings.",
      ],
      [
        "Can learners sign in with Facebook or Apple?",
        "No. You can choose between email codes, Google and SAML single sign-on.",
      ],
    ],
    docs: [
      ["Login providers", "/docs/settings/login-providers"],
      ["How learners sign in", "/docs/learners/sign-in"],
    ],
    related: ["okta", "microsoft-entra-id", "zoom"],
  },
  {
    slug: "okta",
    name: "Okta",
    group: "signin",
    title: "Okta single sign-on for your training school",
    description:
      "Connect Okta to your CourseLit school over SAML so staff sign in with their work account. See which fields go where in Okta, and the settings to get right.",
    hero: "Let a client's staff open their training with the work account they already have.",
    card: "SAML single sign-on with Okta for staff and clients.",
    facts: [
      ["How it connects", "SAML 2.0"],
      ["Plan", "Business, and self-hosted"],
      ["Who sets it up", "The school's owner, with an Okta admin"],
      ["What you need", "An email domain you can add a DNS record to"],
    ],
    steps: [
      [
        "Create the connection",
        "In CourseLit, open Settings, then Login providers, and set up Single sign-on. Name the button and paste Okta's metadata, or its entity ID.",
      ],
      [
        "Create a SAML app in Okta",
        "Copy the ACS URL and entity ID from CourseLit into the app, and assign the people who should have access.",
      ],
      [
        "Verify, test and turn on",
        "Add the DNS record for your email domain, run a test sign-in, and turn the connection on.",
      ],
    ],
    body: `## What to enter in Okta

| In Okta | What to use |
| --- | --- |
| Single sign-on URL | The ACS URL from CourseLit |
| Audience URI (SP Entity ID) | The entity ID from CourseLit |
| Name ID format | Persistent |
| Assertion signature | Signed, with RSA-SHA256 |
| Attribute statement | \`email\`, set to the person's email address |

You can also send \`firstName\` and \`lastName\`, and CourseLit fills in the learner's name.

## The mistakes that cost the most time

- **The Name ID is an email address.** CourseLit needs an ID that never changes, because people change their names and email addresses. Set the format to Persistent, or name another attribute with a fixed value as the subject attribute in CourseLit.
- **The person isn't assigned.** If the test says the provider refused the sign-in, check the app's assignments in Okta.
- **Starting from the Okta dashboard.** Sign-in has to begin on your school's website. Opening the app from its tile in Okta is refused, so hide the tile and share your school's address.

## Decide who has to use it

Once a domain is verified, you can require single sign-on for it. People with that email domain then can't use email codes. Everyone else signs in as before, so you can train a client's staff and sell to the public from the same school.`,
    faq: [
      [
        "Does CourseLit remove learners when they leave Okta?",
        "They can't sign in with Okta any more, but their learner record stays. CourseLit doesn't support SCIM, which would remove accounts automatically.",
      ],
      [
        "Can I connect two clients' Okta accounts to one school?",
        "No, each school has one connection. Give each client a school of its own if both need single sign-on.",
      ],
    ],
    docs: [
      [
        "Set up a connection, step by step",
        "/docs/self-hosting/single-sign-on#set-up-a-connection-for-a-school",
      ],
      ["Login providers", "/docs/settings/login-providers"],
    ],
    related: ["microsoft-entra-id", "google-sign-in", "zoom"],
  },
  {
    slug: "microsoft-entra-id",
    name: "Microsoft Entra ID",
    group: "signin",
    title: "Microsoft Entra ID sign-on for training",
    description:
      "Connect Microsoft Entra ID, formerly Azure AD, to CourseLit over SAML. Staff sign in with their Microsoft work account. See the fields and ID to choose.",
    hero: "Staff who use Microsoft 365 can start their training without another account.",
    card: "SAML sign-on with Microsoft work accounts, formerly Azure AD.",
    facts: [
      ["How it connects", "SAML 2.0"],
      ["Plan", "Business, and self-hosted"],
      ["Who sets it up", "The school's owner, with an Entra admin"],
      ["What you need", "An email domain you can add a DNS record to"],
    ],
    steps: [
      [
        "Create the connection",
        "In CourseLit, open Settings, then Login providers, and set up Single sign-on. Name the button, such as Microsoft, and paste Entra's metadata or its entity ID.",
      ],
      [
        "Create an enterprise application",
        "In Entra, choose SAML for single sign-on, and copy in the two addresses from CourseLit. Then assign users or groups.",
      ],
      [
        "Verify, test and turn on",
        "Add the DNS record for your email domain, run a test sign-in, and turn the connection on.",
      ],
    ],
    body: `## What to enter in Entra

| In Entra | What to use |
| --- | --- |
| Identifier (Entity ID) | The entity ID from CourseLit |
| Reply URL | The ACS URL from CourseLit |
| Signing option | Sign SAML assertion |
| Signing algorithm | SHA-256 |

Leave **Sign on URL** empty, or enter your school's sign-in page.

## Choose an ID that never changes

CourseLit recognises a person by a fixed ID. Entra usually sends the user principal name, which looks like an email address and can change when someone marries or moves team. You have two ways to fix this:

- In Entra, edit the **Unique User Identifier** claim. Set its format to Persistent and its source to \`user.objectid\`.
- Or leave Entra alone, and enter the name of the claim that holds the object ID as the **Subject attribute** in CourseLit.

The email address needs no extra work. CourseLit reads the \`emailaddress\` claim that Entra uses. Check that each person has an email address filled in, because Entra leaves the claim out when it's empty.

## If the test fails

CourseLit shows a reason after each test. \`unstable_subject\` means the ID isn't persistent, so go back to the section above. \`status_not_success\` usually means the person isn't assigned to the application. Sign-in also has to start on your school's website, not from the My Apps page.`,
    faq: [
      [
        "Is this the same as Azure AD?",
        "Yes. Microsoft renamed Azure Active Directory to Microsoft Entra ID. Older guides with the old name still apply.",
      ],
      [
        "Can outside learners still sign in?",
        "Yes. Requiring single sign-on applies only to the email domains you verify. Other learners use email codes or Google.",
      ],
    ],
    sources: [
      [
        "Single sign-on for an enterprise application",
        "https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/add-application-portal-setup-sso",
      ],
    ],
    docs: [
      [
        "Set up a connection, step by step",
        "/docs/self-hosting/single-sign-on#set-up-a-connection-for-a-school",
      ],
      [
        "Fix sign-in failures",
        "/docs/self-hosting/single-sign-on#fix-sign-in-failures",
      ],
    ],
    related: ["okta", "google-sign-in", "zoom"],
  },
  {
    slug: "claude",
    name: "Claude",
    group: "ai",
    title: "Build and run your courses with Claude",
    description:
      "Connect Claude to your CourseLit school. Ask it to draft a course outline, write lessons or update prices, and review everything before learners see it.",
    hero: "Describe the course you want, and let Claude build the draft in your school.",
    card: "Ask Claude to draft courses, lessons and pages in your school.",
    facts: [
      ["How it connects", "A custom connector, using our MCP server"],
      ["Plan", EVERY_PLAN],
      [
        "What you need in Claude",
        "Any plan. Free accounts can add one custom connector",
      ],
      ["Access", "The same as the person who connects it"],
    ],
    steps: [
      [
        "Copy your CourseLit address",
        "In your dashboard, open Settings, then AI assistants, and click Copy.",
      ],
      [
        "Add a custom connector",
        "On Claude's connectors page, add a custom connector and paste the address.",
      ],
      [
        "Sign in",
        "Sign in with CourseLit and approve access. Claude works on the school that's selected in your dashboard.",
      ],
    ],
    code: `Create a draft course called "Intro to watercolor" with three sections:
Getting started, Basic techniques and Your first painting.
Give each section two lessons with a short written introduction.
Add a free plan. Don't publish anything.`,
    codeCaption: "A first request to try. Claude builds the draft and you review it.",
    body: `## What it's good at

- Turning your notes or a transcript into an outline, with a first draft of each lesson.
- Writing quiz questions from a lesson you've already finished.
- Repetitive edits, such as changing a phrase in every lesson of a course.
- Answering questions about your school, such as who bought a course this month.

New courses start as drafts, so learners don't see them until you publish. Read what Claude writes before you do. It doesn't know your subject the way you do.

## What keeps you in control

Claude can only do what the person who connected it can do. Actions such as deleting, publishing website pages or emailing contacts need an explicit confirmation. Publishing a course is a normal edit, so tell Claude to wait for your go-ahead. You can disconnect it in **Settings**, **AI assistants**, and its access ends at once.

If a teammate should only work on lessons, give them a role that covers just that, and let them connect with their own account.

## What it can't do

Claude can't upload files to your media library. Upload videos and PDFs yourself, or give it [YouTube and Vimeo links](/integrations/youtube).`,
    faq: [
      [
        "Does CourseLit charge extra for this?",
        "No, the connection is part of every plan. Your use of Claude counts towards your Claude plan.",
      ],
      [
        "Does it work with Claude Code and Cursor?",
        "Yes. Any tool that supports remote MCP servers can connect with the same address.",
      ],
    ],
    sources: [
      [
        "Custom connectors in Claude",
        "https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp",
      ],
    ],
    docs: [
      ["Build a course with AI", "/ai-course-builder"],
      ["Connect an AI assistant", "/docs/settings/ai-assistants"],
      [
        "Build a course with an assistant",
        "/docs/developers/build-a-course-with-an-assistant",
      ],
      ["Everything an assistant can do", "/docs/developers/mcp-tools"],
    ],
    related: ["chatgpt", "youtube", "stripe"],
  },
  {
    slug: "chatgpt",
    name: "ChatGPT",
    group: "ai",
    title: "Manage your online school from ChatGPT",
    description:
      "Connect ChatGPT to your CourseLit school through MCP. Have it plan a launch, draft emails and pages, and look things up, with your permissions.",
    hero: "Plan the launch in ChatGPT, and have it set things up in your school as you talk.",
    card: "Plan launches and draft pages and emails from ChatGPT.",
    facts: [
      ["How it connects", "A custom app, using our MCP server"],
      ["Plan", EVERY_PLAN],
      ["Server address", MCP],
      [
        "What you need in ChatGPT",
        "An account or workspace that allows custom MCP servers",
      ],
    ],
    steps: [
      [
        "Copy your CourseLit address",
        "In your dashboard, open Settings, then AI assistants, and click Copy.",
      ],
      [
        "Create a custom app in ChatGPT",
        "In ChatGPT's settings, add a custom MCP server and paste the address. OpenAI's guide shows the current menus.",
      ],
      [
        "Sign in",
        "Sign in with CourseLit when ChatGPT asks, and approve access. It works on the school that's selected in your dashboard.",
      ],
    ],
    code: `I'm launching my course "Intro to watercolor" in two weeks.
Look at the course in CourseLit first. Then draft a launch plan,
three emails and a 20% discount code. Show me each one and wait
for my OK before you create anything.`,
    codeCaption: "A request to start with. It asks ChatGPT to check before it acts.",
    body: `## If you can't find the option

OpenAI changes these menus often, and access to custom servers depends on your plan. In a Business workspace, only admins and owners can publish one for the team. If the option is missing, look at OpenAI's guide below, or ask whoever runs your workspace.

## Where it saves time

A launch is a lot of small jobs that need the same facts. With access to your school, ChatGPT can read the course and its prices, then use them in the emails, the sales page and the discount code. You don't copy details back and forth, and you catch fewer wrong prices.

Ask for drafts and read each one. An email to your whole list deserves a human check.

## Limits worth knowing

- It works with the permissions of the person who connected it, and no more.
- Deleting, publishing website pages, emailing contacts and changing payment settings need an explicit confirmation.
- It can't upload files. Add videos and PDFs yourself, or use YouTube and Vimeo links.

## Being found in ChatGPT

That's a separate thing, and it needs no connection. CourseLit lets AI search tools read your public pages by default, and gives them a plain version of your courses with prices and contents. You can change that in the [search engine settings](/docs/website/search-engines).`,
    faq: [
      [
        "Can ChatGPT see my learners' details?",
        "If the account that connects it can see contacts, ChatGPT can look them up too. Connect with an account that has only the permissions you need.",
      ],
      [
        "How do I disconnect it?",
        "Open Settings, then AI assistants, and click Disconnect. Access ends at once, and what it created stays.",
      ],
    ],
    sources: [
      [
        "Custom MCP servers in ChatGPT",
        "https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta",
      ],
    ],
    docs: [
      ["Build a course with AI", "/ai-course-builder"],
      ["Connect an AI assistant", "/docs/settings/ai-assistants"],
      ["MCP server", "/docs/developers/mcp-server"],
    ],
    related: ["claude", "youtube", "google-search-console"],
  },
];
