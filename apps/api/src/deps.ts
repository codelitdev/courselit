import type { Observability } from "@codelitdev/observability";
import type { Clock } from "@codelitdev/platform";
import type { AuthRuntime } from "./auth/authenticate.js";
import type { BillingBundle } from "./billing.js";
import type { GifClient } from "./gifs.js";
import type { MediaLitClient } from "./media.js";
import type { PaymentProvider } from "./payments.js";
import type { DnsResolver } from "./school-hosts.js";
import type { SendLitConfig } from "./sendlit-client.js";
import type { StorefrontCache } from "./storefront-cache.js";
import type { SupportChatClient } from "./support-chat.js";
import type { UnsplashClient } from "./unsplash.js";

export type DispatchDeps = AuthRuntime & {
  clock: Clock;
  billing: BillingBundle;
  billingMode: "cloud" | "oss";
  mediaLit: MediaLitClient;
  unsplash: UnsplashClient;
  gifs: GifClient;
  /** CourseLit's in-app support chat; disabled unless hosted and configured. */
  supportChat: SupportChatClient;
  serviceName: string;
  databaseReady: boolean;
  observability?: Observability;
  /** Optional in-memory provider used by API tests; production resolves this from school settings. */
  paymentProvider?: PaymentProvider;
  sendLit: SendLitConfig;
  /** Optional DNS stub used by API tests for custom domain verification. */
  dnsResolver?: DnsResolver;
  /** Clears a school's cached public data on the storefront after staff
   * change it. Absent (tests, or not configured): nothing is sent. */
  storefrontCache?: StorefrontCache;
};
