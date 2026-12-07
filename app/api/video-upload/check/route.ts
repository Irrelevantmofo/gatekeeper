import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseAdmin } from "@/lib/supabase"
import { isSameOrigin, readSession } from "@/lib/video-upload"
import { findUpload, refreshUpload } from "@/lib/video-upload-store"

// POST /api/video-upload/check — where does this upload stand?
//
// The browser calls this after a dropped connection (to learn which byte to
// continue from) and once at the end (to confirm Drive really has the whole
// file before telling the person it is done). The answer comes from Google,
// not from the browser's own count.
//
// Returns { done: true } | { done: false, offset } | { done: false, gone: true }.

export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 })

  const session = readSession(request)
  if (!session) return NextResponse.json({ error: "Please sign in again.", signedOut: true }, { status: 401 })

  const supabase = getSupabaseAdmin()
  if (!supabase) {
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
  }

  let body: { uploadId?: string; note?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 400 })
  }

  // How a background upload ended on the phone, for the logs. It happens out of
  // sight, so this line is the only record of why one fell back or failed.
  if (typeof body.note === "string" && body.note) {
    console.log("[video-upload] background:", body.note.slice(0, 200).replace(/[^ -~]/g, " "), body.uploadId)
  }

  const row = await findUpload(supabase, body.uploadId ?? "", session.phone)
  if (!row) return NextResponse.json({ done: false, gone: true })

  try {
    return NextResponse.json(await refreshUpload(supabase, row))
  } catch (err) {
    console.log("[video-upload] check failed:", err instanceof Error ? err.message : err)
    return NextResponse.json({ error: "We could not check the upload. Trying again." }, { status: 502 })
  }
}
