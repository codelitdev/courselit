import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import User from "@models/User";
import DomainModel, { Domain } from "@models/Domain";
import { error as logError } from "@/services/logger";
import { getBackendAddress } from "@/app/actions";
import { getSupportApiUrl, isSupportChatEnabled } from "@/lib/support-chat";

const MAX_TEXT = 2000;

const requestSchema = z.object({
    page: z.string().max(MAX_TEXT),
    error: z
        .object({
            title: z.string().max(MAX_TEXT).optional(),
            message: z.string().max(MAX_TEXT).optional(),
        })
        .optional(),
});

/**
 * Starts an in-app support session for the signed-in user and returns the
 * token the support chat opens with. Identity and school come from the
 * server; the browser only sends the page and the error it saw.
 */
export async function POST(req: NextRequest) {
    if (!isSupportChatEnabled()) {
        return Response.json({}, { status: 404 });
    }

    const parsed = requestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
        return Response.json({ message: "Invalid request" }, { status: 400 });
    }

    const domain = await DomainModel.findOne<Domain>({
        name: req.headers.get("domain"),
    });
    if (!domain) {
        return Response.json({ message: "Domain not found" }, { status: 404 });
    }

    const session = await auth.api.getSession({ headers: req.headers });
    const user = session
        ? await User.findOne({
              email: session.user!.email,
              domain: domain._id,
              active: true,
          })
        : null;
    if (!user) {
        return Response.json({}, { status: 401 });
    }

    const { page, error } = parsed.data;
    const schoolUrl = await getBackendAddress(req.headers);

    try {
        const response = await fetch(`${getSupportApiUrl()}/support-sessions`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-frontlit-apikey": process.env.FRONTLIT_SUPPORT_API_KEY!,
            },
            body: JSON.stringify({
                contact: {
                    email: user.email,
                    name: user.name || undefined,
                    externalId: user.userId,
                },
                account: {
                    id: domain.name,
                    name: domain.settings?.title || domain.name,
                    url: schoolUrl,
                },
                context: {
                    page,
                    ...(error?.title ? { errorTitle: error.title } : {}),
                    ...(error?.message ? { error: error.message } : {}),
                    userAgent: req.headers.get("user-agent") || undefined,
                },
            }),
        });
        if (!response.ok) {
            throw new Error(
                `Support session request failed with ${response.status}`,
            );
        }
        const { token } = await response.json();
        return Response.json({ token });
    } catch (err: any) {
        logError(err.message, { stack: err.stack });
        return Response.json({}, { status: 502 });
    }
}
