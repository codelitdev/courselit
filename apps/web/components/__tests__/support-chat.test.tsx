import React from "react";
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/react";
import { SupportChat, useSupportErrorToasts } from "../support-chat";

type TestToast = {
    title?: React.ReactNode;
    description?: React.ReactNode;
    variant?: string;
    action?: React.ReactNode;
};

// A stand-in for the library's toast store and Toaster: the real Toaster
// applies `mapToast` to each toast before rendering it, as this one does.
let mockToasts: TestToast[] = [];
let mockRerender: () => void = () => {};
jest.mock("@courselit/components-library", () => ({
    useToast: () => ({
        toast: (item: TestToast) => {
            mockToasts = [item];
            mockRerender();
        },
    }),
    ToastAction: ({
        children,
        onClick,
    }: {
        children: React.ReactNode;
        onClick: () => void;
    }) => <button onClick={onClick}>{children}</button>,
}));

function Toaster({ mapToast }: { mapToast?: (t: TestToast) => TestToast }) {
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
        mockRerender = () => setTick((n) => n + 1);
    }, []);
    return (
        <>
            {mockToasts.map((item, index) => {
                const shown = mapToast ? mapToast(item) : item;
                return (
                    <div key={index}>
                        <p>{shown.title}</p>
                        <p>{shown.description}</p>
                        {shown.action}
                    </div>
                );
            })}
        </>
    );
}

let mockPathname = "/dashboard/products";
jest.mock("next/navigation", () => ({
    usePathname: () => mockPathname,
}));

const config = {
    teamId: "team_support",
    loaderUrl: "https://embed.support.test/chat.js",
};

function showToast(item: TestToast) {
    mockToasts = [item];
    mockRerender();
}

function Harness({ enabled = true }: { enabled?: boolean }) {
    const mapToast = useSupportErrorToasts(enabled ? config : undefined);
    return (
        <>
            <Toaster mapToast={mapToast} />
            <SupportChat config={enabled ? config : undefined} />
        </>
    );
}

type ChatWindow = { FrontLit?: { q?: unknown[][] } };

describe("support chat on the dashboard", () => {
    beforeEach(() => {
        mockPathname = "/dashboard/products";
        mockToasts = [];
        delete (window as unknown as ChatWindow).FrontLit;
        document
            .querySelectorAll("script[data-support-chat]")
            .forEach((script) => script.remove());
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ token: "session-token" }),
        }) as unknown as typeof fetch;
    });

    it("replaces the raw error with a contact support prompt", async () => {
        render(<Harness />);
        act(() => {
            showToast({
                title: "Upload Failed",
                description: "TUS: unexpected response 413",
                variant: "destructive",
            });
        });

        expect(screen.getByText("Something went wrong")).toBeInTheDocument();
        expect(
            screen.getByText("We've encountered an error while doing that."),
        ).toBeInTheDocument();
        expect(
            screen.queryByText("TUS: unexpected response 413"),
        ).not.toBeInTheDocument();

        fireEvent.click(screen.getByText("Contact support"));

        await waitFor(() =>
            expect(global.fetch).toHaveBeenCalledWith(
                "/api/support/session",
                expect.objectContaining({ method: "POST" }),
            ),
        );
        const body = JSON.parse(
            (global.fetch as jest.Mock).mock.calls[0][1].body,
        );
        expect(body.error).toEqual({
            title: "Upload Failed",
            message: "TUS: unexpected response 413",
        });
        await waitFor(() =>
            expect(
                (window as unknown as ChatWindow).FrontLit?.q,
            ).toContainEqual(["open", { token: "session-token" }]),
        );
    });

    it("loads the chat without a launcher on dashboard pages", () => {
        render(<Harness />);

        const script = document.querySelector("script[data-support-chat]");
        expect(script?.getAttribute("src")).toBe(config.loaderUrl);
        expect((window as unknown as ChatWindow).FrontLit?.q).toContainEqual([
            "init",
            { teamId: "team_support", launcher: false },
        ]);
    });

    it("leaves error toasts alone outside the dashboard", () => {
        mockPathname = "/courses";
        render(<Harness />);
        act(() => {
            showToast({
                title: "Error",
                description: "Raw error",
                variant: "destructive",
            });
        });

        expect(screen.getByText("Raw error")).toBeInTheDocument();
        expect(screen.queryByText("Contact support")).not.toBeInTheDocument();
        expect(document.querySelector("script[data-support-chat]")).toBeNull();
    });

    it("leaves error toasts alone when support isn't configured", () => {
        render(<Harness enabled={false} />);
        act(() => {
            showToast({
                title: "Error",
                description: "Raw error",
                variant: "destructive",
            });
        });

        expect(screen.getByText("Raw error")).toBeInTheDocument();
        expect(screen.queryByText("Contact support")).not.toBeInTheDocument();
        expect(document.querySelector("script[data-support-chat]")).toBeNull();
    });
});
