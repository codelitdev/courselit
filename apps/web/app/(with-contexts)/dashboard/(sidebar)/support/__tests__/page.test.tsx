import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ServerConfigContext } from "@components/contexts";
import Page from "../page";

jest.mock("@components/admin/dashboard-content", () => ({
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("@courselit/components-library", () => {
    const Box = ({ children }: { children: React.ReactNode }) => (
        <div>{children}</div>
    );
    return {
        Card: Box,
        CardContent: Box,
        CardFooter: Box,
        CardHeader: Box,
        CardTitle: Box,
        Button2: ({
            children,
            onClick,
        }: {
            children: React.ReactNode;
            onClick?: () => void;
        }) => <button onClick={onClick}>{children}</button>,
        ToastAction: () => null,
        useToast: () => ({ toast: jest.fn() }),
    };
});

jest.mock("next/navigation", () => ({
    usePathname: () => "/dashboard/support",
}));

const supportChat = {
    teamId: "team_support",
    loaderUrl: "https://embed.support.test/chat.js",
};

function renderPage(config: Record<string, unknown>) {
    return render(
        <ServerConfigContext.Provider value={config as any}>
            <Page />
        </ServerConfigContext.Provider>,
    );
}

type ChatWindow = { FrontLit?: { q?: unknown[][] } };

describe("dashboard support page", () => {
    beforeEach(() => {
        delete (window as unknown as ChatWindow).FrontLit;
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ token: "session-token" }),
        }) as unknown as typeof fetch;
    });

    it("offers the support chat instead of community channels on hosted schools", async () => {
        renderPage({ supportChat });

        expect(screen.getByText("Documentation")).toBeInTheDocument();
        expect(screen.getByText("Chat with us")).toBeInTheDocument();
        expect(screen.queryByText("Ask in Discord")).not.toBeInTheDocument();
        expect(screen.queryByText("Found a bug?")).not.toBeInTheDocument();
        expect(screen.queryByText("Priority Support")).not.toBeInTheDocument();

        fireEvent.click(screen.getByText("Start a chat"));

        await waitFor(() =>
            expect(
                (window as unknown as ChatWindow).FrontLit?.q,
            ).toContainEqual(["open", { token: "session-token" }]),
        );
        const body = JSON.parse(
            (global.fetch as jest.Mock).mock.calls[0][1].body,
        );
        expect(body.error).toBeUndefined();
    });

    it("keeps community channels and paid support on self-hosted setups", () => {
        renderPage({});

        expect(screen.getByText("Ask in Discord")).toBeInTheDocument();
        expect(screen.getByText("Found a bug?")).toBeInTheDocument();
        expect(screen.getByText("Priority Support")).toBeInTheDocument();
        expect(screen.queryByText("Chat with us")).not.toBeInTheDocument();
    });
});
