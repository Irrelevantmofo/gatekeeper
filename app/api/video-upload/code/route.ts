import { type NextRequest, NextResponse } from "next/server"
import { getGHLConfig, normalizePhone, upsertContact } from "@/lib/ghl"
import { getSupabaseAdmin } from "@/lib/supabase"
import { parseClientIp } from "@/lib/credit"
import { createAndStoreCode, dayStamp, normalizeUsPhone, otpRateLimitOk, sendGhlSms } from "@/lib/otp"
import { isAllowedPhone, isSameOrigin, isUploadOtpBypass } from "@/lib/video-upload"

// POST /api/video-upload/code — text a sign-in code to a phone on the upload
// allowlist. Reuses the credit analyzer's code store and GHL SMS send.

export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 })

  const supabase = getSupabaseAdmin()
  if (!supabase || !process.env.OTP_TOKEN_SECRET) {
    console.log("[video-upload] sign-in unavailable: Supabase or OTP_TOKEN_SECRET is not configured.")
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
  }

  let body: { phone?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 400 })
  }

  const phone = normalizeUsPhone(body.phone ?? "")
  if (!phone) {
    return NextResponse.json({ error: "Please type your 10-digit cell phone number." }, { status: 400 })
  }

  // Per-IP cap first, so guessing which numbers are allowed is slow.
  const ip = parseClientIp(request) ?? "unknown"
  const day = dayStamp()
  if (!(await otpRateLimitOk(supabase, [{ key: `vu:code:ip:${ip}:${day}`, limit: 15 }]))) {
    return NextResponse.json({ error: "Too many tries today. Please try again tomorrow, or call Joshua." }, { status: 429 })
  }

  // Said plainly rather than pretending a code was sent: a mistyped digit would
  // otherwise leave the person waiting for a text that is never coming.
  if (!isAllowedPhone(phone)) {
    return NextResponse.json(
      { error: "That phone number is not set up for this page. Please check the number and try again." },
      { status: 403 },
    )
  }

  if (isUploadOtpBypass()) return NextResponse.json({ status: "sent", bypass: true })

  if (!(await otpRateLimitOk(supabase, [{ key: `vu:code:phone:${phone}:${day}`, limit: 6 }]))) {
    return NextResponse.json({ error: "Too many codes sent today. Please try again tomorrow, or call Joshua." }, { status: 429 })
  }

  const ghl = getGHLConfig()
  if (!ghl) {
    console.log("[video-upload] sign-in unavailable: GHL is not configured.")
    return NextResponse.json({ error: "This page is not set up yet. Please tell Joshua." }, { status: 500 })
  }

  try {
    // GHL addresses an SMS by contact id, so the phone needs a contact.
    const contact = await upsertContact({ phone: normalizePhone(phone), source: "Video Upload Page" }, ghl.token, ghl.locationId)
    const code = await createAndStoreCode(supabase, phone, contact.id, parseClientIp(request))
    // The last line is the WebOTP format: Android Chrome offers to fill the code in.
    const host = request.headers.get("host") ?? ""
    const sent = await sendGhlSms(contact.id, `Your video upload code is ${code}.\n\n@${host} #${code}`, ghl.token)
    if (!sent.ok) {
      console.log("[video-upload] code SMS failed:", sent.error)
      return NextResponse.json({ error: "We could not text your code. Please try again in a minute." }, { status: 502 })
    }
  } catch (err) {
    console.log("[video-upload] code send failed:", err instanceof Error ? err.message : err)
    return NextResponse.json({ error: "We could not text your code. Please try again in a minute." }, { status: 502 })
  }

  return NextResponse.json({ status: "sent" })
}
