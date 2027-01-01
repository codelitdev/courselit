// The fee calculator page. It uses the same plan prices as the comparison pages.
import { PRO_MONTH, PRO_YEAR } from "./courselit.mjs";

const SALES = 2000;
const PRICE = 100;

export const feeCalculator = ({ all, hero, text, START }) => {
  const plans = [
    { name: "CourseLit Pro", sub: PRO_YEAR / 12, us: true },
    ...all
      .filter((c) => c.plans)
      .flatMap((c) =>
        c.plans.map((p) => ({
          name: p.name + (c.monthly ? " (billed monthly)" : ""),
          sub: p.sub,
          pct: p.pct,
          flat: p.flat,
          href: `/courselit-vs-${c.slug}`,
        })),
      ),
  ].map((p) => ({ ...p, sub: Math.round(p.sub * 100) / 100 }));

  const cost = (p, sales, price) =>
    p.sub + ((p.pct ?? 0) / 100) * sales + (p.flat ?? 0) * Math.round(sales / price);
  const usd = (n) => `$${Math.round(n).toLocaleString("en-US")}`;
  const rows = plans
    .map((p) => ({ ...p, total: cost(p, SALES, PRICE) }))
    .sort((a, b) => a.total - b.total);
  const max = rows.at(-1).total;
  const row = (p) =>
    `<tr${p.us ? ' class="us"' : ""}><th scope="row">${p.href ? `<a href="${p.href}">${p.name}</a>` : p.name}</th><td>${usd(p.sub)}</td><td>${usd(p.total - p.sub)}</td><td><b>${usd(p.total)}</b><i style="width:${Math.max(1, Math.round((p.total / max) * 100))}%"></i></td></tr>`;

  const content = `<div class="cl-fee" id="cl-fee">
<style>
.cl-fee{--cl-fg:var(--foreground,#261d16);--cl-muted-fg:var(--muted-foreground,#5c544b);--cl-card:var(--card,#fefdfb);--cl-border:var(--border,#e2ddd5);--cl-accent:#b54c3d;--cl-tint:rgba(198,91,76,.07);color:var(--cl-fg);font:inherit;font-family:"fl-hanken-grotesk","Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;max-width:61rem;margin:0 auto;container-type:inline-size}
:host(.dark) .cl-fee,.dark .cl-fee{--cl-accent:#eb8373;--cl-tint:rgba(235,131,115,.09)}
.cl-fee *{box-sizing:border-box}
.cl-fee form{display:grid;gap:20px;margin:0 0 24px}
@container (min-width:600px){.cl-fee form{grid-template-columns:2fr 1fr}}
.cl-fee label{display:block;font-weight:600;margin-bottom:8px}
.cl-fee .in{display:flex;align-items:center;gap:8px;border:1px solid var(--cl-border);border-radius:12px;background:var(--cl-card);padding:0 14px}
.cl-fee .in:focus-within{outline:2px solid var(--cl-accent);outline-offset:2px}
.cl-fee input{width:100%;min-height:48px;border:0;background:none;color:inherit;font:inherit;font-size:1.1rem;outline:0}
.cl-fee .scroll{overflow-x:auto;border:1px solid var(--cl-border);border-radius:16px;background:var(--cl-card)}
.cl-fee table{width:100%;min-width:560px;border-collapse:collapse;font-size:.95rem;font-variant-numeric:tabular-nums}
.cl-fee th,.cl-fee td{padding:10px 16px;text-align:left;border-bottom:1px solid var(--cl-border)}
.cl-fee thead th{font-weight:600}
.cl-fee tbody th{font-weight:400}
.cl-fee tbody tr:last-child>*{border-bottom:0}
.cl-fee td:last-child{width:34%}
.cl-fee i{display:block;height:6px;margin-top:5px;border-radius:3px;background:var(--cl-border)}
.cl-fee .us{background:var(--cl-tint)}
.cl-fee .us th{font-weight:600}
.cl-fee .us i{background:var(--cl-accent)}
.cl-fee a{color:inherit;text-decoration:underline;text-underline-offset:3px;text-decoration-color:var(--cl-border)}
.cl-fee a:hover{text-decoration-color:currentColor}
.cl-fee .note{margin:12px 4px 0;color:var(--cl-muted-fg);font-size:.875rem;line-height:1.5}
</style>
<form>
<div><label for="cl-sales">Your sales in a month</label><div class="in"><span>$</span><input id="cl-sales" inputmode="decimal" autocomplete="off" value="${SALES}"></div></div>
<div><label for="cl-price">Average price</label><div class="in"><span>$</span><input id="cl-price" inputmode="decimal" autocomplete="off" value="${PRICE}"></div></div>
</form>
<div class="scroll" role="region" aria-label="Monthly cost of each plan" tabindex="0">
<table>
<thead><tr><th scope="col">Plan</th><th scope="col">Subscription</th><th scope="col">Fee on sales</th><th scope="col">Total a month</th></tr></thead>
<tbody>
${rows.map(row).join("\n")}
</tbody>
</table>
</div>
<p class="note">US dollars, billed yearly unless marked. Card processing isn't included.</p>
<script>
(function(){
  function search(root){
    var x=root.getElementById?root.getElementById("cl-fee"):null;
    if(x&&!x.hasAttribute("data-ready"))return x;
    var all=root.querySelectorAll("*");
    for(var i=0;i<all.length;i++)if(all[i].shadowRoot){x=search(all[i].shadowRoot);if(x)return x}
    return null;
  }
  var el=search(document);
  if(!el)return;
  el.setAttribute("data-ready","");
  var plans=${JSON.stringify(plans)};
  var body=el.querySelector("tbody"),trs=[].slice.call(body.rows);
  var sales=el.querySelector("#cl-sales"),price=el.querySelector("#cl-price");
  function num(input){var n=parseFloat(input.value.replace(/[^0-9.]/g,""));return isFinite(n)?Math.min(n,1e8):0}
  function usd(n){return "$"+Math.round(n).toLocaleString("en-US")}
  var items=plans.map(function(p){return {p:p,tr:trs.filter(function(t){return t.cells[0].textContent===p.name})[0]}});
  function update(){
    var s=num(sales),pr=num(price),n=pr?Math.round(s/pr):0;
    items.forEach(function(it){it.fee=(it.p.pct||0)/100*s+(it.p.flat||0)*n;it.total=it.p.sub+it.fee});
    items.sort(function(a,b){return a.total-b.total});
    var max=items[items.length-1].total;
    items.forEach(function(it){
      it.tr.cells[2].textContent=usd(it.fee);
      it.tr.querySelector("b").textContent=usd(it.total);
      it.tr.querySelector("i").style.width=Math.max(1,it.total/max*100)+"%";
      body.appendChild(it.tr);
    });
  }
  sales.addEventListener("input",update);
  price.addEventListener("input",update);
  el.querySelector("form").addEventListener("submit",function(e){e.preventDefault()});
})();
</script>
</div>`;

  return {
    $schema: "https://frontlit.app/schema/page.v1.json",
    title: "Course platform fee calculator",
    description:
      "Enter your monthly sales to see what CourseLit, Kajabi, Teachable, Thinkific, Podia, Skool and other platforms would cost you, with their fees included.",
    layout: [
      hero({
        preTitle: "Calculator",
        title: "What does your course platform *really cost?*",
        titleLevel: "h1",
        description:
          "A low subscription can hide a fee on every sale. Enter your numbers and see the whole bill.",
        buttonCaption: "",
        buttonAction: "",
        secondaryButtonCaption: "",
        secondaryButtonAction: "",
        verticalPadding: "py-16",
      }),
      {
        name: "embed",
        settings: {
          cssId: "calculator",
          verticalPadding: "py-8",
          contentType: "script",
          content,
        },
      },
      text(`## How the numbers work

Each total is the plan's subscription plus the platform's own fee on your sales. We use yearly billing, shown per month, except for Skool, where we use its monthly price.

- **Payment processing is left out.** Stripe and similar services charge roughly 2.9% + 30¢ on a US card whichever platform you choose, so it doesn't change the order much.
- **Skool's fee seems to cover card processing.** We count only the part above 2.9% + 30¢: 7.1% on Hobby and nothing on Pro.
- **LearnWorlds Starter charges $5 per enrolment.** That's why we ask for your average price.
- **Some platforms charge more if you bring your own payment account.** Kajabi, Teachable and Thinkific do. These totals assume you use theirs.
- **Add-ons aren't included.** Extra email subscribers, contacts or apps can raise the bill.

Cheapest isn't always best. The plans include different things, so open a [comparison](/compare) before you decide. Each one lists its sources and the date we checked them.`),
      text(`## When does a sales fee stop being worth it?

A plan with a fee is a good deal until the fee costs more than the next plan up. With the prices above:

- **Skool Hobby to Pro:** about $1,270 a month in sales
- **Teachable Starter to Builder:** about $533 a month
- **Podia Mover to Shaker:** $840 a month
- **LearnWorlds Starter to Pro Trainer:** 7 enrolments a month
- **Circle Professional to Business:** $11,000 a month

If your sales jump around, look at your average over the last three months, not your best one.

CourseLit has no fee to outgrow. Pro is $${PRO_MONTH} a month or $${PRO_YEAR} a year at any level of sales. [See what's included](/pricing).`),
      {
        name: "banner",
        settings: {
          layout: "boxed",
          title: "Keep what you sell",
          description:
            "CourseLit takes no cut on any plan. Try it with your own course.",
          buttonCaption: "Start free trial",
          buttonAction: START,
          secondaryButtonCaption: "Compare platforms",
          secondaryButtonAction: "/compare",
        },
      },
    ],
  };
};
