import { type BlocksText, englishBlocksText } from "../../i18n";
import type { CourseLitHomeOffer } from "../shared/types";

export function homeCtaLabel(
  offer: CourseLitHomeOffer,
  { t }: BlocksText = englishBlocksText(),
): string {
  return offer.kind === "community"
    ? t("joinTheCommunity")
    : offer.kind === "download"
      ? t("getTheDownload")
      : t("startLearning");
}
