type EmailAction<T extends string = string> = {
  actionType?: T | null;
  actionData?: Record<string, unknown> | null;
};

/** The saved "On send, tag contact" choice. An action without a tag does
 * nothing, so it reads as no action. */
export function savedEmailAction<T extends string>(email: EmailAction<T>) {
  const tag = email.actionData?.tag;
  return email.actionType && typeof tag === "string" && tag.trim()
    ? { actionType: email.actionType, actionData: email.actionData ?? null }
    : { actionType: null, actionData: null };
}

/** What saving the choice sends. The mail service can't clear an action's
 * type, but it skips one without a tag, so "No action" clears the tag. */
export function emailActionBody<T extends string>(email: EmailAction<T>) {
  return email.actionType
    ? { actionType: email.actionType, actionData: email.actionData ?? {} }
    : { actionData: {} };
}
