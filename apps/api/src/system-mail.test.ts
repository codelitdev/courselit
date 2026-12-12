import { describe, expect, it, spyOn } from "bun:test";
import { formatInvitationExpiry, sendSystemMail, smtpFrom } from "./system-mail.js";

const message = {
  to: "teammate@example.com",
  subject: "Welcome",
  text: "Your invitation is ready.",
  html: "<p>Your invitation is ready.</p>",
};

describe("system mail delivery", () => {
  it("uses SendLit when the platform team key is configured", async () => {
    let request: { url: string; init: RequestInit } | null = null;
    const result = await sendSystemMail(message, {
      env: {
        NODE_ENV: "production",
        SENDLIT_SERVER: "https://sendlit.example.test",
        SENDLIT_PLATFORM_TEAM_API_KEY: "sl_platform_key",
        EMAIL_HOST: "smtp.example.test",
      },
      fetcher: async (input, init) => {
        request = { url: String(input), init: init as RequestInit };
        return new Response(JSON.stringify({ txeId: "txe_123", status: "queued" }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      },
      transportFactory: () => {
        throw new Error("SMTP must not be selected when SendLit is configured");
      },
    });

    expect(result).toBe("sendlit");
    expect(request).not.toBeNull();
    const capturedRequest = request as unknown as { url: string; init: RequestInit };
    expect(capturedRequest.url).toBe("https://sendlit.example.test/emails");
    expect((capturedRequest.init.headers as Record<string, string>)["x-sendlit-apikey"]).toBe(
      "sl_platform_key",
    );
    expect(JSON.parse(capturedRequest.init.body as string)).toMatchObject({
      to: message.to,
      subject: message.subject,
      html: message.html,
    });
  });

  it("falls back to SMTP when SendLit is not configured", async () => {
    let transportOptions: unknown;
    let sentMessage: unknown;
    const result = await sendSystemMail(message, {
      env: {
        NODE_ENV: "production",
        EMAIL_HOST: "smtp.example.test",
        EMAIL_PORT: "2525",
        EMAIL_USER: "mailer",
        EMAIL_PASS: "secret",
        EMAIL_FROM: "CourseLit <noreply@example.test>",
      },
      transportFactory: (options) => {
        transportOptions = options;
        return {
          sendMail: async (input) => {
            sentMessage = input;
          },
        };
      },
    });

    expect(result).toBe("smtp");
    expect(transportOptions).toEqual({
      host: "smtp.example.test",
      port: 2525,
      auth: { user: "mailer", pass: "secret" },
    });
    expect(sentMessage).toMatchObject({
      from: "CourseLit <noreply@example.test>",
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  });

  it("sends a school's name as the From name through SendLit", async () => {
    let body: Record<string, unknown> = {};
    await sendSystemMail(
      { ...message, fromName: "Yoga with Nalini", stream: "sign_in" },
      {
        env: {
          SENDLIT_SERVER: "https://sendlit.example.test",
          SENDLIT_PLATFORM_TEAM_API_KEY: "sl_platform_key",
        },
        fetcher: async (_input, init) => {
          body = JSON.parse((init as RequestInit).body as string);
          return new Response(JSON.stringify({ txeId: "txe_1" }), {
            status: 202,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    expect(body.fromName).toBe("Yoga with Nalini");
  });

  it("passes custom headers, such as List-Unsubscribe, to SendLit and to SMTP", async () => {
    const headers = {
      "List-Unsubscribe": "<https://school.example/unsubscribe/u1.x.all.y>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
    let body: Record<string, unknown> | null = null;
    await sendSystemMail(
      { ...message, headers },
      {
        env: {
          NODE_ENV: "production",
          SENDLIT_SERVER: "https://sendlit.example.test",
          SENDLIT_PLATFORM_TEAM_API_KEY: "sl_platform_key",
        },
        fetcher: async (_input, init) => {
          body = JSON.parse((init as RequestInit).body as string);
          return new Response(JSON.stringify({ txeId: "txe_1", status: "queued" }), {
            status: 202,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    expect((body as unknown as { headers: unknown }).headers).toEqual(headers);

    let sent: Record<string, unknown> | null = null;
    await sendSystemMail(
      { ...message, headers },
      {
        env: { NODE_ENV: "production", EMAIL_HOST: "smtp.example.test" },
        transportFactory: () => ({
          sendMail: async (input) => {
            sent = input;
          },
        }),
      },
    );
    expect((sent as unknown as { headers: unknown }).headers).toEqual(headers);

    // No headers: none are sent.
    await sendSystemMail(message, {
      env: { NODE_ENV: "production", EMAIL_HOST: "smtp.example.test" },
      transportFactory: () => ({
        sendMail: async (input) => {
          sent = input;
        },
      }),
    });
    expect(sent).not.toHaveProperty("headers");
  });

  it("keeps the SMTP address and swaps in the From name", () => {
    expect(smtpFrom("CourseLit <noreply@example.test>", "Yoga with Nalini")).toEqual({
      name: "Yoga with Nalini",
      address: "noreply@example.test",
    });
    expect(smtpFrom("noreply@example.test", "School")).toEqual({
      name: "School",
      address: "noreply@example.test",
    });
    expect(smtpFrom("CourseLit <noreply@example.test>", undefined)).toBe(
      "CourseLit <noreply@example.test>",
    );
  });

  it("dumps mail to the console in non-production when no provider is configured", async () => {
    const info = spyOn(console, "info").mockImplementation(() => undefined);

    const result = await sendSystemMail(message, {
      env: { NODE_ENV: "development" },
    });

    expect(result).toBe("console");
    expect(info).toHaveBeenCalledWith("[CourseLit] System email", message);
    info.mockRestore();
  });

  it("does not log system mail content in production when no provider is configured", async () => {
    const info = spyOn(console, "info").mockImplementation(() => undefined);

    await expect(
      sendSystemMail(message, { env: { NODE_ENV: "production" } }),
    ).rejects.toThrow("System email delivery is not configured");

    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

describe("team invitation expiry", () => {
  const expiresAt = new Date("2026-12-19T18:11:56Z");

  it("reads as a date in the school's time zone", () => {
    expect(formatInvitationExpiry(expiresAt, "Asia/Kolkata")).toBe(
      "December 19, 2026 at 11:41 PM GMT+5:30",
    );
  });

  it("uses UTC when the school has no or an unknown time zone", () => {
    expect(formatInvitationExpiry(expiresAt, null)).toBe(
      "December 19, 2026 at 6:11 PM UTC",
    );
    expect(formatInvitationExpiry(expiresAt, "Not/AZone")).toBe(
      "December 19, 2026 at 6:11 PM UTC",
    );
  });
});
