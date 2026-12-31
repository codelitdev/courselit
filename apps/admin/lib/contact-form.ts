export type ContactForm = {
  name: string;
  bio: string;
  status: "active" | "deactivated";
  subscribed: boolean;
  tags: string[];
};

function sameTags(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  const rightTags = new Set(right);
  return left.every((tag) => rightTags.has(tag));
}

/**
 * What to save after an edit: only the fields that changed, so saving a tag
 * never writes back a subscription the form merely showed. Each part is null
 * when nothing in it changed.
 */
export function contactChanges(saved: ContactForm, form: ContactForm) {
  const profile: Partial<Pick<ContactForm, "name" | "bio" | "status">> = {};
  if (form.name.trim() !== saved.name.trim()) profile.name = form.name.trim();
  if (form.bio.trim() !== saved.bio.trim()) profile.bio = form.bio.trim();
  if (form.status !== saved.status) profile.status = form.status;
  const marketing: Partial<Pick<ContactForm, "subscribed" | "tags">> = {};
  if (form.subscribed !== saved.subscribed) marketing.subscribed = form.subscribed;
  if (!sameTags(form.tags, saved.tags)) marketing.tags = form.tags;
  return {
    profile: Object.keys(profile).length > 0 ? profile : null,
    marketing: Object.keys(marketing).length > 0 ? marketing : null,
  };
}
