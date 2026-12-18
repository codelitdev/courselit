import { hostnames, type InstallConfig, type MediaKind } from "../config.ts";
import { CLI_VERSION, type ImageSet } from "../pins.ts";

/**
 * `courselit.json`: what was installed and the answers given, without
 * credentials (those are in `.env`). A re-run offers these answers as the
 * defaults, and compares the images to decide whether to back up first.
 */
export interface InstallMetadata {
  cli: string;
  images: ImageSet;
  name: string;
  domain: string;
  adminEmail: string;
  serverIp?: string;
  localCerts?: boolean;
  media: {
    kind: MediaKind;
    server?: string;
    endpoint?: string;
    region?: string;
    privateBucket?: string;
    publicBucket?: string;
    publicUrl?: string;
    disableTagging?: boolean;
  };
  email: {
    host: string;
    port: number;
    user: string;
    fromName: string;
    fromAddress: string;
  };
  urls: { admin: string; api: string };
  updatedAt: string;
}

export function buildMetadata(
  config: InstallConfig,
  images: ImageSet,
  now = new Date(),
): InstallMetadata {
  const media = config.media;
  const host = hostnames(config);
  return {
    cli: CLI_VERSION,
    images,
    name: config.name,
    domain: config.domain,
    adminEmail: config.adminEmail,
    ...(config.serverIp ? { serverIp: config.serverIp } : {}),
    ...(config.localCerts ? { localCerts: true } : {}),
    media:
      media.kind === "existing"
        ? { kind: media.kind, server: media.server }
        : media.kind === "s3"
          ? {
              kind: media.kind,
              endpoint: media.endpoint,
              region: media.region,
              privateBucket: media.privateBucket,
              publicBucket: media.publicBucket,
              publicUrl: media.publicUrl,
              ...(media.disableTagging ? { disableTagging: true } : {}),
            }
          : { kind: media.kind },
    email: {
      host: config.smtp.host,
      port: config.smtp.port,
      user: config.smtp.user,
      fromName: config.smtp.fromName,
      fromAddress: config.smtp.fromAddress,
    },
    urls: { admin: `https://${host.admin}`, api: `https://${host.api}` },
    updatedAt: now.toISOString(),
  };
}

export function renderMetadata(metadata: InstallMetadata): string {
  return `${JSON.stringify(metadata, null, 2)}\n`;
}
