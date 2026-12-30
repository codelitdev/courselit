import type { HostedConsentProblem } from "@codelitdev/oauth-server-kit/express";
import type { DispatchDeps } from "./deps.js";
import { resolveSchoolContext } from "./school-context.js";
import { listSchoolsForUser } from "./schools.js";

/**
 * Why an account can't connect an app, for the consent page. An app acts on
 * the account's selected school, so without one every request it makes would
 * be refused. Uses the same lookup as those requests.
 */
export async function connectAppProblem(
  deps: Pick<DispatchDeps, "db" | "clock" | "auth" | "billingMode">,
  principalId: string,
): Promise<HostedConsentProblem | undefined> {
  const school = await resolveSchoolContext({
    db: deps.db,
    clock: deps.clock,
    principalId,
    credential: { kind: "session", credentialId: principalId },
    requestedPublicSchoolId: null,
  });
  if (school.ok) return undefined;
  const url = `${deps.auth.webOrigin}/`;
  const schools = await listSchoolsForUser(deps.db, principalId);
  if (schools.length > 0) {
    return {
      message:
        "No school is selected for this account. Choose one in the dashboard, then connect the app again.",
      link: { label: "Open the dashboard", url },
    };
  }
  // On a self-hosted installation only its super admin can create a school.
  if (deps.billingMode !== "cloud") {
    return {
      message:
        "This account isn't on any school's team. Use the account you manage your school with.",
    };
  }
  return {
    message:
      "This account isn't on any school's team. Use the account you manage your school with, or create a school and connect the app again.",
    link: { label: "Create a school", url },
  };
}
