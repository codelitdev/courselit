import { describe, expect, test } from "bun:test";
import { MARKETING_PREFERENCE_WORDING } from "@courselit/api-contract/marketing-preference";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyWizardData } from "./flow";
import { AboutStep, JOINING_A_TEAM_HINT } from "./steps";

const render = (news: boolean | null) =>
  renderToStaticMarkup(
    <AboutStep
      name=""
      onName={() => {}}
      email="maya@example.com"
      profile={emptyWizardData().profile}
      onProfile={() => {}}
      news={news}
      onNews={() => {}}
    />,
  );

describe("onboarding You step", () => {
  test("points team invitees at their invitation link (#1166)", () => {
    const html = render(null);
    expect(html).toContain("Signed in as maya@example.com");
    expect(html).toContain(JOINING_A_TEAM_HINT.replace("'", "&#x27;"));
  });

  test("asks about news only when it can be asked", () => {
    expect(render(null)).not.toContain(MARKETING_PREFERENCE_WORDING);
    const html = render(false);
    expect(html).toContain(MARKETING_PREFERENCE_WORDING);
    expect(html).toContain('aria-checked="false"');
    expect(render(true)).toContain('aria-checked="true"');
  });
});
