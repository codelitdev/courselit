import { revalidateTag } from "next/cache";
import { forgetSchoolReadsInFlight } from "@/lib/public-api-json";
import { handleRevalidateRequest } from "@/lib/school-cache-revalidation";
import { schoolHostCache } from "@/lib/school-resolution";

export function POST(request: Request): Promise<Response> {
  return handleRevalidateRequest(request, {
    secret: process.env.STOREFRONT_REVALIDATE_SECRET,
    // Expire now rather than serve the old copy once more: the creator who
    // just saved is usually the next visitor.
    revalidate: (tag) => revalidateTag(tag, { expire: 0 }),
    forgetSchool: (schoolId) => {
      schoolHostCache.deleteSchool(schoolId);
      // Visitors from now on read afresh rather than join a read that
      // started before the change.
      forgetSchoolReadsInFlight(schoolId);
    },
  });
}
