import { LearnerPurchases } from "@/components/account/learner-purchases";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

export const generateMetadata = learnerPageMetadata((t) => t("account.purchases.title"));

export default function AccountPurchasesPage() {
  return <LearnerPurchases />;
}
