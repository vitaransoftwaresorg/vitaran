import { NextResponse } from "next/server";
import { ApiError } from "@/services/api-client";
import { fetchClassOmrPdfManifest } from "@/services/scans";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    const manifest = await fetchClassOmrPdfManifest(
      "teacher",
      {
        schoolId: query.get("school") ?? "",
        testNumber: Number(query.get("test")),
        classLevel: Number(query.get("class")),
        program: query.get("program") || undefined,
      },
      query.get("kind") ?? "preview",
    );
    return NextResponse.json(manifest, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    const message =
      error instanceof ApiError
        ? error.message
        : "No OMR sheets saved for this class yet";
    return NextResponse.json(
      { message },
      { status: status === 401 ? 401 : status === 404 ? 404 : 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
