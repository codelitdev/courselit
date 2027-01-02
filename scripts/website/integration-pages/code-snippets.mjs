// Integrations that work by pasting the provider's code as a code snippet.
// `snippet` is what the page shows in its copy of the Add snippet dialog.
// Check `sources` and the code injection docs before changing a claim.
const ANALYTICS = "Analytics";
const MARKETING = "Marketing";
const PREFERENCES = "Preferences";

const paste = (name, location, category, where) => [
  "Add it to CourseLit",
  `Open Website, then Settings, then Code Injection, and click Add snippet. Name it ${name}, paste ${where}, and choose ${location} and ${category}.`,
];

export const codeSnippets = [
  {
    slug: "google-analytics",
    name: "Google Analytics",
    group: "analytics",
    title: "Google Analytics for your CourseLit school",
    description:
      "Add Google Analytics 4 to your course website with one snippet. See which pages and campaigns bring learners, count Stripe sales and ask for cookie consent.",
    hero: "Find out which posts, ads and searches bring people to your courses, and which ones lead to a sale.",
    card: "See where visitors come from and which pages lead to a sale.",
    snippet: {
      location: "Head",
      category: ANALYTICS,
      preview:
        '<script async src="https://www.googletagmanager\n  .com/gtag/js?id=G-XXXXXXXXXX"></script>',
    },
    steps: [
      [
        "Copy your Google tag",
        "In Google Analytics, open Admin, then Data streams, and pick your web stream. Click View tag instructions, then Install manually.",
      ],
      paste("Google Analytics", "Head", ANALYTICS, "the tag"),
      [
        "Check the Realtime report",
        "Open your site, accept analytics cookies in the banner, and look for your visit under Realtime.",
      ],
    ],
    code: `<script async src="https://www.googletagmanager.com/gtag/js?id=G-XXXXXXXXXX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-XXXXXXXXXX');

  // Count a sale when Stripe sends the buyer back to your site
  var q = new URLSearchParams(location.search);
  if (q.get('payment') === 'submitted') {
    gtag('event', 'purchase', { transaction_id: q.get('session') });
  }
</script>`,
    codeCaption:
      "The Google tag with sales tracking added. Replace both G-XXXXXXXXXX with your Measurement ID.",
    body: `## What you'll see

The tag runs on your whole site: pages, blog posts, sales pages, checkout and lessons. Google Analytics counts a view when someone moves between pages, as long as **Enhanced measurement** is on for your stream. It's on by default.

That answers questions CourseLit's own reports don't, such as which search or newsletter brought a visitor. For lesson progress, completions and revenue, use the reports in your dashboard.

## Count sales

When someone pays through Stripe, they return to your site at an address that contains \`payment=submitted\`. The code above spots it and sends a \`purchase\` event, with the checkout ID so a page refresh isn't counted twice.

Know its limits before you compare numbers:

- It counts sales. It doesn't know the amount, so Google Analytics won't show revenue.
- A free trial started through Stripe counts too.
- Razorpay payments open on top of your page, so the address doesn't change and nothing is sent.
- Visitors who decline analytics cookies aren't counted.

## Consent is handled for you

Choose **Analytics** as the cookie category and the tag waits until a visitor agrees. Your site also sends Google's Consent Mode signals, so Google knows what each visitor accepted. You can read how this works in the [cookie banner docs](/docs/website/cookie-consent).`,
    faq: [
      [
        "Do I need a cookie banner for Google Analytics?",
        "In the EU and the UK, usually yes. CourseLit shows one as soon as you add a snippet that needs consent, and keeps a log of each choice.",
      ],
      [
        "Why can't I see my own visits?",
        "Check that you accepted analytics cookies, and that no ad blocker is on. During a free trial the tag runs only for you as the school's owner, while you're signed in.",
      ],
    ],
    sources: [
      ["Set up the Google tag", "https://support.google.com/analytics/answer/9304153"],
      ["Enhanced measurement", "https://support.google.com/analytics/answer/9216061"],
      [
        "Purchases and transaction IDs",
        "https://support.google.com/analytics/answer/12313109",
      ],
    ],
    related: ["google-tag-manager", "google-search-console", "plausible"],
  },
  {
    slug: "google-tag-manager",
    name: "Google Tag Manager",
    group: "analytics",
    title: "Google Tag Manager for your online school",
    description:
      "Install Google Tag Manager on your CourseLit site once, then manage every tag in Google. Includes the triggers for page changes and completed Stripe payments.",
    hero: "Paste one container into CourseLit, then add and change your tags in Google without coming back.",
    card: "Manage all your tags in one place, after a single install.",
    snippet: {
      location: "Head",
      category: ANALYTICS,
      preview:
        '<!-- Google Tag Manager -->\n<script async src="https://www.googletagmanager\n  .com/gtm.js?id=GTM-XXXXXXX"></script>',
    },
    steps: [
      [
        "Copy the container code",
        "In Tag Manager, open Admin, then Install Google Tag Manager, and copy the code meant for the head.",
      ],
      paste("Google Tag Manager", "Head", ANALYTICS, "the code"),
      [
        "Publish and preview",
        "Publish your container, then use Preview in Tag Manager to check which tags fire on your site.",
      ],
    ],
    body: `## Two triggers worth setting up

**Page changes.** CourseLit moves between most pages without a full reload. Tags that should fire on every page need a **History Change** trigger as well as **Page View**. Skip this for Google Analytics if Enhanced measurement already counts page changes, or you'll count them twice.

**Completed payments.** Stripe sends buyers back to an address that contains \`payment=submitted\`. Create a Page View trigger for **Page URL contains payment=submitted** and use it for your conversion tags. Trials started through Stripe match too. Razorpay payments don't change the address, so this trigger can't see them.

## Pick the right cookie category

Your container can hold analytics and advertising tags, but the snippet has one category. **Analytics** is a sensible choice. The container then loads only for people who accept analytics cookies.

Don't rely on that alone for ad tags. CourseLit sends Google's Consent Mode signals, so Google's own tags respect a visitor's choice about marketing. For tags from other companies, open **Consent Settings** on the tag in Tag Manager and require \`ad_storage\`.

## When you don't need it

If Google Analytics is the only tag you use, [add it directly](/integrations/google-analytics). Tag Manager pays off once you have three or four tags, or an agency that changes them often.`,
    faq: [
      [
        "Where does the noscript part go?",
        "You can leave it out. Older install instructions had a second part for browsers without JavaScript, and CourseLit adds snippets with JavaScript, so it would never be used.",
      ],
      [
        "Does CourseLit push events to the data layer?",
        "No, CourseLit doesn't send its own events such as enrolments or lesson completions. Use page addresses in your triggers, as shown above.",
      ],
    ],
    sources: [
      [
        "Install a web container",
        "https://support.google.com/tagmanager/answer/14847097",
      ],
      [
        "History Change trigger",
        "https://support.google.com/tagmanager/answer/7679322",
      ],
      [
        "Consent mode in Tag Manager",
        "https://support.google.com/tagmanager/answer/10718549",
      ],
    ],
    related: ["google-analytics", "google-ads", "meta-pixel"],
  },
  {
    slug: "plausible",
    name: "Plausible",
    group: "analytics",
    title: "Plausible Analytics for your online school",
    description:
      "Add Plausible to your CourseLit site for simple, privacy-friendly traffic numbers. Paste one script, and page changes are counted without extra setup.",
    hero: "Simple traffic numbers on one page, from a small script that's built around privacy.",
    card: "Simple, privacy-friendly traffic numbers from a small script.",
    snippet: {
      location: "Head",
      category: ANALYTICS,
      preview:
        '<!-- Privacy-friendly analytics by Plausible -->\n<script async src="https://plausible.io/js/\n  pa-XXXXX.js"></script>',
    },
    steps: [
      [
        "Add your site in Plausible",
        "Enter the domain your school uses, such as learn.example.com, and copy the script Plausible gives you.",
      ],
      paste("Plausible", "Head", ANALYTICS, "the script"),
      [
        "Visit your site",
        "Open a few pages. Plausible shows your visit within moments.",
      ],
    ],
    body: `## Why course creators pick it

Google Analytics can answer almost anything, once you've learned where to look. Plausible shows visitors, sources and top pages on a single screen. If you mainly want to know whether last week's newsletter brought people in, that's enough.

Plausible follows page changes on its own, so moving from a sales page to checkout counts as two views with nothing to configure.

## Does it need the cookie banner?

Plausible says it works without cookies and doesn't need a cookie banner. CourseLit still asks you to choose a category for every snippet, and you have two options:

- **Analytics** is the cautious choice. The script waits for consent, so you'll miss visitors who decline.
- **Necessary** runs for everyone. Choose it only if you've checked that the rules for your visitors allow it. Our own advice is that code which measures visitors shouldn't be marked Necessary.

## Track your sales pages

Every course has its own sales page address, so the **Top pages** list doubles as a list of which offers get attention. Compare it with sales in your CourseLit dashboard to find a page that gets visits and few buyers.`,
    faq: [
      [
        "Can I use a self-hosted Plausible?",
        "Yes. Paste the script from your own Plausible server instead. CourseLit adds whatever code you give it.",
      ],
      [
        "Can I use Plausible and Google Analytics together?",
        "Yes, add each one as its own snippet. Expect different numbers, because they count visitors in different ways.",
      ],
    ],
    sources: [
      ["Plausible script", "https://plausible.io/docs/plausible-script"],
      ["Page changes in Plausible", "https://plausible.io/docs/spa-support"],
    ],
    related: ["google-analytics", "matomo", "posthog"],
  },
  {
    slug: "matomo",
    name: "Matomo",
    group: "analytics",
    title: "Matomo analytics for your CourseLit school",
    description:
      "Run Matomo on your CourseLit site and keep visitor data on your own server. Includes the extra code Matomo needs to count every page change.",
    hero: "Detailed website analytics, with the data on a server you choose.",
    card: "Full analytics, with the data on a server you choose.",
    snippet: {
      location: "Head",
      category: ANALYTICS,
      preview:
        "<!-- Matomo -->\n<script>\n  var _paq = window._paq = window._paq || [];",
    },
    steps: [
      [
        "Copy the tracking code",
        "In Matomo, open the settings for your website and copy the JavaScript tracking code.",
      ],
      paste("Matomo", "Head", ANALYTICS, "the code, followed by the script below"),
      [
        "Click through your site",
        "Open three pages in a row, then check the Visits Log. All three should be listed.",
      ],
    ],
    code: `<script>
  (function () {
    var last = location.href;
    function track() {
      if (location.href === last) return;
      var from = last;
      last = location.href;
      setTimeout(function () {
        var _paq = window._paq = window._paq || [];
        _paq.push(['setReferrerUrl', from]);
        _paq.push(['setCustomUrl', location.href]);
        _paq.push(['setDocumentTitle', document.title]);
        _paq.push(['trackPageView']);
      }, 300);
    }
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = history[name];
      history[name] = function () {
        original.apply(this, arguments);
        track();
      };
    });
    addEventListener('popstate', track);
  })();
</script>`,
    codeCaption: "Paste this under your Matomo tracking code, in the same snippet.",
    body: `## Why the extra script

Matomo's standard code counts a page when it loads from scratch. CourseLit moves between most pages without a full reload, so you'd see only the first page of each visit. The script above tells Matomo whenever the address changes.

If you use Matomo Tag Manager, you can skip the script and add a **History Change** trigger there.

## A good match for self-hosting

Some schools can't send visitor data to an outside company, often because a client or a public body says so. Matomo can run on your own server, and so can [CourseLit](/open-source). Together they keep learner records and visitor data in places you control.

You're then responsible for both servers, including updates and backups.

## Consent

Choose **Analytics** and Matomo waits for the visitor to agree. Your snippet's name appears in the cookie banner, so visitors can see what they're accepting.`,
    faq: [
      [
        "Does this work with Matomo Cloud?",
        "Yes. Copy the tracking code from your Matomo Cloud account. The steps are the same.",
      ],
      [
        "Will Matomo see the lessons people open?",
        "Yes, as page views, because the code runs on lesson pages too. For progress and quiz results, use the reports in CourseLit.",
      ],
    ],
    sources: [
      [
        "Matomo tracking code",
        "https://developer.matomo.org/guides/tracking-javascript-guide",
      ],
      ["Page changes in Matomo", "https://developer.matomo.org/guides/spa-tracking"],
    ],
    related: ["plausible", "posthog", "google-analytics"],
  },
  {
    slug: "posthog",
    name: "PostHog",
    group: "analytics",
    title: "PostHog for your online course website",
    description:
      "Add PostHog to your CourseLit site to build funnels from sales page to checkout and watch session replays. Copy the snippet, set a recent default and go.",
    hero: "Follow people from the sales page to checkout, and replay a session when something looks off.",
    card: "Build funnels and replay sessions to see where buyers stop.",
    snippet: {
      location: "Head",
      category: ANALYTICS,
      preview:
        "posthog.init('<ph_project_token>', {\n  api_host: 'https://us.i.posthog.com',\n  defaults: '2026-08-30',\n})",
    },
    steps: [
      [
        "Copy the web snippet",
        "In PostHog, open your project's settings and copy the HTML snippet. It already holds your project token and region.",
      ],
      paste("PostHog", "Head", ANALYTICS, "the snippet"),
      [
        "Check for page views",
        "Accept analytics cookies on your site, open a few pages and look for them in PostHog's activity view.",
      ],
    ],
    body: `## Keep the defaults line

Recent PostHog snippets include a \`defaults\` date. Leave it in. Any date from 24 May 2025 onwards makes PostHog count a page view each time the address path changes, which is how CourseLit moves between pages.

## A funnel to build first

Create a funnel with three page views:

1. Your sales page. Its address contains \`/p/\` and the name of your course.
2. Checkout, where the address contains \`/checkout\`.
3. A completed Stripe payment, where the address contains \`payment=submitted\`.

If most people leave at step two, look at the price, the plan names and the payment methods you offer. Razorpay payments don't reach step three, because the address stays the same.

## Session replay and learners

Replay shows what a visitor did on the page. That can include what learners type or read in discussions. Before you turn it on, look at PostHog's masking settings, and mention the recording in your privacy policy.`,
    faq: [
      [
        "Should I choose the US or EU region?",
        "You choose when you create your PostHog project, and the snippet follows it. Many schools with learners in Europe prefer the EU region.",
      ],
      [
        "Does PostHog know who my learners are?",
        "Not by name. CourseLit doesn't pass learner details to your snippets, so people show up as anonymous visitors.",
      ],
    ],
    sources: [
      ["PostHog web library", "https://posthog.com/docs/libraries/js"],
      [
        "Page views in PostHog",
        "https://posthog.com/tutorials/single-page-app-pageviews",
      ],
    ],
    related: ["microsoft-clarity", "google-analytics", "plausible"],
  },
  {
    slug: "microsoft-clarity",
    name: "Microsoft Clarity",
    group: "analytics",
    title: "Microsoft Clarity for your course website",
    description:
      "Add Microsoft Clarity to your CourseLit site to see heatmaps and recordings of real visits, so you know what people click and where they leave.",
    hero: "See what people click, how far they scroll and where they give up on your sales page.",
    card: "Heatmaps and recordings that show how people use your pages.",
    snippet: {
      location: "Head",
      category: ANALYTICS,
      preview:
        '<script type="text/javascript">\n  (function(c,l,a,r,i,t,y){\n    c[a]=c[a]||function(){…',
    },
    steps: [
      [
        "Get your tracking code",
        "In your Clarity project, choose to install manually and click Get tracking code.",
      ],
      paste("Microsoft Clarity", "Head", ANALYTICS, "the code"),
      [
        "Open your site",
        "Accept analytics cookies and visit a few pages. Your recording appears in the project.",
      ],
    ],
    body: `## Start with your sales page

Open the heatmap of your best-selling course's sales page and look for three things:

- **How far people scroll.** If most leave before the price, move it up or add a button near the top.
- **Clicks on things that aren't links.** People often click a picture or the curriculum because they want more detail.
- **The questions they open.** If one question in your FAQ gets most of the clicks, answer it higher up the page.

Change one thing, give it a couple of weeks, and look again.

## Consent in Europe

Since 31 October 2025, Clarity needs a consent signal for visits from the EEA, the UK and Switzerland, or some features stop working for those sessions. With the **Analytics** category, CourseLit doesn't load Clarity at all until a visitor agrees. It doesn't send Clarity's own consent signal, though, so check Microsoft's guidance if Europe is a big part of your audience.

## Don't use it for schools for children

Microsoft says Clarity shouldn't be used on sites aimed at people under 18. If you teach children, pick another tool.`,
    faq: [
      [
        "Will Clarity record what learners type?",
        "Microsoft says Clarity masks sensitive content by default. Watch a few of your own recordings before you rely on that, especially on discussion and profile pages.",
      ],
      [
        "Can I use Clarity with Google Analytics?",
        "Yes, and they answer different questions. Google Analytics shows how many people left, and Clarity helps you see why. Add each as its own snippet.",
      ],
    ],
    sources: [
      [
        "Set up Clarity",
        "https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-setup",
      ],
      [
        "Clarity and consent",
        "https://learn.microsoft.com/en-us/clarity/setup-and-installation/consent-mode",
      ],
    ],
    related: ["posthog", "google-analytics", "google-tag-manager"],
  },
  {
    slug: "google-search-console",
    name: "Google Search Console",
    group: "analytics",
    title: "Google Search Console for your online school",
    description:
      "Verify your CourseLit school in Google Search Console with a DNS record, submit the sitemap that's made for you, and see what people search to find you.",
    hero: "See the searches that bring people to your courses, and tell Google about your pages.",
    card: "See which searches find you, and submit your sitemap.",
    facts: [
      ["How it connects", "A DNS record on your own domain"],
      ["Plan", "Every plan, and self-hosted"],
      ["Your sitemap", "Made for you at /sitemap.xml"],
      ["Cookie consent", "Not needed, nothing is added to your pages"],
    ],
    steps: [
      [
        "Connect your own domain",
        "In CourseLit, open Website, then Settings, then Domain, and follow the steps. Skip this if it's done.",
      ],
      [
        "Verify the domain",
        "In Search Console, add a Domain property. Copy the TXT record it shows into your domain's DNS settings, then click Verify.",
      ],
      [
        "Submit your sitemap",
        "Open Sitemaps and enter your school's address followed by /sitemap.xml.",
      ],
    ],
    body: `## Why a DNS record and not the HTML tag

Search Console also offers an HTML tag. Google looks for it in the page's source, and CourseLit adds snippets in the visitor's browser after the page loads, so Google may not find it there. The DNS record doesn't depend on your pages at all, and it covers every address on your domain.

You need your own domain for this. On a \`courselit.app\` address you can't add DNS records.

## What's in your sitemap

CourseLit keeps \`/sitemap.xml\` up to date with your homepage, pages, blog posts, and the sales pages of published courses, downloads and communities. Drafts, unlisted products and lessons aren't in it.

If Search Console says the sitemap is empty, check that **Hide from search engines** is off under **Website**, **Settings**, **Search engines**.

## What to look at after two weeks

Open **Performance** and sort by impressions. Searches where you're shown often and clicked rarely are the easiest wins: rewrite that page's title and description in its [SEO settings](/docs/website/search-engines). Then look for questions people ask that you haven't answered, and write a [blog post](/website-builder) for each.`,
    faq: [
      [
        "How long until my courses show up on Google?",
        "Anything from a few days to several weeks. A sitemap helps Google find pages, but it doesn't guarantee that they're listed.",
      ],
      [
        "Does CourseLit add structured data?",
        "Yes. Course sales pages are described as courses, downloads as products and blog posts as articles, in the format search engines read.",
      ],
    ],
    sources: [
      ["Verify your site", "https://support.google.com/webmasters/answer/9008080"],
    ],
    docs: [["Search engines and AI crawlers", "/docs/website/search-engines"]],
    related: ["google-analytics", "plausible", "google-ads"],
  },
  {
    slug: "meta-pixel",
    name: "Meta Pixel",
    group: "ads",
    title: "Meta Pixel for your online course website",
    description:
      "Add the Meta Pixel to your CourseLit site to measure Facebook and Instagram ads. Count sales with a URL rule and no extra code, and ask for consent first.",
    hero: "Learn which Facebook and Instagram ads sell your course, and reach people who looked but didn't buy.",
    card: "Measure Facebook and Instagram ads, and reach past visitors.",
    snippet: {
      location: "Head",
      category: MARKETING,
      preview:
        "<!-- Meta Pixel Code -->\n<script>\n  !function(f,b,e,v,n,t,s){…}\n  fbq('init', 'YOUR_PIXEL_ID');",
    },
    steps: [
      [
        "Copy the base code",
        "In Meta Events Manager, open your pixel and copy its base code.",
      ],
      paste("Meta Pixel", "Head", MARKETING, "the base code"),
      [
        "Test it",
        "Open your site, accept marketing cookies and check that a PageView reaches Events Manager.",
      ],
    ],
    body: `## Count sales without more code

The base code records page views, including when someone moves between pages on your site. To turn a sale into something your ads can aim for, create a **custom conversion** in Events Manager with this rule: the URL contains \`payment=submitted\`.

That's in the address buyers return to after paying through Stripe. You can enter a value for the conversion yourself, which works well if the ad sells one course at one price.

Two cases to know about:

- Free trials started through Stripe match the rule too.
- Razorpay payments don't change the address, so they aren't counted.

## Audiences that make sense for a course

- People who opened a course's sales page in the last 30 days and didn't reach \`payment=submitted\`.
- People who read your blog, for a free download or a webinar.
- Buyers, so you can leave them out. Nobody likes ads for a course they already own.

Use the page addresses to build these, for example URLs that contain \`/p/\` and your course's name.

## Consent comes first

The pixel is advertising code, so its category is **Marketing**. It loads only for people who accept marketing cookies, and your results will cover only them. That's true of every website that asks properly, and it's why Meta's numbers will be lower than your sales in CourseLit.`,
    faq: [
      [
        "Does CourseLit support the Conversions API?",
        "Not built in. Only the browser pixel works from a snippet. If you need server events, a developer can build that with our API.",
      ],
      [
        "Can I use the pixel during the free trial?",
        "You can add and test it. During the trial it runs only for you as the owner, and it goes live for everyone with a paid plan.",
      ],
    ],
    sources: [
      [
        "Install the Meta Pixel",
        "https://developers.facebook.com/docs/meta-pixel/get-started",
      ],
      [
        "Page changes and the pixel",
        "https://developers.facebook.com/docs/meta-pixel/implementation/tag_spa",
      ],
    ],
    related: ["google-ads", "linkedin-insight-tag", "google-tag-manager"],
  },
  {
    slug: "google-ads",
    name: "Google Ads",
    group: "ads",
    title: "Google Ads conversion tracking for courses",
    description:
      "Track course sales from Google Ads on your CourseLit site. Add the Google tag, then set up a URL-based conversion for completed Stripe payments.",
    hero: "Spend on the keywords that sell your course, and stop paying for the ones that only bring clicks.",
    card: "Track which keywords and ads lead to a course sale.",
    snippet: {
      location: "Head",
      category: MARKETING,
      preview:
        '<script async src="https://www.googletagmanager\n  .com/gtag/js?id=AW-XXXXXXXXXX"></script>',
    },
    steps: [
      [
        "Copy your Google tag",
        "In Google Ads, find your Google tag's instructions and copy the code. Its ID starts with AW-.",
      ],
      paste("Google Ads", "Head", MARKETING, "the tag"),
      [
        "Create the conversion",
        "Add a website conversion that's measured with a URL, and use: URL contains payment=submitted.",
      ],
    ],
    body: `## Why a URL is enough

Google Ads can count a page load as a conversion without an event snippet. Buyers who pay through Stripe come back to an address with \`payment=submitted\` in it, so that page load is your sale.

Give the conversion a fixed value if your ad sells one course. Set **Count** to **One** if repeat loads of the page would mislead you.

## When you want transaction IDs

The URL method can't pass an ID for each order. If you'd rather send one, choose to set up the conversion with code and add this below your Google tag, with your own label:

\`\`\`html
<script>
  var q = new URLSearchParams(location.search);
  if (q.get('payment') === 'submitted') {
    gtag('event', 'conversion', {
      send_to: 'AW-XXXXXXXXXX/LABEL',
      transaction_id: q.get('session')
    });
  }
</script>
\`\`\`

Use one method or the other. With both, you'd count each sale twice.

## Two things that aren't counted

- **Razorpay payments.** They open on top of your page, so the address never changes.
- **People who decline marketing cookies.** The tag waits for the **Marketing** category. CourseLit also sends Google's Consent Mode signals, so the tag knows what was accepted.

If you run Google Analytics as well, you can import its \`purchase\` event into Google Ads and skip this setup. The [Google Analytics page](/integrations/google-analytics) shows how to send it. Pick one source for your bidding.`,
    faq: [
      [
        "Can I track sign-ups for a free download?",
        "Not with a URL rule, because people stay on the same page when they sign up. Track sales, and compare sign-ups in your contacts list.",
      ],
      [
        "Should I add this tag if I use Tag Manager?",
        "No, add the Google Ads tag inside Tag Manager. Two copies of the same tag can count things twice.",
      ],
    ],
    sources: [
      [
        "Google tag for Google Ads",
        "https://support.google.com/google-ads/answer/7548399",
      ],
      [
        "Set up web conversions",
        "https://support.google.com/google-ads/answer/12216226",
      ],
    ],
    related: ["google-analytics", "meta-pixel", "google-tag-manager"],
  },
  {
    slug: "linkedin-insight-tag",
    name: "LinkedIn Insight Tag",
    group: "ads",
    title: "LinkedIn Insight Tag for your course website",
    description:
      "Add the LinkedIn Insight Tag to your CourseLit site to measure campaigns for professional courses and reach people who visited your sales pages.",
    hero: "For professional and B2B courses: measure your LinkedIn campaigns and reach past visitors.",
    card: "Measure LinkedIn campaigns for professional courses.",
    snippet: {
      location: "Body",
      category: MARKETING,
      preview: '<script type="text/javascript">\n  _linkedin_partner_id = "XXXXXXX";',
    },
    steps: [
      [
        "Copy the Insight Tag",
        "In Campaign Manager, open Measure, then Signals manager, then Insight Tag. Choose to install the tag yourself and copy the code.",
      ],
      paste("LinkedIn Insight Tag", "Body", MARKETING, "the code"),
      [
        "Wait for your domain",
        "Visit your site and accept marketing cookies. Your domain then shows up in Campaign Manager.",
      ],
    ],
    body: `## Is LinkedIn worth it for your course?

Clicks on LinkedIn usually cost more than on other networks, so the numbers work best when a sale is worth a lot: certification, leadership programmes, or training that an employer pays for. For a $29 hobby course, start somewhere cheaper.

## Set up a conversion

In Campaign Manager, create a conversion based on a page load, with a URL that contains \`payment=submitted\`. Buyers land on that address after paying through Stripe.

If your sale takes longer, because you talk to a training manager first, use the page with your contact form or booking link as the conversion instead.

## Be careful with sensitive topics

LinkedIn's terms say the tag shouldn't be on pages that collect or contain sensitive data, such as some health or financial services. A CourseLit snippet runs on your whole site, and you can't limit it to a few pages. If you teach in one of those fields, read the terms before you add it.`,
    faq: [
      [
        "Why Body and not Head?",
        "LinkedIn asks for the code near the end of the page. The Body option adds it there.",
      ],
      [
        "Can company learners sign in with LinkedIn?",
        "No. Learners sign in with an email code or Google, or with SAML single sign-on on Business and when you self-host.",
      ],
    ],
    sources: [
      ["Add the Insight Tag", "https://www.linkedin.com/help/lms/answer/a418880"],
    ],
    related: ["meta-pixel", "google-ads", "hubspot"],
  },
  {
    slug: "hubspot",
    name: "HubSpot",
    group: "chat",
    title: "HubSpot tracking and chat for your school",
    description:
      "Add the HubSpot tracking code to your CourseLit site for visitor activity and live chat. Includes the extra code that counts each page people open.",
    hero: "Bring visits to your course site into the CRM your sales team already uses.",
    card: "Bring site visits and live chat into your CRM.",
    snippet: {
      location: "Body",
      category: MARKETING,
      preview:
        '<!-- Start of HubSpot Embed Code -->\n<script id="hs-script-loader" async defer\n  src="//js.hs-scripts.com/XXXXXXX.js"></script>',
    },
    steps: [
      [
        "Copy the tracking code",
        "In HubSpot's settings, find Tracking code and copy the embed code.",
      ],
      paste("HubSpot", "Body", MARKETING, "the code, followed by the script below"),
      [
        "Check your traffic",
        "Accept marketing cookies on your site and open a few pages. They appear in HubSpot's traffic reports.",
      ],
    ],
    code: `<script>
  (function () {
    var last = location.pathname;
    function track() {
      if (location.pathname === last) return;
      last = location.pathname;
      setTimeout(function () {
        var _hsq = window._hsq = window._hsq || [];
        _hsq.push(['setPath', location.pathname + location.search]);
        _hsq.push(['trackPageView']);
      }, 300);
    }
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = history[name];
      history[name] = function () {
        original.apply(this, arguments);
        track();
      };
    });
    addEventListener('popstate', track);
  })();
</script>`,
    codeCaption: "Paste this under the HubSpot code, in the same snippet.",
    body: `## Why the extra script

HubSpot's code records a page view once, when it first loads. CourseLit moves between most pages without loading everything again, so without the script you'd only see the first page of a visit. It uses the two functions HubSpot provides for this, \`setPath\` and \`trackPageView\`.

## What moves across, and what doesn't

The tracking code follows visits, and it can show HubSpot's live chat if you've set that up. It doesn't copy your learners, purchases or course progress into HubSpot.

To bring those across, a developer can read contacts and customers from the [CourseLit API](/developers) and write them to HubSpot on a schedule. For a one-off move, export from one side and import the CSV on the other.

## Do you need both?

If you use HubSpot only for newsletters, try the [email marketing](/email-marketing) that's part of CourseLit first. It knows who bought what, so you can write to everyone who owns a course without syncing anything. Keep HubSpot if a sales team works in it every day.`,
    faq: [
      [
        "Is there a native HubSpot integration?",
        "No. CourseLit runs HubSpot's tracking code and chat on your site. Syncing contacts takes the API or a CSV file.",
      ],
      [
        "Which cookie category should I choose?",
        "Marketing, because the code follows visitors and links them to contacts. Chat then appears only after someone accepts marketing cookies.",
      ],
    ],
    sources: [
      [
        "Install the tracking code",
        "https://knowledge.hubspot.com/reports/install-the-hubspot-tracking-code",
      ],
      [
        "Tracking code functions",
        "https://developers.hubspot.com/docs/api/events/tracking-code",
      ],
    ],
    related: ["intercom", "linkedin-insight-tag", "tawk-to"],
  },
  {
    slug: "intercom",
    name: "Intercom",
    group: "chat",
    title: "Intercom chat for your CourseLit school",
    description:
      "Put the Intercom Messenger on your CourseLit site so visitors can ask before they buy. Copy the visitor snippet, pick a category and answer in Intercom.",
    hero: "Answer the question that's stopping someone from buying, while they're still on the page.",
    card: "Answer questions from visitors while they're on your site.",
    snippet: {
      location: "Body",
      category: PREFERENCES,
      preview:
        '<script>\n  window.intercomSettings = {\n    app_id: "YOUR_APP_ID",\n  };',
    },
    steps: [
      [
        "Copy the visitor snippet",
        "In Intercom's installation guide, use the version for website visitors without logins. Put in your app ID.",
      ],
      paste("Intercom", "Body", PREFERENCES, "the code"),
      [
        "Say hello",
        "Open your site, accept the cookie category and send yourself a message.",
      ],
    ],
    body: `## Use the version for visitors

Intercom has two snippets. One is for logged-in users and passes their name, email and ID. CourseLit doesn't give learner details to snippets, so that version won't work. Use the one for visitors. Ask for an email address in your first automatic message, so you can reply after they leave.

If your Intercom data is hosted in Europe or Australia, use the address for that region in the snippet.

## Chat waits for consent

The Messenger sets cookies, so it shouldn't be marked **Necessary**. With **Preferences**, it appears once a visitor accepts that category. Some people won't, so keep another way to reach you, such as an email address in your footer.

## What to automate

Most questions before a sale are the same few: how long access lasts, whether there's a certificate, and whether you give refunds. Write those answers into the FAQ on your sales page first. Then use chat for the questions you didn't expect, and add them to the FAQ as they repeat.

For questions about a lesson, [discussions in the lesson](/courses) work better than chat, because every learner sees the answer.`,
    faq: [
      [
        "Does the chat show inside lessons?",
        "Yes. Snippets run on every page of your site, including lessons and the learner dashboard.",
      ],
      [
        "Can I show it only on sales pages?",
        "CourseLit has no page setting for snippets. Intercom can limit who sees the Messenger by page address in its own settings.",
      ],
    ],
    sources: [
      [
        "Install Intercom on a website",
        "https://developers.intercom.com/installing-intercom/web/installation",
      ],
    ],
    related: ["tawk-to", "hubspot", "google-analytics"],
  },
  {
    slug: "tawk-to",
    name: "tawk.to",
    group: "chat",
    title: "Add tawk.to live chat to your online school",
    description:
      "Add tawk.to live chat to your CourseLit site in a few minutes. Copy the widget code, paste it as a snippet and answer visitors from one inbox.",
    hero: "Put a chat bubble on your school's site and talk to visitors as they browse.",
    card: "Put a live chat bubble on every page of your site.",
    snippet: {
      location: "Body",
      category: PREFERENCES,
      preview:
        '<!--Start of Tawk.to Script-->\n<script type="text/javascript">\n  var Tawk_API = Tawk_API || {},',
    },
    steps: [
      [
        "Copy the widget code",
        "In the tawk.to dashboard, open the settings of your property, find the chat widget and copy its code.",
      ],
      paste("tawk.to", "Body", PREFERENCES, "the code"),
      [
        "Try it from your phone",
        "Open your site on your phone, accept the cookies and check that the bubble doesn't cover a button.",
      ],
    ],
    body: `## If you have more than one school

Each property in tawk.to has its own widget code. Create a property for each school, and check the property's name before you copy. Otherwise, messages from one school end up in the other's inbox.

## Chat when you're one person

A chat bubble makes people expect a quick answer. If you teach alone, set your hours in tawk.to and let the widget take a message outside them. An honest "I reply within a day" is better than silence.

It helps most around a launch. Keep chat on while the cart is open, note what people ask, and put the answers on your sales page afterwards.

## Consent

Chat widgets usually set cookies to remember a conversation, so choose **Preferences** and not **Necessary**. The bubble appears after a visitor accepts that category. Add an email address to your footer for everyone else.`,
    faq: [
      [
        "Why can't I see the chat bubble?",
        "Check that you accepted the Preferences category. Open Cookie settings in your site's footer to change your choice. During a free trial, only the school's owner sees it, while signed in.",
      ],
      [
        "Can learners use it inside a course?",
        "Yes, it shows on lesson pages too. For questions about the lesson itself, CourseLit's own discussions keep the answer next to the lesson.",
      ],
    ],
    sources: [
      [
        "Add a widget to your website",
        "https://help.tawk.to/article/adding-a-widget-to-your-website",
      ],
    ],
    related: ["intercom", "hubspot", "google-analytics"],
  },
];
