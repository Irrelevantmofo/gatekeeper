import { type NextRequest, NextResponse } from "next/server"
import { isSameOrigin, readSession } from "@/lib/video-upload"

// POST /api/video-upload/session — is this browser signed in to the upload page?

export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 })
  return NextResponse.json({ signedIn: Boolean(readSession(request)) }, { headers: { "Cache-Control": "no-store" } })
}
