import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseAdmin } from "@/lib/supabase"
import { isSameOrigin, readSession } from "@/lib/video-upload"
import { settleUploads } from "@/lib/video-upload-store"

// POST /api/video-upload/session — is this browser signed in to the upload page?
//
// With { settle: true } it also brings the signed-in phone's unfinished uploads
// up to date with Drive. The page sends that only when nothing is uploading in
// this browser, because asking Drive about an upload that is still being sent
// is not something to do casually.

export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 })

  const session = readSession(request)
  const body = (await request.json().catch(() => ({}))) as { settle?: boolean }
  if (session && body.settle === true) {
    const supabase = getSupabaseAdmin()
    if (supabase) await settleUploads(supabase, session.phone)
  }

  return NextResponse.json({ signedIn: Boolean(session) }, { headers: { "Cache-Control": "no-store" } })
}
