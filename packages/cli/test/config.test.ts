import { describe, expect, test } from "bun:test";
import {
  ConfigError,
  checkConfig,
  checkDomain,
  checkEmail,
  checkHost,
  checkName,
  checkPort,
  checkUrl,
  hostnames,
  sslipIp,
} from "../src/config.ts";
import { configWith, MEDIA } from "./fixtures.ts";

describe("answers", () => {
  test("domains are bare and lowercase", () => {
    expect(checkDomain(" Example.COM. ")).toBe("example.com");
    expect(checkDomain("learn.example.co.uk")).toBe("learn.example.co.uk");
    for (const bad of [
      "localhost",
      "https://example.com",
      "example.com/x",
      "1.2.3",
      "300.1.1.1",
      "-a.com",
      "a_b.com",
    ]) {
      expect(() => checkDomain(bad)).toThrow(ConfigError);
    }
  });

  test("SMTP hosts are bare host names", () => {
    expect(checkHost(" SMTP.Example.com. ")).toBe("smtp.example.com");
    // A container on the same network, such as a local mail catcher.
    expect(checkHost("mailpit")).toBe("mailpit");
    for (const bad of [
      "smtp://lol.com",
      "smtp.example.com:587",
      "https://x.com/",
      "a b.com",
    ]) {
      expect(() => checkHost(bad)).toThrow(/without smtp:\/\/ or a port/);
    }
  });

  test("a wrong email address says what one looks like", () => {
    expect(() =>
      checkEmail("Earth, mars", "From address", "no-reply@example.com"),
    ).toThrow(
      "The From address must be a single email address, such as no-reply@example.com.",
    );
  });

  test("an IP address becomes its sslip.io domain", () => {
    expect(checkDomain(" 203.0.113.5 ")).toBe("203-0-113-5.sslip.io");
    expect(sslipIp("203-0-113-5.sslip.io")).toBe("203.0.113.5");
    expect(sslipIp("example.com")).toBeUndefined();
    expect(sslipIp("999-0-113-5.sslip.io")).toBeUndefined();
    const config = checkConfig(configWith(MEDIA.rustfs, { domain: "203.0.113.5" }));
    expect(config.domain).toBe("203-0-113-5.sslip.io");
    // Schools' apex domains are told to point at the same server.
    expect(config.serverIp).toBe("203.0.113.5");
    expect(hostnames(config).admin).toBe("admin.203-0-113-5.sslip.io");
  });

  test("installation names are safe as directory and Compose project names", () => {
    expect(checkName("prod-1")).toBe("prod-1");
    for (const bad of ["", "Prod", "-x", "a/b", "a".repeat(41)]) {
      expect(() => checkName(bad)).toThrow(ConfigError);
    }
  });

  test("emails can't carry characters that would break the generated files", () => {
    expect(checkEmail("a.b+c@example.com")).toBe("a.b+c@example.com");
    for (const bad of [
      "a@b",
      "a b@example.com",
      "a$b@example.com",
      "<a@example.com>",
    ]) {
      expect(() => checkEmail(bad)).toThrow(ConfigError);
    }
  });

  test("port 465 is refused: CourseLit only uses STARTTLS", () => {
    expect(checkPort("2525")).toBe(2525);
    expect(() => checkPort("465")).toThrow(/STARTTLS/);
    expect(() => checkPort("0")).toThrow(ConfigError);
  });

  test("URLs need https unless allowed", () => {
    expect(checkUrl("https://x.example.com/", "u")).toBe("https://x.example.com");
    expect(() => checkUrl("http://x.example.com", "u")).toThrow(ConfigError);
    expect(checkUrl("http://10.0.0.5:8000", "u", { allowHttp: true })).toBe(
      "http://10.0.0.5:8000",
    );
  });

  test("a whole configuration", () => {
    const config = checkConfig(
      configWith(MEDIA.s3, { domain: "EXAMPLE.com", serverIp: "203.0.113.7" }),
    );
    expect(config.domain).toBe("example.com");
    expect(() =>
      checkConfig(configWith(MEDIA.rustfs, { serverIp: "300.1.1.1" })),
    ).toThrow(ConfigError);
    const named = configWith(MEDIA.rustfs);
    named.smtp.fromName = 'A "quoted" name';
    expect(() => checkConfig(named)).toThrow(/From name/);
  });

  test("hostnames follow the media option", () => {
    expect(hostnames(configWith(MEDIA.existing))).toMatchObject({
      media: null,
      files: null,
    });
    expect(hostnames(configWith(MEDIA.s3))).toMatchObject({
      media: "media.example.com",
      files: null,
    });
    expect(hostnames(configWith(MEDIA.rustfs))).toMatchObject({
      admin: "admin.example.com",
      media: "media.example.com",
      files: "files.example.com",
    });
  });
});
