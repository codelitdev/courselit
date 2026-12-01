"use client";

import DashboardContent from "@components/admin/dashboard-content";
import { UIConstants } from "@courselit/common-models";
import {
    Button2,
    Card,
    CardContent,
    CardFooter,
    CardHeader,
    CardTitle,
} from "@courselit/components-library";
import { ServerConfigContext } from "@components/contexts";
import { useContactSupport } from "@components/support-chat";
import {
    HEADER_HELP,
    SUPPORT_CHAT_CARD_BUTTON,
    SUPPORT_CHAT_CARD_DESCRIPTION,
    SUPPORT_CHAT_CARD_TITLE,
    SUPPORT_COMMUNITY_CARD_BUTTON,
    SUPPORT_COMMUNITY_CARD_DESCRIPTION,
    SUPPORT_COMMUNITY_CARD_TITLE,
} from "@ui-config/strings";
import { useContext } from "react";
const { permissions } = UIConstants;

const breadcrumbs = [{ label: HEADER_HELP, href: "#" }];

export default function Page() {
    // Hosted schools get the support chat plus the community; self-hosted
    // ones keep the community channels and paid support.
    const { supportChat } = useContext(ServerConfigContext);
    const contactSupport = useContactSupport();

    return (
        <DashboardContent
            breadcrumbs={breadcrumbs}
            permissions={[
                permissions.manageAnyCourse,
                permissions.manageCourse,
                permissions.manageUsers,
                permissions.manageSite,
                permissions.manageCommunity,
                permissions.manageSettings,
            ]}
        >
            <div className="flex justify-between items-center mb-8">
                <h1 className="text-4xl font-semibold mb-4">{HEADER_HELP}</h1>
            </div>
            <p className="mb-8 text-slate-600">
                If you need a helping hand, we are out there for you.
            </p>
            <div className="flex flex-col lg:!flex-row gap-4 mb-16">
                <Card className="flex flex-col lg:!flex-1">
                    <CardHeader>
                        <CardTitle>Documentation</CardTitle>
                    </CardHeader>
                    <CardContent className="flex-1">
                        <p className="mb-4">
                            Our documentation contains tutorials on how to do
                            everything in CourseLit.
                        </p>
                    </CardContent>
                    <CardFooter>
                        <a href="https://docs.courselit.app" target="_blank">
                            <Button2 variant="secondary">
                                See documentation
                            </Button2>
                        </a>
                    </CardFooter>
                </Card>
                {supportChat ? (
                    <>
                        <Card className="flex flex-col lg:!flex-1">
                            <CardHeader>
                                <CardTitle>{SUPPORT_CHAT_CARD_TITLE}</CardTitle>
                            </CardHeader>
                            <CardContent className="flex-1">
                                <p className="mb-4">
                                    {SUPPORT_CHAT_CARD_DESCRIPTION}
                                </p>
                            </CardContent>
                            <CardFooter>
                                <Button2
                                    variant="secondary"
                                    onClick={() => void contactSupport()}
                                >
                                    {SUPPORT_CHAT_CARD_BUTTON}
                                </Button2>
                            </CardFooter>
                        </Card>
                        <Card className="flex flex-col lg:!flex-1">
                            <CardHeader>
                                <CardTitle>
                                    {SUPPORT_COMMUNITY_CARD_TITLE}
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="flex-1">
                                <p className="mb-4">
                                    {SUPPORT_COMMUNITY_CARD_DESCRIPTION}
                                </p>
                            </CardContent>
                            <CardFooter>
                                <a
                                    href="https://discord.com/invite/GR4bQsN"
                                    target="_blank"
                                >
                                    <Button2 variant="secondary">
                                        {SUPPORT_COMMUNITY_CARD_BUTTON}
                                    </Button2>
                                </a>
                            </CardFooter>
                        </Card>
                    </>
                ) : (
                    <>
                        <Card className="flex flex-col lg:!flex-1">
                            <CardHeader>
                                <CardTitle>Ask in Discord</CardTitle>
                            </CardHeader>
                            <CardContent className="flex-1">
                                <p className="mb-4">
                                    Come ask your questions directly from the
                                    team. We are quite active there.
                                </p>
                            </CardContent>
                            <CardFooter>
                                <a
                                    href="https://discord.com/invite/GR4bQsN"
                                    target="_blank"
                                >
                                    <Button2 variant="secondary">
                                        Open Discord
                                    </Button2>
                                </a>
                            </CardFooter>
                        </Card>
                        <Card className="flex flex-col lg:!flex-1">
                            <CardHeader>
                                <CardTitle>Found a bug?</CardTitle>
                            </CardHeader>
                            <CardContent className="flex-1">
                                <p className="mb-4">
                                    We encourage you to raise an issue so that
                                    we can make the product better for everyone.
                                </p>
                            </CardContent>
                            <CardFooter>
                                <a
                                    href="https://discord.com/channels/727630561895514212/1244954638747303946"
                                    target="_blank"
                                >
                                    <Button2 variant="secondary">
                                        Post an issue
                                    </Button2>
                                </a>
                            </CardFooter>
                        </Card>
                    </>
                )}
            </div>
            {!supportChat && (
                <div>
                    <h2 className="font-semibold text-2xl mb-4">
                        Priority Support
                    </h2>
                    <p>
                        In case you need to get in touch with the team to get
                        help faster, we offer <strong>paid</strong> support.
                        Please reach out to us on{" "}
                        <a
                            href="mailto:support@courselit.app"
                            className="underline"
                        >
                            CourseLit Support
                        </a>{" "}
                        with your requirements .
                    </p>
                </div>
            )}
        </DashboardContent>
    );
}
