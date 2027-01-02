// Facts and copy for the pages that compare CourseLit with community platforms.
// See course-platforms.mjs for how to keep these up to date.
import { US } from "./courselit.mjs";

export const communityPlatforms = [
  {
    slug: "skool",
    name: "Skool",
    kind: "Hosted community",
    checked: "2 January 2027",
    title: "CourseLit vs Skool: fees, courses and community",
    description:
      "Skool is $9 a month plus 10% of sales, or $99 a month on Pro. CourseLit is $29 with no platform fee and your own website. See which one fits you.",
    hero: "Skool is a community with courses attached. CourseLit is a school with a community inside, on a website that's yours.",
    hub: "A simple, lively community with a shared network. Hobby costs $9 a month plus 10% of sales.",
    short: `Pick **CourseLit** if you sell several things and want them on your own website, with your own email list. You also get drip schedules, graded quizzes, certificates, digital downloads and email marketing, and we don't take a share of your sales.

Pick **Skool** if the community is the product. It's simple, members already know it, and the Hobby plan is a cheap way to find out whether people will pay: $9 a month plus 10% of your sales. The Pro plan is $99 a month with a 2.9% fee.`,
    rows: [
      ["Price"],
      [
        "Plans",
        "Pro $29 a month, Business $79, and no cut of your sales",
        "Hobby $9 a month plus 10% of sales, Pro $99 plus 2.9%",
      ],
      [
        "Fee on sales",
        "None from us. Stripe or Razorpay charges its own",
        "10% + 30¢ on Hobby. 2.9% + 30¢ on Pro, 3.9% + 30¢ on larger payments",
      ],
      ["Free trial", US.trial, "14 days"],
      ["Community"],
      ["Members", "Unlimited", "Unlimited"],
      ["Points and leaderboard", "y", "y"],
      ["Live calls", "Events with your own Zoom, Meet or other link", "Built in"],
      ["Direct messages and member directory", "y", "Not listed on the pricing page"],
      ["Selling and teaching"],
      ["Courses", "Unlimited", "Unlimited"],
      ["Digital downloads as products", "y", "Not listed on the pricing page"],
      ["Certificates and graded quizzes", "y", "Not listed on the pricing page"],
      ["Affiliate programme", "Not available", "y"],
      ["Your own website"],
      ["Website builder and blog", "y", "Not listed on the pricing page"],
      ["Web address", "Your own domain", "A custom Skool URL on Pro"],
      ["Marketing emails", US.email, "Not listed on the pricing page"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    monthly: true,
    plans: [
      { name: "Skool Hobby", sub: 9, pct: 7.1 },
      { name: "Skool Pro", sub: 99 },
    ],
    costNote:
      "All prices here are billed monthly. Skool's examples suggest its fee already covers card processing, so we count only the part above a standard 2.9% + 30¢ card rate: 7.1% on Hobby and nothing on Pro.",
    body: `## Where the difference comes from

### Ten percent is fine until it isn't

Skool Hobby looks like $9 a month, but Skool also keeps 10% of everything you sell. At $1,000 a month in sales that's $100, so you pay Skool about $109 in all. Around $29 of that replaces normal card fees, which leaves $80 against CourseLit Pro's $29.

Hobby only works out cheaper below about $280 a month in sales. After that, its fee keeps climbing and CourseLit's price stays the same.

Skool's own Pro plan beats Hobby from about $1,270 a month in sales. At that point you're comparing $99 with $29.

### Whose place is it?

A Skool group lives on skool.com, next to other groups. That has an upside: people who already use Skool can join in seconds. It also means your offer sits inside someone else's product.

CourseLit gives you a [website with your own domain](/website-builder), pages you design, a blog and a contact list. Your [community](/communities) sits behind the same sign-in as your courses.

### One membership or several products

Skool works best when you sell one membership with everything in it. CourseLit suits a catalogue: a free download that collects emails, a $49 workshop, a $400 course on a payment plan, and a paid community that includes some of them.`,
    better: `## When Skool is the better choice

- You're testing a paid community and expect less than about $280 a month in sales. Above that, CourseLit Pro costs less than Hobby.
- Your members already use Skool and like its app.
- You host frequent live calls and want them built in. CourseLit events link to Zoom, Google Meet or another tool.
- You want members to earn by bringing in others. Skool has affiliates, and CourseLit doesn't.`,
    faq: [
      [
        "Is Skool cheaper than CourseLit?",
        "Only at low sales. Below about $280 a month in sales, Skool Hobby costs less. Above that, CourseLit Pro is cheaper because it has no platform fee.",
      ],
      [
        "Does CourseLit have points and leaderboards like Skool?",
        "Yes. You can switch on points, a leaderboard, streaks and challenges for your community. They're off until you turn them on.",
      ],
      [
        "Can I use my own domain with Skool?",
        "Skool lists a custom URL on its Pro plan, and the pages we read don't mention using a domain you own. CourseLit lets you connect your own domain on every plan.",
      ],
    ],
    sources: [
      ["Skool pricing", "https://www.skool.com/pricing"],
      [
        "Skool payment terms",
        "https://help.skool.com/article/227-payment-terms-and-policy",
      ],
      [
        "Skool Payments questions",
        "https://help.skool.com/article/86-subscriptions-faq",
      ],
    ],
    related: ["circle", "mighty-networks", "podia"],
  },
  {
    slug: "circle",
    name: "Circle",
    kind: "Hosted community",
    checked: "2 January 2027",
    title: "CourseLit vs Circle: community, courses and price",
    description:
      "Circle starts at $89 a month billed yearly plus 2% of sales, with email as an add-on. CourseLit Pro is $24.17 with email included. Compare the two.",
    hero: "Circle is a polished home for a serious community. CourseLit puts your courses first, at less than a third of the price.",
    hub: "A polished community platform with apps and workflows. All plans take a share of sales.",
    short: `Pick **CourseLit** if you mainly sell courses or downloads and want a community beside them. Pro is $24.17 a month billed yearly, includes email marketing and takes nothing from your sales. Circle starts at $89 a month plus 2% of your sales, and sells its email tool separately.

Pick **Circle** if your community is the business and members spend their day in it. It has native apps and more community structure, with workflows from its Business plan, at $199 a month plus 1% of sales.`,
    rows: [
      ["Price"],
      [
        "Cheapest plan, paid yearly",
        US.priceYear,
        "$89 a month ($1,068 a year) plus 2% of sales",
      ],
      [
        "Platform fee on sales",
        "None",
        "2% on Professional, 1% on Business and Scale, 0.5% on Plus",
      ],
      ["Free trial", US.trial, "14 days, no card"],
      ["Limits"],
      ["Members", "Unlimited", "Unlimited"],
      ["Spaces", "No limit on the plan", "20, 30 or 100"],
      ["Team members", "Unlimited", "3, 5 or 10 admins, more at $10 a month each"],
      ["Storage", "Unlimited", "200 GB, 500 GB or 1 TB"],
      ["Features"],
      ["Marketing email", US.email, "Paid add-on"],
      ["Courses, website and custom domain", "y", "y"],
      ["Remove the platform's branding", "Every paid plan", "Business and up"],
      ["Mobile app", US.app, "iOS and Android, branded apps on Plus"],
      ["Single sign-on", US.sso, "Scale and up"],
      ["API", US.api, "Admin API on all plans"],
      ["SCORM lessons", US.scorm, "Not listed on the pricing page"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "Circle Professional", sub: 89, pct: 2 },
      { name: "Circle Business", sub: 199, pct: 1 },
      { name: "Circle Scale", sub: 419, pct: 1 },
    ],
    costNote:
      "Circle's email add-on isn't included, because its price depends on your list. Circle's pricing page lists a transaction fee on every plan.",
    body: `## Where the difference comes from

### No Circle plan is free of fees

Most course platforms drop their fee as you move up. Circle lowers it but keeps it: 2%, then 1%, then 0.5%. At $10,000 a month, Professional comes to $289 and Business to $299. By fees alone, Business only pays off above $11,000 a month.

### What each one treats as the centre

Circle is organised around spaces. Discussions, events, chat and courses all live in one members' area, and it shows in the details.

CourseLit is organised around products. Each [course or download](/courses) has its own sales page, prices and learners, and the [community](/communities) is one more thing people can join. It has spaces, live events, direct messages, a member directory, points, a leaderboard and challenges.

### Email is where the bills separate

To write to your list from Circle, you add its Email Hub to your plan. CourseLit Pro includes [broadcasts, sequences, tags and segments](/email-marketing), with 25,000 emails a month. If you'd otherwise pay for a separate email tool, count that too.`,
    better: `## When Circle is the better choice

- Members are active every day and you want native iOS and Android apps.
- You want your own branded app, which Circle sells with Plus.
- You need automated workflows across a large community, and Business or a higher plan fits your budget.
- Several communities or a big team of moderators depend on fine-grained structure.`,
    faq: [
      [
        "Does Circle take a percentage of sales?",
        "Yes, on every plan: 2% on Professional, 1% on Business and Scale, and 0.5% on Plus.",
      ],
      [
        "Is email marketing included with Circle?",
        "Its pricing page lists Email Hub as an add-on. CourseLit includes 25,000 marketing emails a month on Pro and 100,000 on Business.",
      ],
      [
        "Can CourseLit replace Circle?",
        "For a community that supports your courses, often yes. For a large community that members open every day on their phones, Circle's native apps are a real advantage.",
      ],
    ],
    sources: [["Circle pricing", "https://circle.so/pricing"]],
    related: ["skool", "mighty-networks", "kajabi"],
  },
  {
    slug: "mighty-networks",
    name: "Mighty Networks",
    kind: "Hosted community",
    checked: "2 January 2027",
    title: "CourseLit vs Mighty Networks: price and features",
    description:
      "Mighty Networks starts at $950 a year plus 2% of sales. CourseLit Pro is $290 a year with no fee and email included. Compare features, limits and costs.",
    hero: "Mighty Networks builds everything around members meeting each other. CourseLit builds it around what you teach and sell.",
    hub: "A network-first community platform, with courses and branded apps.",
    short: `Pick **CourseLit** if the courses come first. Pro costs $290 a year and takes no share of your sales, against $950 a year plus 2% of sales. It also includes email marketing, which we couldn't find as a built-in tool on Mighty Networks.

Pick **Mighty Networks** if you're building a members' network and courses come second. It includes quizzes, SCORM embeds, landing pages and its own apps, and it can build you a branded one.`,
    rows: [
      ["Price"],
      ["Cheapest plan, paid yearly", "$290 a year", "$950 a year plus 2% of sales"],
      ["Cheapest plan, paid monthly", US.priceMonth, "$95 plus 2% of sales"],
      [
        "Platform fee on sales",
        "None",
        "2% on Starter, 1% on Momentum and Path to Pro, 0.5% on Mighty Pro",
      ],
      ["Free trial", US.trial, "14 days, no card"],
      ["Limits"],
      ["Members and spaces", "No limit on the plan", "Unlimited"],
      ["Team members", "Unlimited", "3, 5 or 10 hosts, unlimited on Mighty Pro"],
      ["Storage", "Unlimited", "200 GB, 500 GB or 1 TB"],
      ["Features"],
      ["Custom domain", "Every plan", "Every plan"],
      ["Quizzes", "y", "y"],
      ["Certificates", "Every plan", "Certifications from Momentum"],
      ["SCORM", US.scorm, "SCORM embeds on every plan"],
      ["Single sign-on", US.sso, "Path to Pro and up"],
      ["API", US.api, "Momentum and up"],
      ["Marketing email", US.email, "Through tools such as Kit, from Momentum"],
      ["Payments", US.gateway, "Stripe"],
      ["Branded mobile app", US.app, "Mighty Pro"],
      ["Run it on your own server", US.selfHost, "Not offered"],
    ],
    plans: [
      { name: "Mighty Starter", sub: 950 / 12, pct: 2 },
      { name: "Mighty Momentum", sub: 2510 / 12, pct: 1 },
      { name: "Mighty Path to Pro", sub: 5030 / 12, pct: 1 },
    ],
    costNote: "Mighty Pro has custom pricing and isn't shown.",
    body: `## Where the difference comes from

### Starter's price isn't the whole price

Mighty's Starter covers a lot: unlimited members, courses, landing pages and a custom domain. But automations through Zapier or Kit, certifications and the API begin on Momentum, which is $2,510 a year plus 1% of sales.

CourseLit has email sequences, [certificates](/courses) and the [API](/developers) on Pro. The jump to Business, at $790 a year, is for [single sign-on](/single-sign-on), SCORM and an audit log.

### Fees at scale

The step from Starter to Momentum halves Mighty's fee, but it only pays for itself at $13,000 a month in sales. Until then, staying on Starter costs less unless you need a Momentum feature.

### Meeting people or finishing courses

Mighty is good at helping members find each other, and its whole design points that way. CourseLit has a [community](/communities) with spaces, events, direct messages, a member directory and challenges. Its strongest tools are on the teaching side: drip schedules, graded quizzes, discussions beside each lesson, and progress you can export through the API.`,
    better: `## When Mighty Networks is the better choice

- Members join to meet each other, and your lessons support that.
- You want a branded app with your name on it and have the budget for Mighty Pro.
- You need SCORM content on the entry plan. Mighty lists SCORM embeds on all plans, and CourseLit has SCORM on Business.
- You already use Kit for email and plan to keep it. Mighty connects to it from Momentum, at $2,510 a year plus 1% of sales.`,
    faq: [
      [
        "How much does Mighty Networks cost?",
        "Starter is $95 a month or $950 a year, plus 2% of sales. Momentum is $251 or $2,510 and Path to Pro is $503 or $5,030, each plus 1% of sales. Mighty Pro has custom pricing.",
      ],
      [
        "Does Mighty Networks charge transaction fees?",
        "Yes. Its plan page lists 2% on Starter, 1% on Momentum and Path to Pro, and 0.5% on Mighty Pro.",
      ],
      [
        "Does CourseLit have a mobile app?",
        "Your school works as an app that learners install from the browser, with push notifications. It isn't listed in the App Store or Google Play.",
      ],
    ],
    sources: [
      ["Mighty Networks pricing", "https://www.onmighty.com/pricing"],
      [
        "Which Mighty Network plan is right for you?",
        "https://docs.onmighty.com/for-hosts/meet-mighty/which-mighty-network-plan-is-right-for-you",
      ],
      [
        "Mighty Networks plan feature chart",
        "https://docs.onmighty.com/for-hosts/meet-mighty/plan-feature-chart",
      ],
    ],
    related: ["circle", "skool", "learnworlds"],
  },
];
