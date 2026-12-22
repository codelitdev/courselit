"use client";

import { Loader2 } from "lucide-react";
import { AuthGate } from "@/components/auth-gate";
import { PageHeader } from "@/components/layout/page-header";
import { useSupportChat } from "@/components/support-chat";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/codelit/button";
import { docsUrl } from "@/lib/docs-links";

const DISCORD_INVITE = "https://discord.com/invite/GR4bQsN";

type Channel = {
  title: string;
  body: string;
  action: string;
} & ({ href: string } | { onClick: () => void; pending?: string });

function ChannelCard({ channel }: { channel: Channel }) {
  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle>{channel.title}</CardTitle>
      </CardHeader>
      <CardContent className="flex-1">
        <p className="text-sm text-muted-foreground">{channel.body}</p>
      </CardContent>
      <CardFooter>
        {"href" in channel ? (
          <Button asChild variant="secondary">
            <a href={channel.href} target="_blank" rel="noreferrer">
              {channel.action}
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            onClick={channel.onClick}
            disabled={!!channel.pending}
            aria-busy={!!channel.pending}
          >
            {channel.pending ? (
              <>
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                {channel.pending}
              </>
            ) : (
              channel.action
            )}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

export default function SupportPage() {
  // The hosted product has CourseLit's team on chat; a self-hosted
  // installation keeps the community channels and paid support.
  const { enabled: chatEnabled, starting, contactSupport } = useSupportChat();

  const documentation: Channel = {
    title: "Documentation",
    body: "Our documentation contains tutorials on how to do everything in CourseLit.",
    href: docsUrl(),
    action: "See documentation",
  };
  const channels: Channel[] = chatEnabled
    ? [
        documentation,
        {
          title: "Chat with us",
          body: "Questions, problems or bugs: talk to the CourseLit team right here.",
          action: "Start a chat",
          onClick: () => void contactSupport(),
          pending: starting ? "Opening the chat…" : undefined,
        },
        {
          title: "Join the community",
          body: "Become a part of the community, learn and share with others building with CourseLit.",
          href: DISCORD_INVITE,
          action: "Open Discord",
        },
      ]
    : [
        documentation,
        {
          title: "Ask in Discord",
          body: "Come ask your questions directly from the team. We are quite active there.",
          href: DISCORD_INVITE,
          action: "Open Discord",
        },
        {
          title: "Found a bug?",
          body: "We encourage you to raise an issue so that we can make the product better for everyone.",
          href: "https://github.com/codelitdev/courselit/issues",
          action: "Post an issue",
        },
      ];

  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader
          title="Support"
          description="Questions, problems or ideas: here is how to reach us."
        />
        <section className="grid gap-4 lg:grid-cols-3">
          {channels.map((channel) => (
            <ChannelCard key={channel.title} channel={channel} />
          ))}
        </section>
        {chatEnabled ? null : (
          <section>
            <h2 className="text-lg font-semibold">Priority support</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              In case you need to get in touch with the team to get help faster, we
              offer <strong>paid</strong> support. Please reach out to us on{" "}
              <a href="mailto:support@courselit.app" className="underline">
                CourseLit Support
              </a>{" "}
              with your requirements.
            </p>
          </section>
        )}
      </main>
    </AuthGate>
  );
}
