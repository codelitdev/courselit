import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyWizardData } from "./flow";
import { AboutStep, JOINING_A_TEAM_HINT } from "./steps";

describe("onboarding You step", () => {
  test("points team invitees at their invitation link (#1166)", () => {
    const html = renderToStaticMarkup(
      <AboutStep
        name=""
        onName={() => {}}
        email="maya@example.com"
        profile={emptyWizardData().profile}
        onProfile={() => {}}
      />,
    );
    expect(html).toContain("Signed in as maya@example.com");
    expect(html).toContain(JOINING_A_TEAM_HINT.replace("'", "&#x27;"));
  });
});
