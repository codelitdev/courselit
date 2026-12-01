/**
 * @jest-environment node
 */

import { NextRequest } from "next/server";
import Domain from "@models/Domain";
import User from "@models/User";
import { auth } from "@/auth";
import constants from "@config/constants";

jest.mock("@models/Domain");
jest.mock("@models/User");
jest.mock("@/services/logger", () => ({ error: jest.fn() }));
jest.mock("@config/constants", () => ({
    __esModule: true,
    default: { multitenant: true },
}));
jest.mock("@/auth", () => ({
    auth: {
        api: {
            getSession: jest.fn(),
        },
    },
}));

const domain = {
    _id: "domain-id",
    name: "school",
    settings: { title: "Acme School" },
};

function request(body: unknown, headers: Record<string, string> = {}) {
    const all: Record<string, string> = {
        domain: "school",
        host: "school.courselit.app",
        "x-forwarded-proto": "https",
        "user-agent": "jest",
        ...headers,
    };
    return {
        headers: {
            get: jest.fn((name: string) => all[name] ?? null),
        },
        json: jest.fn().mockResolvedValue(body),
    } as unknown as NextRequest;
}

const fetchMock = jest.fn();

describe("POST /api/support/session", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        global.fetch = fetchMock as unknown as typeof fetch;
        (constants as { multitenant: boolean }).multitenant = true;
        process.env.FRONTLIT_TEAM_ID = "team_support";
        process.env.FRONTLIT_SUPPORT_API_KEY = "support-key";
        process.env.FRONTLIT_API_URL = "https://api.support.test/";
        (Domain.findOne as jest.Mock).mockResolvedValue(domain);
        (auth.api.getSession as unknown as jest.Mock).mockResolvedValue({
            user: { email: "admin@acme.test" },
        });
        (User.findOne as jest.Mock).mockResolvedValue({
            userId: "user-1",
            email: "admin@acme.test",
            name: "Ada Admin",
        });
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => ({ token: "session-token" }),
        });
    });

    afterAll(() => {
        delete process.env.FRONTLIT_TEAM_ID;
        delete process.env.FRONTLIT_SUPPORT_API_KEY;
        delete process.env.FRONTLIT_API_URL;
    });

    it("starts a session with the user, school and error", async () => {
        const { POST } = await import("../route");
        const response = await POST(
            request({
                page: "/dashboard/product/abc/content",
                error: { title: "Upload Failed", message: "TUS 413" },
            }),
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            token: "session-token",
        });
        expect(fetchMock).toHaveBeenCalledWith(
            "https://api.support.test/support-sessions",
            expect.objectContaining({ method: "POST" }),
        );
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers["x-frontlit-apikey"]).toBe("support-key");
        expect(JSON.parse(init.body)).toEqual({
            contact: {
                email: "admin@acme.test",
                name: "Ada Admin",
                externalId: "user-1",
            },
            account: {
                id: "school",
                name: "Acme School",
                url: "https://school.courselit.app",
            },
            context: {
                page: "/dashboard/product/abc/content",
                errorTitle: "Upload Failed",
                error: "TUS 413",
                userAgent: "jest",
            },
        });
    });

    it("is unavailable on self-hosted (single tenant) setups", async () => {
        (constants as { multitenant: boolean }).multitenant = false;
        const { POST } = await import("../route");
        const response = await POST(request({ page: "/dashboard" }));

        expect(response.status).toBe(404);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("is unavailable without a support team", async () => {
        delete process.env.FRONTLIT_TEAM_ID;
        const { POST } = await import("../route");
        const response = await POST(request({ page: "/dashboard" }));

        expect(response.status).toBe(404);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects signed-out requests", async () => {
        (auth.api.getSession as unknown as jest.Mock).mockResolvedValue(null);
        const { POST } = await import("../route");
        const response = await POST(request({ page: "/dashboard" }));

        expect(response.status).toBe(401);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects a malformed body", async () => {
        const { POST } = await import("../route");
        const response = await POST(request({ page: 42 }));

        expect(response.status).toBe(400);
    });

    it("reports a failed session as a bad gateway", async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 500 });
        const { POST } = await import("../route");
        const response = await POST(request({ page: "/dashboard" }));

        expect(response.status).toBe(502);
    });
});
