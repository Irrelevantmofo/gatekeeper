import crypto from "node:crypto"
import type { NextRequest } from "next/server"
import { isOtpBypass, normalizeUsPhone } from "@/lib/otp"

// ─────────────────────────────────────────────────────────────────────────────
// Private video upload page (/upload) — docs/video-upload.md.
//
// A short list of phone numbers may sign in with a texted code. A signed-in
// browser asks this server for a Google Drive resumable-upload link and then
// sends the video STRAIGHT to Google in chunks. The video never passes through
// Vercel (4.5 MB body limit) or Supabase.
//
// Nothing here is imported by the Business Analyzer or Credit Analyzer routes.
// ─────────────────────────────────────────────────────────────────────────────

// ── Who may upload ───────────────────────────────────────────────────────────
// UPLOAD_ALLOWED_PHONES: comma-separated US numbers. Empty = nobody can sign in.
export function allowedPhones(): string[] {
  return (process.env.UPLOAD_ALLOWED_PHONES ?? "")
    .split(",")
    .map((p) => normalizeUsPhone(p))
    .filter((p): p is string => Boolean(p))
}

export const isAllowedPhone = (phone: string) => allowedPhones().includes(phone)

// The fixed dev code is honoured only outside production builds. OTP_BYPASS has
// been left on in deployed environments before; here that would let anyone who
// knows an allowed phone number sign in with 000000.
export const isUploadOtpBypass = () => isOtpBypass() && process.env.NODE_ENV !== "production"

// ── Same-origin check ────────────────────────────────────────────────────────
// Every upload route is called only by the /upload page on this same host. A
// browser always sends Origin on a POST, so a POST whose Origin is another
// site (or missing) is not our page.
export function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin")
  const host = request.headers.get("host")
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

// ── Session cookie: HMAC-signed { phone, exp, v } ────────────────────────────
// Stateless, but checked against the allowlist on every request, so removing a
// number from UPLOAD_ALLOWED_PHONES signs that person out. Changing
// UPLOAD_SESSION_VERSION signs everyone out.
export const SESSION_COOKIE = "vu_session"
export const SESSION_MAX_AGE_SEC = 90 * 24 * 60 * 60

// Namespaced so a credit-analyzer verificationToken, signed with the same
// secret, can never be replayed as an upload session.
const SIGNING_CONTEXT = "video-upload-session."
const sessionVersion = () => process.env.UPLOAD_SESSION_VERSION || "1"

function sign(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(SIGNING_CONTEXT + payload).digest("base64url")
}

// null when OTP_TOKEN_SECRET is unset: without it sessions cannot be trusted,
// so sign-in is refused rather than falling back to something weaker.
export function createSessionToken(phone: string): string | null {
  const secret = process.env.OTP_TOKEN_SECRET
  if (!secret) return null
  const payload = Buffer.from(
    JSON.stringify({ phone, exp: Date.now() + SESSION_MAX_AGE_SEC * 1000, v: sessionVersion() }),
  ).toString("base64url")
  return `${payload}.${sign(payload, secret)}`
}

export function readSession(request: NextRequest): { phone: string } | null {
  const secret = process.env.OTP_TOKEN_SECRET
  const token = request.cookies.get(SESSION_COOKIE)?.value
  if (!secret || !token) return null
  const [payload, sig] = token.split(".")
  if (!payload || !sig) return null
  const a = Buffer.from(sig)
  const b = Buffer.from(sign(payload, secret))
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const { phone, exp, v } = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
      phone: string
      exp: number
      v: string
    }
    if (typeof exp !== "number" || Date.now() >= exp) return null
    if (v !== sessionVersion()) return null
    if (!isAllowedPhone(phone)) return null
    return { phone }
  } catch {
    return null
  }
}

// ── File rules ───────────────────────────────────────────────────────────────
const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "3gp", "3g2", "webm", "mkv", "avi", "mts", "hevc"]

export function maxFileBytes(): number {
  const gb = Number.parseFloat(process.env.UPLOAD_MAX_FILE_GB || "20")
  return (Number.isFinite(gb) && gb > 0 ? gb : 20) * 1024 ** 3
}

export function uploadsPerDay(): number {
  const n = Number.parseInt(process.env.UPLOAD_MAX_FILES_PER_DAY || "100", 10)
  return Number.isFinite(n) && n > 0 ? n : 100
}

// Some Android file pickers report an empty type, so the extension is accepted
// as well. This is a courtesy check for an honest user picking the wrong file;
// the real protection is that only signed-in phones reach this code.
export function isVideoFile(name: string, mimeType: string): boolean {
  if (mimeType.startsWith("video/")) return true
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  return VIDEO_EXTENSIONS.includes(ext)
}

