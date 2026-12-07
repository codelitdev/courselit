/**
 * @jest-environment node
 */

import { NextRequest } from "next/server";
import { Writable } from "node:stream";
import DomainModel from "@models/Domain";
import DownloadLinkModel from "@models/DownloadLink";
import CourseModel from "@models/Course";
import LessonModel from "@models/Lesson";
import { getMedia } from "@/graphql/media/logic";

jest.mock("@models/Domain");
jest.mock("@models/DownloadLink");
jest.mock("@models/Course");
jest.mock("@models/Lesson");
jest.mock("@models/User");
jest.mock("@/graphql/media/logic", () => ({ getMedia: jest.fn() }));
jest.mock("@/lib/record-activity", () => ({ recordActivity: jest.fn() }));
jest.mock("@/services/logger", () => ({ error: jest.fn() }));

const mockCreateWriteStream = jest.fn();
jest.mock("fs", () => ({
    createReadStream: jest.fn(),
    createWriteStream: (...args: any[]) => mockCreateWriteStream(...args),
    existsSync: jest.fn(() => true),
    mkdirSync: jest.fn(),
    rmSync: jest.fn(),
    unlinkSync: jest.fn(),
}));

let archiveOutput: Writable | undefined;
jest.mock("archiver", () => () => ({
    on: jest.fn(),
    abort: jest.fn(),
    directory: jest.fn(),
    pipe: (output: Writable) => {
        archiveOutput = output;
        return output;
    },
    finalize: () => archiveOutput!.destroy(new Error("EACCES")),
}));

function failingWritable(message: string) {
    return new Writable({
        write(_chunk, _enc, cb) {
            cb(new Error(message));
        },
    });
}

function request() {
    return {
        headers: { get: jest.fn(() => "school") },
    } as unknown as NextRequest;
}

async function callGet() {
    const { GET } = await import("../route");
    return GET(request(), {
        params: Promise.resolve({ token: "t".repeat(20) }),
    });
}

describe("GET /api/download/[token]", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (DomainModel.findOne as jest.Mock).mockResolvedValue({
            _id: "d1",
            name: "school",
        });
        (DownloadLinkModel.findOne as jest.Mock).mockResolvedValue({
            courseId: "c1",
            expiresAt: new Date(Date.now() + 60_000),
        });
        (CourseModel.findOne as jest.Mock).mockResolvedValue({
            courseId: "c1",
            title: "Course",
        });
        (LessonModel.find as jest.Mock).mockResolvedValue([{ media: {} }]);
    });

    it("returns 500 when the archive file cannot be written", async () => {
        (getMedia as jest.Mock).mockResolvedValue(null);
        mockCreateWriteStream.mockImplementation(() =>
            failingWritable("EACCES"),
        );

        const res = await callGet();

        expect(res.status).toBe(500);
    });

    it("skips a file whose local copy cannot be written instead of hanging", async () => {
        (getMedia as jest.Mock).mockResolvedValue({
            mediaId: "m1",
            originalFileName: "a.pdf",
            file: "https://cdn.example.com/a.pdf",
        });
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            body: {},
            blob: async () => new Blob(["hello"]),
        }) as any;
        // first stream is the lesson file, second is the archive
        mockCreateWriteStream
            .mockImplementationOnce(() => failingWritable("ENOSPC"))
            .mockImplementationOnce(() => failingWritable("EACCES"));
        const logged = jest.spyOn(console, "error").mockImplementation();

        const res = await callGet();

        expect(logged).toHaveBeenCalledWith("ENOSPC");
        expect(res.status).toBe(500);
    });
});
