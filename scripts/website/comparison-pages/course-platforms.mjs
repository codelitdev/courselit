// Facts and copy for the pages that compare CourseLit with hosted course platforms.
// Every price or feature claim here must be supported by a link in `sources`.
// After re-reading those links, update `checked` and run `node scripts/website/comparison-pages/build.mjs`.
import { US } from "./courselit.mjs";

export const coursePlatforms = [
  {
    slug: "kajabi",
    name: "Kajabi",
    kind: "Hosted all-in-one",
    checked: "2 January 2027",
    title: "CourseLit vs Kajabi: price, limits and features",
    description:
      "Kajabi starts at $143 a month billed yearly and caps products and contacts. CourseLit Pro is $24.17 with no caps. See what the extra money buys you.",
    hero: "Kajabi is a mature marketing suite with a price to match. CourseLit covers the teaching, selling and email most schools need for a fraction of it.",
    hub: "A polished marketing suite with its own mobile app. Plans limit products and contacts.",
    short: `Pick **CourseLit** if the price or the caps are what bother you about Kajabi. CourseLit Pro costs $290 a year and doesn't limit products, learners or team members. Kajabi Basic costs $1,716 a year and stops at 5 products and 2,500 contacts.

Pick **Kajabi** if you need its advanced automations, its customer app or a branded app of your own, and they're worth about six times the price to you. Automations start on Growth and the branded app on Pro.`,
    rows: [
      ["Price"],
      ["Cheapest plan, paid yearly", US.priceYear, "$143 a month ($1,716 a year)"],
      ["Cheapest plan, paid monthly", US.priceMonth, "$179"],
      [
        "Platform fee on sales",
        "None",
        "None with Kajabi Payments. 2%, 1% or 0.5% with an outside processor where Kajabi Payments is offered",
      ],
      ["Free trial", US.trial, "14 days"],
      ["Limits"],
      ["Products", "Unlimited", "5 on Basic, 50 on Growth, unlimited on Pro"],
      [
        "Contacts",
        "No contact limit on the plan",
        "2,500 on Basic, 25,000 on Growth, 100,000 on Pro",
      ],
      ["Marketing emails", US.email, "Unlimited, to the contacts your plan allows"],
      ["Team members", "Unlimited", "2, 11 or 26 admins"],
      ["Features"],
      ["Website, blog and custom domain", "y", "y"],
      ["Community", "y", "y"],
      ["Remove the platform's branding", "Every paid plan", "Growth and up"],
      ["Mobile app", US.app, "Kajabi's app on all plans, your own branded app on Pro"],
      ["API", US.api, "Pro"],
      ["Outgoing webhooks", US.webhooks, "Growth and up"],
      ["SCORM lessons", US.scorm, "Not listed on the pricing page"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "Kajabi Basic", sub: 143 },
      { name: "Kajabi Growth", sub: 199 },
      { name: "Kajabi Pro", sub: 399 },
    ],
    costNote:
      "Kajabi figures assume Kajabi Payments, which has no platform fee. If you connect your own Stripe account in a country where Kajabi Payments is offered, add 2% on Basic, 1% on Growth or 0.5% on Pro.",
    body: `## Where the difference comes from

### You pay Kajabi for room to grow

Kajabi's plans are built around limits. A sixth product moves you from Basic to Growth, which is another $672 a year. So does a list of more than 2,500 people, unless you buy contacts in blocks of 25,000 for $125 a month.

CourseLit has two cloud plans, and neither counts products or learners. You move from Pro to Business because you need single sign-on, SCORM, an audit log or a larger email allowance, not because your school got bigger.

### Email works differently

Kajabi limits who is on your list and lets you email them as often as you like. CourseLit limits how many marketing emails you send: 25,000 a month on Pro and 100,000 on Business. If you have 10,000 people and write twice a month, CourseLit Pro covers it, while Kajabi needs Growth at $2,388 a year. Writing to 2,000 people every day comes to about 60,000 emails. That takes CourseLit Business, and at $790 a year it's still less than half the price of Kajabi Basic.

Both have broadcasts and automated sequences. Kajabi's advanced automations start on Growth. CourseLit's [sequences](/email-marketing) start when someone subscribes, buys or gets a tag, and they're on both plans.

### Who holds the payment account

With CourseLit, learners pay into [your own Stripe or Razorpay account](/payments). Kajabi steers you to Kajabi Payments and charges extra on most outside processors. That matters if you already have negotiated card rates, or want to keep your payment history when you change platforms.`,
    better: `## When Kajabi is the better choice

- You want your own app in the App Store and Google Play. Kajabi sells that on Pro. CourseLit has a [web app learners can install](/docs/learners/install-app), which isn't listed in the stores.
- Your sales depend on complex automations, and you want them in the same tool as your courses.
- You need webhooks to push events into other systems, which Kajabi has from Growth. With CourseLit, you read changes through the API.
- Your school already runs well on Kajabi and the fee is small next to your sales. Moving takes real work.`,
    faq: [
      [
        "Is CourseLit cheaper than Kajabi?",
        "Yes. Billed yearly, CourseLit Pro is $290 a year and Kajabi Basic is $1,716, a difference of $1,426. Kajabi includes things CourseLit doesn't, such as a native mobile app, so compare the features you'd use.",
      ],
      [
        "Does Kajabi take a percentage of sales?",
        "Not if you use Kajabi Payments. With an outside processor, Kajabi adds 2% on Basic, 1% on Growth or 0.5% on Pro in countries where Kajabi Payments is offered. PayPal is exempt.",
      ],
      [
        "Can I move from Kajabi to CourseLit?",
        "Yes, by hand. You can import contacts from a CSV file, then upload your lessons again. There is no one-click importer, and learners' course progress doesn't come across.",
      ],
    ],
    sources: [
      ["Kajabi pricing", "https://kajabi.com/pricing"],
      [
        "Kajabi Payments processing fees",
        "https://help.kajabi.com/articles/sales/kajabi-payments/kajabi-payments-processing-fees",
      ],
    ],
    related: ["podia", "teachable", "circle"],
  },
  {
    slug: "teachable",
    name: "Teachable",
    kind: "Hosted course platform",
    checked: "2 January 2027",
    title: "CourseLit vs Teachable: fees, limits and features",
    description:
      "Teachable Starter takes 7.5% of each sale and allows 5 products. CourseLit takes 0% and has no product cap. Compare the plans and the real monthly cost.",
    hero: "On Teachable, the cheapest plan takes a share of every sale and each plan caps your products. CourseLit does neither.",
    hub: "A well-known course seller with student apps. The Starter plan takes 7.5% of sales.",
    short: `Pick **CourseLit** if you sell often or plan to publish many products. It takes no share of your sales and has no product limit. Pro is $24.17 a month billed yearly, with community, email marketing, certificates and a website included.

Pick **Teachable** if you want its iOS and Android student apps, or want tax handled along with the payment. Its cheapest plan, Starter, is $29 a month billed yearly plus 7.5% of each sale. Builder, the first plan without that fee, is $69.`,
    rows: [
      ["Price"],
      [
        "Cheapest plan, paid yearly",
        US.priceYear,
        "$29 a month ($348 a year) plus 7.5% of sales",
      ],
      ["Cheapest plan, paid monthly", US.priceMonth, "$39 plus 7.5% of sales"],
      [
        "Platform fee on sales",
        "None",
        "7.5% on Starter, none on Builder and Growth with Teachable's own payments",
      ],
      ["Free trial", US.trial, "7 days"],
      ["Limits"],
      ["Products", "Unlimited", "5 on Starter, 10 on Builder, 50 on Growth"],
      ["Learners", "Unlimited", "Unlimited"],
      ["Team members", "Unlimited", "1 admin on Starter and Builder, 5 on Growth"],
      ["Features"],
      ["Student mobile app", US.app, "iOS and Android on all plans"],
      ["Certificates", "Every plan", "Listed from Growth, $139 a month paid yearly"],
      ["Remove the platform's branding", "Every paid plan", "Listed from Growth"],
      ["API", US.api, "Offered, check which plan includes it"],
      ["Outgoing webhooks", US.webhooks, "1, 3 or 5, depending on the plan"],
      [
        "Payment account",
        US.gateway,
        "Teachable's payments, or your own Stripe or PayPal",
      ],
      ["SCORM lessons", US.scorm, "Not listed on the pricing page"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "Teachable Starter", sub: 29, pct: 7.5 },
      { name: "Teachable Builder", sub: 69 },
      { name: "Teachable Growth", sub: 139 },
    ],
    costNote:
      "Teachable figures use its regular yearly prices with Teachable's own payments. Its pricing page also showed a limited-time offer on the day we checked, which we left out.",
    body: `## Where the difference comes from

### The 7.5% on Starter adds up early

At $1,000 a month in sales, Starter's fee is $75, more than twice its subscription. Once you pass about $533 a month, Teachable's own Builder plan is cheaper than Starter, because $40 more in subscription replaces the fee.

CourseLit has no fee to grow out of. You pay your card processor and nothing to us, on [every plan](/pricing).

### Ten products go quickly

A short workshop, a template pack and two courses already use four of Starter's five products. Builder, at $69 a month billed yearly, allows ten. If you like to publish small things and see what sells, the cap shapes what you make.

With CourseLit you can publish as many [courses](/courses) and [downloads](/digital-downloads) as you like, including free ones that collect email addresses.

### Payments and tax

This one goes Teachable's way for many sellers. It processes payments and handles tax for you. With CourseLit, money goes straight to your own Stripe or Razorpay account, and tax stays your responsibility. That gives you control of the account and the customer records, and a bit more paperwork.`,
    better: `## When Teachable is the better choice

- Your students want a native phone app. Teachable includes iOS and Android apps on all plans. CourseLit's [installable web app](/docs/learners/install-app) works on phones but isn't in the app stores.
- You'd rather not deal with sales tax or VAT yourself.
- You need webhooks to trigger other tools. With CourseLit, you read changes through the API.
- You already run on Teachable, and one or two courses are all you plan to sell.`,
    faq: [
      [
        "Does Teachable take a cut of sales?",
        "On Starter, yes: 7.5% of each sale. Builder and Growth have no transaction fee when you use Teachable's own payments. Teachable's help centre also describes a 2% fee for US schools that connect their own Stripe account.",
      ],
      [
        "Does CourseLit take a cut of sales?",
        "No, not on any plan. You pay only what Stripe or Razorpay charges to process the payment.",
      ],
      [
        "Can I move my Teachable school to CourseLit?",
        "Yes, by hand. Import your students as contacts from a CSV file, upload your lessons and recreate your prices. Plan to run both for a while if people are partway through a course.",
      ],
    ],
    sources: [
      ["Teachable pricing", "https://teachable.com/pricing"],
      [
        "Teachable custom payment gateways",
        "https://support.teachable.com/hc/en-us/articles/360001353072-Custom-Payment-Gateways",
      ],
    ],
    related: ["thinkific", "podia", "learnworlds"],
  },
  {
    slug: "thinkific",
    name: "Thinkific",
    kind: "Hosted course platform",
    checked: "1 December 2026",
    title: "CourseLit vs Thinkific: price, API and features",
    description:
      "After its 2026 price rise, Thinkific starts at $82 a month billed yearly. CourseLit Pro is $24.17 and includes the API. Compare plans, fees and limits.",
    hero: "Thinkific raised its prices in August 2026 and keeps its API for the middle plan. CourseLit includes the API from the first one.",
    hub: "An established course platform for solo teachers and customer education teams.",
    short: `Pick **CourseLit** if you want API access, no branding and email marketing without climbing plans. All three are on Pro, at $29 a month or $24.17 billed yearly. On Thinkific, API access and branding removal start on Grow, at $219 a month or $164 billed yearly.

Pick **Thinkific** if you sell training to other companies, need several separate communities, or want phone support. Its higher plans are built for that.`,
    rows: [
      ["Price"],
      ["Cheapest plan, paid yearly", US.priceYear, "$82 a month ($978 a year)"],
      ["Cheapest plan, paid monthly", US.priceMonth, "$109"],
      [
        "Platform fee on sales",
        "None",
        "None with Thinkific Payments. 2%, 1% or 0.5% with your own Stripe or PayPal in listed countries",
      ],
      ["Free trial", US.trial, "30 days"],
      ["Features"],
      ["API", US.api, "Grow and up"],
      ["Outgoing webhooks", US.webhooks, "Grow and up"],
      ["Remove the platform's branding", "Every paid plan", "Grow and up"],
      [
        "Communities",
        "One per school, with spaces",
        "Up to 10 with 200 spaces on Expand",
      ],
      ["Team members", "Unlimited", "Up to 15 admins on Expand"],
      ["Branded mobile app", US.app, "$199 a month add-on"],
      ["Selling to companies", "No bulk seat sales", "Grow and up"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "Thinkific Start", sub: 82 },
      { name: "Thinkific Grow", sub: 164 },
      { name: "Thinkific Expand", sub: 374 },
    ],
    costNote:
      "Thinkific figures assume Thinkific Payments, which has no extra fee. With your own Stripe or PayPal in the US, Canada, the UK or listed EU countries, add 2% on Start, 1% on Grow or 0.5% on Expand, on the first $1 million of sales a year.",
    body: `## Where the difference comes from

### Connecting other tools

If you want to enrol people from your own app, build a report or let an AI assistant draft lessons, you need an API. Thinkific starts that on Grow. CourseLit has a [REST API and an MCP server](/developers) on every plan, so assistants such as Claude and ChatGPT can work in your school with the permissions you give them.

Thinkific does have one thing here that CourseLit lacks: webhooks, which tell another system the moment something happens. With CourseLit you read changes from the API on a schedule.

### The gateway fee

Thinkific doesn't take a cut when you use its own payments. Connect your own Stripe or PayPal in one of the listed countries and it adds a fee. At $5,000 a month on Start, 2% is another $100 a month.

CourseLit always uses your own Stripe or Razorpay account, and never adds a fee for it.

### The 2026 price change

Thinkific announced a rise of about 10% on several plans from 13 August 2026. Start went from $99 to $109 a month and Grow from $199 to $219, while Expand stayed the same. If you're reading an older comparison, its numbers are probably out of date.`,
    better: `## When Thinkific is the better choice

- You sell seats to companies and need bulk enrolment and invoices. Those start on Grow.
- You run several communities side by side. Thinkific Expand lists 10, and CourseLit gives each school one community with spaces inside it.
- You want phone and priority chat support, or a longer trial without rushing. Thinkific's is 30 days.
- You need a branded app and the $199 a month add-on fits your budget.`,
    faq: [
      [
        "How much does Thinkific cost in 2027?",
        "Billed yearly, Start is $82 a month, Grow is $164 and Expand is $374. Billed monthly, they're $109, $219 and $499. Thinkific Plus has custom pricing.",
      ],
      [
        "Does Thinkific charge transaction fees?",
        "Not with Thinkific Payments. If you connect your own Stripe or PayPal in a listed country, it charges 2% on Start, 1% on Grow or 0.5% on Expand.",
      ],
      [
        "Does CourseLit include API access?",
        "Yes, on every plan, including Pro and self-hosted. You also get an MCP server for AI assistants.",
      ],
    ],
    sources: [
      ["Thinkific pricing", "https://www.thinkific.com/pricing/"],
      [
        "Thinkific's 2026 plan pricing update",
        "https://support.thinkific.com/hc/en-us/articles/41582716364567-Thinkific-s-2026-Plan-Pricing-Update-What-It-Means-for-You",
      ],
      [
        "How much does Thinkific cost?",
        "https://support.thinkific.com/hc/en-us/articles/360030721393-How-much-does-Thinkific-cost",
      ],
    ],
    related: ["teachable", "learnworlds", "kajabi"],
  },
  {
    slug: "podia",
    name: "Podia",
    kind: "Hosted all-in-one",
    checked: "2 January 2027",
    title: "CourseLit vs Podia: fees, email limits and features",
    description:
      "Podia Mover takes 5% of each sale and includes 100 email subscribers. CourseLit takes 0% and sends 25,000 emails a month. Compare costs and features.",
    hero: "Podia and CourseLit cover much the same ground: courses, downloads, community, website and email. The plans work very differently.",
    hub: "A friendly all-in-one for solo creators. The entry plan takes 5% of sales.",
    short: `Pick **CourseLit** if email matters to your sales or you don't want to pay a share of them. Pro includes 25,000 marketing emails a month and takes no fee. Podia's entry plan, Mover, includes 100 email subscribers and takes 5% of each sale.

Pick **Podia** if you want affiliates, PayPal and Zapier in one friendly package, or a trial that doesn't ask for a card. Affiliates, PayPal and Zapier start on its Shaker plan, at $84 a month billed yearly.`,
    rows: [
      ["Price"],
      [
        "Cheapest plan, paid yearly",
        US.priceYear,
        "$42 a month ($504 a year) plus 5% of sales",
      ],
      ["Cheapest plan, paid monthly", US.priceMonth, "$49 plus 5% of sales"],
      ["Platform fee on sales", "None", "5% on Mover, none on Shaker and Earthquaker"],
      ["Free trial", US.trial, "14 days, no card"],
      ["Limits"],
      ["Products", "Unlimited", "50 on Mover, 150 on Shaker, unlimited on Earthquaker"],
      ["Videos", "No limit on number", "500, 1,000 or unlimited"],
      [
        "Email marketing",
        US.email,
        "100, 500 or 1,000 subscribers included, more at extra cost",
      ],
      [
        "Team members",
        "Unlimited",
        "None on Mover, 1 assistant on Shaker, unlimited on Earthquaker",
      ],
      ["Features"],
      ["Community and custom domain", "y", "y"],
      ["Certificates and quizzes", "y", "y"],
      ["Affiliate programme", "Not available", "Shaker and up"],
      ["PayPal", "No, Stripe or Razorpay", "Shaker and up"],
      ["SCORM lessons", US.scorm, "Not supported"],
      ["API", US.api, "Not listed on the pricing page"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "Podia Mover", sub: 42, pct: 5 },
      { name: "Podia Shaker", sub: 84 },
      { name: "Podia Earthquaker", sub: 150 },
    ],
    costNote: "Extra email subscribers on Podia cost more and aren't included here.",
    body: `## Where the difference comes from

### Mover or Shaker?

Podia's 5% fee on Mover catches up with Shaker's higher price at $840 a month in sales. Above that, Shaker is the cheaper Podia plan. So for a school that's selling steadily, the fair comparison is CourseLit Pro at $24.17 a month against Shaker at $84, both billed yearly. That's about $718 a year.

### Your email list

Podia charges for email by the number of subscribers, and its plans include 100, 500 or 1,000 of them. Most creators outgrow that before they outgrow anything else, so add the cost of extra subscribers when you compare.

CourseLit counts emails sent, not people. A list of 5,000 people who get a weekly newsletter uses about 21,700 emails a month, which fits within Pro. [Broadcasts and sequences](/email-marketing) are both included.

### If you train teams

Podia's help centre says it doesn't accept SCORM files. CourseLit does on the Business plan and when you self-host, along with [single sign-on](/single-sign-on) for learners. Test your own package during the trial.`,
    better: `## When Podia is the better choice

- You grow through affiliates. Podia has an affiliate programme from Shaker, at $1,008 a year. CourseLit doesn't have one.
- Your buyers expect PayPal, which Podia adds on Shaker. CourseLit takes payments through Stripe or Razorpay.
- You rely on Zapier to connect your tools, also from Shaker.
- You want to try everything before handing over a card. Podia's trial doesn't ask for one.`,
    faq: [
      [
        "Does Podia charge transaction fees?",
        "Yes, 5% of each sale on Mover, in addition to what Stripe or PayPal charges. Shaker and Earthquaker have no Podia fee.",
      ],
      [
        "Which is cheaper, Podia or CourseLit?",
        "CourseLit, at every sales level in our table. Billed yearly, Pro is $24.17 a month, and Podia starts at $42 plus 5% of sales or $84 with no fee.",
      ],
      [
        "Does CourseLit have a community like Podia?",
        "Yes. Each school can have a community with spaces, free and paid plans, live events, direct messages and a member directory.",
      ],
    ],
    sources: [
      ["Podia pricing", "https://www.podia.com/pricing"],
      [
        "Podia plan limits",
        "https://help.podia.com/en/articles/15350975-understanding-podia-plan-limits",
      ],
      [
        "Podia transaction fees",
        "https://help.podia.com/en/articles/11371138-understanding-podia-transaction-fees",
      ],
      [
        "Content you can add to Podia products",
        "https://help.podia.com/en/articles/11370922-what-kind-of-content-can-i-add-to-my-products",
      ],
    ],
    related: ["kajabi", "teachable", "skool"],
  },
  {
    slug: "learnworlds",
    name: "LearnWorlds",
    kind: "Hosted course platform",
    checked: "2 January 2027",
    title: "CourseLit vs LearnWorlds: SCORM, SSO and price",
    description:
      "Need SCORM or single sign-on? LearnWorlds puts SSO on its $249 a month plan. CourseLit Business has both for $79. Compare limits, fees and features.",
    hero: "LearnWorlds goes deep on interactive teaching. CourseLit brings SCORM and single sign-on to a much lower price.",
    hub: "Deep teaching tools and team training features. Single sign-on starts at $249 a month.",
    short: `Pick **CourseLit** if you need single sign-on or an API on a small budget, or if you don't want a cap on active learners. CourseLit Business has both SSO and SCORM, at $79 a month or $65.83 billed yearly. The API is on every plan. On LearnWorlds, SSO and the API start on Learning Center at $299 a month, or $249 billed yearly.

Pick **LearnWorlds** if SCORM is the heart of your training today, or if you want a branded mobile app and can pay for the add-on. Its SCORM support has been around longer than ours.`,
    rows: [
      ["Price"],
      [
        "Cheapest plan, paid yearly",
        US.priceYear,
        "$44 a month on Starter, plus $5 per enrolment",
      ],
      [
        "Cheapest plan without sales fees",
        US.priceYear,
        "$79 a month on Pro Trainer, paid yearly",
      ],
      ["Free trial", US.trial, "30 days, no card"],
      ["Limits"],
      [
        "Active learners a month",
        "Unlimited",
        "1,000 on Starter, 2,000 on Pro Trainer and Learning Center",
      ],
      ["Team members", "Unlimited", "1, 5 or 25 admins"],
      [
        "Marketing emails a month",
        "25,000 on Pro, 100,000 on Business",
        "None on Starter, 2,000 on Pro Trainer, 5,000 on Learning Center",
      ],
      ["Features"],
      ["Free courses", "Every plan", "Pro Trainer and up"],
      ["Subscriptions and instalments", "Every plan", "Pro Trainer and up"],
      ["Certificates", "Every plan", "Pro Trainer and up"],
      [
        "SCORM lessons",
        US.scorm,
        "20 packages on Pro Trainer, unlimited on Learning Center",
      ],
      [
        "Remove the platform's branding",
        "Every paid plan",
        "White-label options from Learning Center",
      ],
      ["Single sign-on", US.sso, "Learning Center and up"],
      ["API", US.api, "Learning Center and up"],
      [
        "Mobile app",
        US.app,
        "Branded app add-on from Pro Trainer, listed at $149 a month",
      ],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "LearnWorlds Starter", sub: 44, flat: 5 },
      { name: "LearnWorlds Pro Trainer", sub: 79 },
      { name: "LearnWorlds Learning Center", sub: 249 },
    ],
    costNote:
      "Starter's $5 fee is per enrolment, so it depends on your price. This table assumes each sale is $100. We left out a discount LearnWorlds was running on the day we checked.",
    body: `## Where the difference comes from

### What the Starter fee means for cheap products

A flat $5 per enrolment is 5% of a $100 course, but 25% of a $20 workshop. Seven enrolments a month are enough to make Pro Trainer the cheaper LearnWorlds plan. Starter also leaves out free courses, subscriptions, payment plans and certificates.

CourseLit has no fee per sale or enrolment, so low-priced and free products cost you nothing extra.

### Single sign-on without the big plan

If you train a client's staff, sooner or later their IT team asks for single sign-on. On LearnWorlds that means Learning Center, $2,988 a year. CourseLit Business is $790 a year and includes [SAML single sign-on](/single-sign-on), an audit log and [SCORM](/scorm). If you [self-host](/open-source), all of it is free.

### How SCORM compares

LearnWorlds includes 20 SCORM packages on Pro Trainer and has no limit on Learning Center. CourseLit plays SCORM 1.2 and 2004 packages without a package limit. It tracks completion, but doesn't report scores, and a package with several activities opens only the first. Upload your own packages during the trial before you commit.`,
    better: `## When LearnWorlds is the better choice

- Most of your content is SCORM and it has to work for a client next week.
- You want your own branded mobile app, listed as a $149 a month add-on.
- Your courses depend on interactive video and other rich teaching tools. LearnWorlds has invested in these for years.
- You'd like a longer look first. Its trial is 30 days and doesn't ask for a card.`,
    faq: [
      [
        "Does LearnWorlds charge per sale?",
        "On Starter it charges $5 per course enrolment. Pro Trainer and higher plans have no enrolment fee.",
      ],
      [
        "Which is cheaper for single sign-on?",
        "CourseLit. Learner SAML sign-on is on Business, at $790 a year. On LearnWorlds it starts on Learning Center, at $2,988 a year.",
      ],
      [
        "Is CourseLit's SCORM support ready?",
        "It plays SCORM 1.2 and 2004 packages with one activity, and saves each learner's progress. It doesn't report scores. Test your own packages as a learner before you rely on it.",
      ],
    ],
    sources: [
      ["LearnWorlds pricing", "https://www.learnworlds.com/pricing/"],
      ["LearnWorlds plan comparison", "https://www.learnworlds.com/plans/"],
      [
        "LearnWorlds mobile app",
        "https://www.learnworlds.com/product/features/mobile-app/",
      ],
    ],
    related: ["thinkific", "moodle", "learnhouse"],
  },
];