// "2026-12-07 IMG_1234.mp4" — dated so the Drive folder sorts by upload day.
export function driveFileName(originalName: string): string {
  const clean = originalName
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180)
  return `${new Date().toISOString().slice(0, 10)} ${clean || "video"}`
}

// ── Google Drive (service account, no SDK) ───────────────────────────────────
// The service account must be a Contributor (or higher) on a SHARED DRIVE that
// contains UPLOAD_DRIVE_FOLDER_ID. A service account cannot own files in an
// ordinary My Drive folder: it has no storage quota and Drive answers 403.
export interface DriveConfig {
  clientEmail: string
  privateKey: string
  folderId: string
}

export function getDriveConfig(): DriveConfig | null {
  const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
  // Vercel stores the key on one line with literal \n sequences.
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, "\n")
  // Accept the folder's whole address as well as the bare ID: pasting the link
  // from the browser is the natural mistake, and Drive answers it with a 404.
  const rawFolder = process.env.UPLOAD_DRIVE_FOLDER_ID?.trim()
  const folderId = rawFolder?.match(/\/folders\/([\w-]+)/)?.[1] ?? rawFolder
  if (!clientEmail || !privateKey || !folderId) return null
  return { clientEmail, privateKey, folderId }
}

let cachedToken: { value: string; expiresAt: number } | null = null

async function getAccessToken(config: DriveConfig): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) return cachedToken.value

  const now = Math.floor(Date.now() / 1000)
  const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url")
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: config.clientEmail,
    scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })}`
  const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(config.privateKey, "base64url")

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
    cache: "no-store",
  })
  if (!res.ok) throw new Error(`Google token request failed (${res.status}): ${(await res.text()).slice(0, 300)}`)
  const data = (await res.json()) as { access_token: string; expires_in: number }
  cachedToken = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 }
  return data.access_token
}

// Open a resumable upload session and return its link. The browser PUTs the
// file to that link directly. `origin` is passed on so Google answers the
// browser's cross-origin requests to the link.
export async function createDriveUploadSession(
  config: DriveConfig,
  file: { name: string; mimeType: string; size: number },
  origin: string,
): Promise<string> {
  const token = await getAccessToken(config)
  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": file.mimeType || "application/octet-stream",
        "X-Upload-Content-Length": String(file.size),
        Origin: origin,
      },
      body: JSON.stringify({ name: file.name, parents: [config.folderId] }),
      cache: "no-store",
    },
  )
  const sessionUri = res.headers.get("location")
  if (!res.ok || !sessionUri) {
    throw new Error(`Drive upload session failed (${res.status}): ${(await res.text()).slice(0, 300)}`)
  }
  return sessionUri
}

export type DriveUploadState =
  | { state: "active"; offset: number }
  | { state: "complete"; fileId: string }
  | { state: "gone" }

// Ask Drive how much of an upload it has. The session link is its own
// credential, so no access token is needed.
export async function getDriveUploadState(sessionUri: string, size: number): Promise<DriveUploadState> {
  const res = await fetch(sessionUri, {
    method: "PUT",
    headers: { "Content-Range": `bytes */${size}`, "Content-Length": "0" },
    // 308 is Drive's "resume incomplete", not a redirect to follow.
    redirect: "manual",
    cache: "no-store",
  })
  if (res.status === 308) {
    const match = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "")
    return { state: "active", offset: match ? Number.parseInt(match[1], 10) + 1 : 0 }
  }
  if (res.status === 200 || res.status === 201) {
    const file = (await res.json()) as { id?: string }
    if (file.id) return { state: "complete", fileId: file.id }
  }
  if (res.status === 404 || res.status === 410) return { state: "gone" }
  throw new Error(`Drive upload status check failed (${res.status})`)
}

export const driveFileUrl = (fileId: string) => `https://drive.google.com/file/d/${fileId}/view`

// ── Team notification (n8n) ──────────────────────────────────────────────────
// Best-effort: a failed notification must never make a finished upload look
// failed to the person uploading.
export async function notifyUploadComplete(upload: {
  fileName: string
  driveName: string
  sizeBytes: number
  driveFileId: string
  phone: string
}): Promise<void> {
  const url = process.env.UPLOAD_NOTIFY_WEBHOOK_URL
  if (!url) return
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.UPLOAD_NOTIFY_SECRET ? { "x-upload-secret": process.env.UPLOAD_NOTIFY_SECRET } : {}),
      },
      body: JSON.stringify({
        event: "video_uploaded",
        fileName: upload.fileName,
        driveName: upload.driveName,
        sizeBytes: upload.sizeBytes,
        driveFileId: upload.driveFileId,
        driveUrl: driveFileUrl(upload.driveFileId),
        uploadedByPhoneEnding: upload.phone.slice(-4),
        completedAt: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    })
  } catch (err) {
    console.log("[video-upload] notify webhook failed (continuing):", err instanceof Error ? err.message : err)
  }
}
