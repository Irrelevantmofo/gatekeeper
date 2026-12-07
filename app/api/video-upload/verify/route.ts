import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseAdmin } from "@/lib/supabase"
import { checkStoredCode, getBypassCode, normalizeUsPhone } from "@/lib/otp"
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SEC,
  createSessionToken,
  isAllowedPhone,
  isSameOrigin,
  isUploadOtpBypass,
} from "@/lib/video-upload"

// POST /api/video-upload/verify — check the texted code and, if right, remember
// this browser with a signed, HTTP-only cookie.

export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 })

  const supabase = getSupabaseAdmin()
  if (!supabase) {
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
  }

  let body: { phone?: string; code?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 400 })
  }

  const phone = normalizeUsPhone(body.phone ?? "")
  const code = (body.code ?? "").replace(/\D/g, "")
  if (!phone || !isAllowedPhone(phone)) {
    return NextResponse.json({ error: "That phone number is not set up for this page." }, { status: 403 })
  }
  if (!code) return NextResponse.json({ error: "Please type the code we texted you." }, { status: 400 })

  if (isUploadOtpBypass()) {
    if (code !== getBypassCode()) {
      return NextResponse.json({ error: "That code is not right. Please check the text and try again." }, { status: 400 })
    }
  } else {
    const result = await checkStoredCode(supabase, phone, code)
    if (result === "expired") {
      return NextResponse.json({ error: "That code is too old. Press the button below to get a new one." }, { status: 400 })
    }
    if (result === "too_many") {
      return NextResponse.json({ error: "Too many wrong tries. Press the button below to get a new code." }, { status: 429 })
    }
    if (result !== "ok") {
      return NextResponse.json({ error: "That code is not right. Please check the text and try again." }, { status: 400 })
    }
  }

  const token = createSessionToken(phone)
  if (!token) {
    console.log("[video-upload] cannot create a session: OTP_TOKEN_SECRET is not set.")
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
  }

  // The page is shown inside an iframe on the WordPress site, a different site
  // from this one, so the browser treats this cookie as third-party. SameSite=None
  // lets it be sent from the iframe at all; Partitioned keeps it in a jar that
  // only exists for "this app embedded in that site", which is what browsers that
  // block third-party cookies still allow. Cross-site requests are stopped by the
  // Origin check in every route, not by SameSite. (Plain http://localhost cannot
  // set Secure cookies, hence Lax in development.)
  const production = process.env.NODE_ENV === "production"
  const response = NextResponse.json({ status: "verified" })
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: production,
    sameSite: production ? "none" : "lax",
    partitioned: production,
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  })
  return response
}
