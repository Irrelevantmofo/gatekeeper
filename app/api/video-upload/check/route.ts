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
  // The phone's worker reports here with the page closed. Read its note before
  // the sign-in check: "signed out" is itself one of the things worth knowing.
  const body = (await request.json().catch(() => ({}))) as { uploadId?: string; note?: string }
  if (typeof body.note === "string" && body.note) {
    const note = body.note.slice(0, 200).replace(/[^ -~]/g, " ")
    console.log("[video-upload] background:", note, session ? "signed-in" : "signed-out", String(body.uploadId).slice(0, 36))
  }
  if (!session) return NextResponse.json({ error: "Please sign in again.", signedOut: true }, { status: 401 })

  const supabase = getSupabaseAdmin()
  if (!supabase) {
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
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
