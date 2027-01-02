// Facts and copy for the pages that compare CourseLit with platforms you can self-host.
// See course-platforms.mjs for how to keep these up to date.
import { US } from "./courselit.mjs";

export const selfHostedPlatforms = [
  {
    slug: "learnhouse",
    name: "LearnHouse",
    kind: "Open source",
    checked: "2 January 2027",
    title: "CourseLit vs LearnHouse: open-source LMS compared",
    description:
      "Both are AGPL-3.0 and free to self-host. CourseLit takes payments when you self-host, while LearnHouse needs its Enterprise Edition. Compare the rest.",
    hero: "Two open-source platforms under the same licence. The big difference is what's left out of the free version.",
    hub: "Open source and modern. Selling from a self-hosted copy needs its Enterprise Edition.",
    short: `Pick **CourseLit** if you want to sell. Self-hosted CourseLit has every feature, including payments, single sign-on and SCORM, with no licence key. On LearnHouse, those need the paid Enterprise Edition when you host it yourself.

Pick **LearnHouse** if you teach for free, or if you like its boards, podcasts and interactive plays. Its Community Edition is a capable free platform for that.`,
    rows: [
      ["Self-hosted"],
      ["Licence", "AGPL-3.0", "AGPL-3.0, with a paid Enterprise Edition"],
      ["Taking payments", "Included", "Enterprise Edition"],
      ["Single sign-on and SCORM", "Included", "Enterprise Edition"],
      ["Certificates", "Included", "Included"],
      [
        "Installer",
        "One command on a Linux server",
        "One command, with Node.js and Docker",
      ],
      ["Cloud price"],
      [
        "Cheapest plan",
        "$24.17 a month, paid yearly ($290)",
        "$47 a month, paid yearly ($564)",
      ],
      ["Custom domain and certificates", "Every plan", "Pro, $143 a month paid yearly"],
      ["API and MCP", "Every plan", "Pro"],
      [
        "SSO and SCORM",
        "Business, $65.83 a month paid yearly",
        "Business, $319 a month paid yearly",
      ],
      ["Team members", "Unlimited", "3, 10 or 25 admin seats"],
      ["Platform fee on sales", "None", "None"],
      ["Free trial", US.trial, "14 days, no card"],
      ["Features"],
      ["Outgoing webhooks", US.webhooks, "Pro"],
      ["Email marketing", US.email, "Newsletter and CRM listed under Enterprise"],
      ["Digital downloads as products", "y", "Not listed in its payment docs"],
      ["Mobile app", US.app, "iOS and Android"],
    ],
    plans: [
      { name: "LearnHouse Standard", sub: 47 },
      { name: "LearnHouse Pro", sub: 143 },
      { name: "LearnHouse Business", sub: 319 },
    ],
    costNote: "These are cloud plans. LearnHouse's page showed yearly billing only.",
    body: `## Where the difference comes from

### Open source in two different ways

LearnHouse splits its code. The Community Edition is free and open, and business features such as payments, single sign-on, SCIM and SCORM belong to the Enterprise Edition. That's a common way to fund open source.

CourseLit has [one edition](/open-source). What we run in our cloud is what you can download, and there's no licence key to unlock anything. We earn from people who'd rather not run servers.

If you plan to charge for courses on your own server, this decides it before you compare anything else.

### Different cloud plans

On LearnHouse's cloud, the $47 Standard plan doesn't include a custom domain or certificates. Those come with Pro at $143. On CourseLit, both are on [Pro at $24.17](/pricing) billed yearly, together with the [REST API and MCP server](/developers).

### What you can sell

LearnHouse lets you sell courses, community memberships, podcasts, boards and plays, or bundle them. CourseLit sells courses, [digital downloads](/digital-downloads) and community memberships, with one-time, subscription and instalment prices. It also has [email marketing](/email-marketing) built in to bring buyers back.`,
    better: `## When LearnHouse is the better choice

- You want to run free courses on your own server and like its editor. Its Community Edition covers that well.
- Collaborative boards, podcasts or interactive plays are part of how you teach.
- You need webhooks, SCIM or LTI, which CourseLit doesn't have.
- You want native iOS and Android apps.`,
    faq: [
      [
        "Are CourseLit and LearnHouse both open source?",
        "Yes, both use the AGPL-3.0 licence. LearnHouse also has a paid Enterprise Edition with extra features. CourseLit has a single edition with everything in it.",
      ],
      [
        "Can I sell courses with self-hosted LearnHouse?",
        "Its documentation says payments on a self-hosted copy need the Enterprise Edition. Self-hosted CourseLit includes payments through your own Stripe or Razorpay account.",
      ],
      [
        "Is self-hosted CourseLit ready for production?",
        "CourseLit 0.80 is in pre-release, so expect changes and keep backups. Our cloud is the easier choice if you don't have experience running servers.",
      ],
    ],
    sources: [
      ["LearnHouse pricing", "https://www.learnhouse.app/pricing"],
      ["LearnHouse payments", "https://docs.learnhouse.app/platform/payments"],
      ["LearnHouse on GitHub", "https://github.com/learnhouse/learnhouse"],
    ],
    related: ["moodle", "open-edx", "learndash"],
  },
  {
    slug: "moodle",
    name: "Moodle",
    kind: "Open source",
    checked: "2 January 2027",
    title: "CourseLit vs Moodle: selling courses or running classes",
    description:
      "Moodle runs classes for schools and universities. CourseLit sells courses from your own website. Compare hosting, payments, SCORM and what each does best.",
    hero: "Both are open source, but they answer different questions. Moodle asks how to run a class. CourseLit asks how to sell a course.",
    hub: "The standard for schools and universities. Free to self-host, with a huge plugin library.",
    short: `Pick **CourseLit** if you sell courses to the public. It starts with the things Moodle leaves to you: a website with sales pages, checkout with subscriptions and instalments, coupons, and email marketing.

Pick **Moodle** if you run classes: teachers, cohorts, assignments, gradebooks, roles and years of records. Few tools come close, and it's free to host yourself.`,
    rows: [
      ["Running it"],
      ["Licence", "AGPL-3.0", "GPL-3.0"],
      ["Self-hosting", "Free, every feature", "Free, every feature"],
      [
        "Official hosting",
        "From $29 a month, unlimited learners",
        "MoodleCloud, priced by number of users",
      ],
      ["Selling"],
      ["Website with sales pages", "y", "Not its focus. Most sites pair it with a CMS"],
      [
        "Taking payments",
        "Stripe or Razorpay, built in",
        "PayPal is standard, other gateways are plugins",
      ],
      ["Subscriptions and instalments", "y", "Not in the standard payment enrolment"],
      ["Email marketing", "y", "Not its focus"],
      ["Teaching"],
      ["Assignments and gradebook", "Not available", "y"],
      [
        "Quizzes",
        "Multiple choice with one or several answers, graded automatically",
        "Many question types, with question banks",
      ],
      ["SCORM", US.scorm, "SCORM 1.2, built in"],
      ["Certificates", "Built in", "Through the Custom certificate plugin"],
      ["SAML single sign-on", US.sso, "Through a plugin"],
      ["Plugins", "No plugin directory", "A large official directory"],
      ["API", US.api, "Web services API"],
    ],
    body: `## Where the difference comes from

### Selling a course on Moodle

You can charge for a Moodle course. Its "Enrolment on payment" method puts a price on the course and takes the money through a payment gateway. PayPal comes as standard, and others, such as Stripe, are plugins that Moodle says you use at your own risk.

What you don't get is a shop around it. You'd add a website for the sales page, something for coupons and instalments, and an email tool for launches. CourseLit has [the website](/website-builder), [checkout](/payments) and [email](/email-marketing) in one place.

### Teaching a class on CourseLit

This is what Moodle was made for. It has assignments that teachers mark, a real gradebook, question banks, group work and permissions for a whole institution. CourseLit has lessons, multiple-choice quizzes, drip schedules, discussions and certificates. That covers most courses people buy online. For a university term with marked work, use Moodle.

### What hosting really costs

Both are free to download, and with both you pay for a server and someone's time. Moodle's advantage is age: there are guides, partners and administrators everywhere. Its current long-term release, 5.3, gets security fixes until October 2029. CourseLit 0.80 is in pre-release, though its [installer](/docs/self-hosting/install) sets up the whole stack with one command.

If you'd rather not run anything, MoodleCloud charges by users. Its pages showed about US$170 a year for 50 users, and around $2,000 for 750, with a custom domain as an extra or on the top plan. Prices are set in Australian dollars, so check the current figure. CourseLit's cloud doesn't count learners.`,
    better: `## When Moodle is the better choice

- You're a school, university or training department with teachers and marked work.
- You need LTI, competencies, offline activities or something only a plugin provides.
- Policy requires a long-established platform with a published support period.
- You have a Moodle administrator already.`,
    faq: [
      [
        "Can I use Moodle to sell courses?",
        "Yes, with its Enrolment on payment method, which includes PayPal. You'll need other tools for a sales website, instalments and marketing emails.",
      ],
      [
        "Is CourseLit a replacement for Moodle?",
        "For selling courses to the public, it can be. For classes with marked assignments and a gradebook, Moodle is the better fit.",
      ],
      [
        "Can I use my SCORM packages from Moodle in CourseLit?",
        "Yes, if you have the original package files. CourseLit accepts SCORM 1.2 and 2004 on Business and when self-hosted. A package with several activities opens only the first, so test each one.",
      ],
    ],
    sources: [
      ["Moodle source and licence", "https://github.com/moodle/moodle"],
      ["Moodle releases", "https://moodledev.io/general/releases"],
      ["Enrolment on payment", "https://docs.moodle.org/502/en/Enrolment_on_payment"],
      ["Payment gateways", "https://docs.moodle.org/503/en/Payment_gateways"],
      ["SCORM questions", "https://docs.moodle.org/503/en/SCORM_FAQ"],
      [
        "Custom certificate",
        "https://docs.moodle.org/503/en/Custom_certificate_module",
      ],
      ["MoodleCloud plans", "https://www.moodlecloud.com/standard-plans/"],
    ],
    related: ["open-edx", "learnhouse", "learnworlds"],
  },
  {
    slug: "open-edx",
    name: "Open edX",
    kind: "Open source",
    checked: "2 January 2027",
    title: "CourseLit vs Open edX: which should you run?",
    description:
      "Open edX powers large course catalogues for universities and governments. CourseLit suits people selling their own courses. Compare setup, payments and cost.",
    hero: "Open edX is built for institutions with thousands of learners and an engineering team. CourseLit is built for the person who made the course.",
    hub: "Built for universities and governments. Powerful, and it needs a technical team.",
    short: `Pick **CourseLit** if you're one person or a small team selling courses. You can start in our cloud today, and payments, website and email are already connected. Open edX's own shop software is deprecated.

Pick **Open edX** if you're a university, government or large company with a technical team, or a budget for a hosting partner. It's proven at a scale few others reach.`,
    rows: [
      ["Running it"],
      ["Licence", "AGPL-3.0", "AGPL-3.0"],
      [
        "Made for",
        "Creators, academies and small teams",
        "Universities, governments and companies",
      ],
      [
        "Official hosting",
        "From $29 a month",
        "Through partner companies, no list price",
      ],
      [
        "Self-hosting",
        "One-command installer",
        "Tutor, the official Docker distribution",
      ],
      [
        "Server it asks for",
        "2 CPUs, 4 GB memory, 20 GB disk at least",
        "2 CPUs, 4 GB memory, 8 GB disk at least. 4 CPUs, 8 GB and 25 GB recommended",
      ],
      ["Selling"],
      [
        "Taking payments",
        "Stripe or Razorpay, built in",
        "The project's ecommerce service is deprecated",
      ],
      ["Website with sales pages", "y", "Course catalogue. Marketing site is separate"],
      ["Email marketing", "y", "Not its focus"],
      ["Community memberships", "y", "Course discussions"],
      ["Teaching"],
      ["Assessment", "Multiple-choice quizzes", "Many problem types, graded courses"],
      ["SCORM", US.scorm, "Through an add-on included with Tutor"],
      ["Mobile apps", US.app, "Open-source iOS and Android apps you build yourself"],
    ],
    body: `## Where the difference comes from

### Payments are the first question

If you want to charge for courses, look at this before anything else. The Open edX documentation says its ecommerce service is deprecated, was last tagged for the Redwood release, and gets no fixes or new features. Organisations that sell on Open edX usually connect their own shop or work with a provider who has built one.

In CourseLit, you connect [your Stripe or Razorpay account](/payments) and set a price. Subscriptions, instalments and coupons are there from the start.

### Two very different installs

Open edX describes self-managing as ideal for teams with technical expertise, and points to Tutor to do it. Tutor is a good tool. You still end up looking after a large system with many services.

CourseLit has an API, a worker, two web apps and [one PostgreSQL database](/open-source). It needs media storage and email too, and the installer can set those up on the same server. It's a smaller thing to understand, and also a younger one: 0.80 is in pre-release.

### Scale

The Open edX project reports more than 70,000 courses and 165 million learners across its sites. If you're planning for hundreds of thousands of learners, that track record matters more than an easy setup. Most schools that sell their own courses will never need it.`,
    better: `## When Open edX is the better choice

- You run degree, public or national programmes at very large scale.
- Your courses need varied problem types, graded assessment and instructor teams.
- You have engineers, or a partner from the project's directory, to run it.
- You want a platform governed by a wider community, and not by one company.`,
    faq: [
      [
        "Can you sell courses on Open edX?",
        "Yes, but not out of the box any more. Its ecommerce service is deprecated, so you'd connect your own shop or use a provider that includes one.",
      ],
      [
        "Is Open edX free?",
        "The software is free under AGPL-3.0. You pay for servers and the people who run them, or for a hosting partner.",
      ],
      [
        "Is CourseLit easier to self-host than Open edX?",
        "It has fewer parts and a one-command installer. Both suit someone who's comfortable with Linux.",
      ],
    ],
    sources: [
      ["Open edX: get started", "https://openedx.org/get-started/"],
      ["Open edX platform and licence", "https://github.com/openedx/openedx-platform"],
      [
        "Open edX ecommerce (deprecated)",
        "https://docs.openedx.org/en/latest/site_ops/install_configure_run_guide/ecommerce-deprecated/install_ecommerce.html",
      ],
      [
        "Tutor requirements",
        "https://docs.tutor.edly.io/gettingstarted/requirements.html",
      ],
    ],
    related: ["moodle", "learnhouse", "learndash"],
  },
  {
    slug: "learndash",
    name: "LearnDash",
    kind: "WordPress plugin",
    checked: "2 January 2027",
    title: "CourseLit vs LearnDash: plugin or platform?",
    description:
      "LearnDash adds courses to a WordPress site you run, from $350 a year. CourseLit is a complete platform at $290 a year. Compare upkeep, costs and features.",
    hero: "LearnDash turns a WordPress site into a school. CourseLit is a school from the start, with no plugins to keep in step.",
    hub: "A WordPress plugin. A strong choice if you already run a WordPress site.",
    short: `Pick **CourseLit** if you're starting fresh or are tired of updates. Website, checkout, community and email come together, and our cloud looks after the servers. Pro is $290 a year with hosting included. LearnDash is $350 a year for one site, and you add hosting.

Pick **LearnDash** if you already have a WordPress site you like and someone who looks after it. You keep your theme, your plugins and your content, and add courses to them.`,
    rows: [
      ["Price"],
      [
        "Yearly price",
        "$290 on Pro",
        "$350 for one site, in a bundle with other plugins",
      ],
      ["Hosting", "Included", "Separate. A hosted option is also sold"],
      ["Try it", US.trial, "48-hour demo"],
      ["Platform fee on sales", "None", "None listed for the plugin"],
      ["Looking after it"],
      [
        "Updates",
        "Done for you in the cloud",
        "You update WordPress, the theme and each plugin",
      ],
      [
        "After you stop paying",
        "Your cloud school closes. You can still self-host for free",
        "No updates or support",
      ],
      ["Features"],
      [
        "Website",
        "Built-in page builder and blog",
        "WordPress, with any theme or builder",
      ],
      [
        "Payments",
        "Stripe or Razorpay",
        "Stripe, PayPal and Razorpay, or a shop plugin",
      ],
      ["Quizzes", "Multiple choice with one or several answers", "8 question types"],
      ["Certificates", "y", "y"],
      ["Email marketing", US.email, "Through another plugin or service"],
      ["Community", "y", "Through another plugin"],
      ["SCORM", US.scorm, "Through a paid third-party add-on"],
      [
        "Extending it",
        "API and MCP server, open code",
        "Thousands of WordPress plugins",
      ],
    ],
    body: `## Where the difference comes from

### Add up the whole stack

LearnDash's price covers the course plugin, in a bundle with The Events Calendar, Give and Kadence. A working school usually also needs WordPress hosting, a way to send email reliably, backups and often a community plugin. Some of these are free, and none of them look after themselves.

With CourseLit, those parts are in [one plan](/pricing). You give up choice: you get our page builder and our community, not the pick of a whole marketplace.

### Who fixes it on a Sunday

On WordPress, an update to one plugin can break another. If you have a developer, or enjoy this work, it's manageable, and the flexibility is worth it. If you'd rather write lessons, a hosted platform takes that job away.

### Owning your school

Many people choose WordPress so that no company can take their site away. That's a fair reason, and CourseLit shares it. The code is [open source](/open-source), and you can run the same platform on your own server for free. There isn't a one-click move from our cloud to your server yet, so you'd use the API to bring your content across.`,
    better: `## When LearnDash is the better choice

- Your WordPress site already ranks, sells and looks the way you want.
- You need a particular plugin, such as a booking system or a complex membership setup.
- You want essay, sorting or fill-in-the-blank questions. CourseLit quizzes are multiple choice.
- You sell group seats to organisations.`,
    faq: [
      [
        "Is CourseLit a WordPress plugin?",
        "No. It's a separate platform with its own website builder. You can keep a WordPress site on your main domain and run your school on a subdomain.",
      ],
      [
        "How much does LearnDash cost?",
        "Its site listed $350 a year for one site on 2 January 2027, and $599 a year for 10. That doesn't include web hosting.",
      ],
      [
        "Which is easier to maintain?",
        "CourseLit's cloud, because we run it. Self-hosted CourseLit and WordPress both need someone to look after the server.",
      ],
    ],
    sources: [
      ["LearnDash", "https://www.liquidweb.com/software/learndash/"],
      ["LearnDash licence", "https://docs.nexcess.com/software/learndash/license/"],
      [
        "LearnDash and SCORM",
        "https://docs.nexcess.com/software/learndash/scorm-xapi/",
      ],
      [
        "LearnDash and Razorpay",
        "https://docs.nexcess.com/software/learndash/razorpay-integration/",
      ],
    ],
    related: ["moodle", "learnhouse", "teachable"],
  },
];
