import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseAdmin } from "@/lib/supabase"
import { dayStamp, otpRateLimitOk } from "@/lib/otp"
import {
  createDriveUploadSession,
  driveFileName,
  getDriveConfig,
  isSameOrigin,
  isVideoFile,
  maxFileBytes,
  readSession,
  uploadsPerDay,
} from "@/lib/video-upload"
import { findUpload, refreshUpload } from "@/lib/video-upload-store"

// POST /api/video-upload/start — a signed-in browser asks for a Google Drive
// upload link for ONE video. Returns { uploadId, sessionUri, offset }; the
// browser then sends the file straight to Google.
//
// If the browser passes the `resumeId` of an upload it started earlier for the
// same file, and Drive still has that session, the same link and the byte
// Drive has reached come back instead, so the upload continues.

export const runtime = "nodejs"

// Google keeps a resumable session for a week; stop offering it a day early.
const RESUME_WINDOW_MS = 6 * 24 * 60 * 60 * 1000

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 })

  const session = readSession(request)
  if (!session) return NextResponse.json({ error: "Please sign in again.", signedOut: true }, { status: 401 })

  const supabase = getSupabaseAdmin()
  const drive = getDriveConfig()
  if (!supabase || !drive) {
    console.log("[video-upload] start unavailable: Supabase or Google Drive is not configured.")
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
  }

  let body: { name?: string; size?: number; type?: string; resumeId?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 400 })
  }

  const name = typeof body.name === "string" ? body.name.slice(0, 255) : ""
  const size = typeof body.size === "number" && Number.isSafeInteger(body.size) ? body.size : 0
  const type = typeof body.type === "string" ? body.type.slice(0, 100) : ""

  if (!name || size <= 0) {
    return NextResponse.json({ error: "That file looks empty. Please choose a different one." }, { status: 400 })
  }
  if (!isVideoFile(name, type)) {
    return NextResponse.json({ error: "That is not a video. Please choose a video." }, { status: 400 })
  }
  if (size > maxFileBytes()) {
    return NextResponse.json({ error: "That video is too large to upload here. Please tell Joshua." }, { status: 400 })
  }

  try {
    // Continue an earlier upload of the same file where Drive left off.
    if (body.resumeId) {
      const earlier = await findUpload(supabase, body.resumeId, session.phone)
      const fresh = earlier && Date.now() - new Date(earlier.created_at).getTime() < RESUME_WINDOW_MS
      if (earlier && fresh && earlier.file_name === name && Number(earlier.size_bytes) === size) {
        const progress = await refreshUpload(supabase, earlier)
        if (progress.done) return NextResponse.json({ uploadId: earlier.id, done: true })
        if ("offset" in progress) {
          return NextResponse.json({ uploadId: earlier.id, sessionUri: earlier.session_uri, offset: progress.offset })
        }
        // Drive dropped the session: fall through and start again.
      }
    }

    if (!(await otpRateLimitOk(supabase, [{ key: `vu:start:${session.phone}:${dayStamp()}`, limit: uploadsPerDay() }]))) {
      return NextResponse.json({ error: "That is the limit for today. Please upload the rest tomorrow." }, { status: 429 })
    }

    const driveName = driveFileName(name)
    const sessionUri = await createDriveUploadSession(
      drive,
      { name: driveName, mimeType: type, size },
      request.headers.get("origin") ?? "",
    )

    const { data, error } = await supabase
      .from("video_uploads")
      .insert({
        phone: session.phone,
        file_name: name,
        drive_name: driveName,
        size_bytes: size,
        mime_type: type || null,
        session_uri: sessionUri,
      })
      .select("id")
      .single()
    if (error || !data) throw new Error(`video_uploads insert failed: ${error?.message}`)

    return NextResponse.json({ uploadId: data.id, sessionUri, offset: 0 })
  } catch (err) {
    console.log("[video-upload] start failed:", err instanceof Error ? err.message : err)
    return NextResponse.json({ error: "We could not start the upload. Please try again in a minute." }, { status: 502 })
  }
}
