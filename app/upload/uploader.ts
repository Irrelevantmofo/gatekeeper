// Browser side of the video upload: ask our server for a Google Drive upload
// link, then send the file to Google in chunks, picking up where Drive left
// off whenever the connection drops. See docs/video-upload.md.

// Drive requires chunks in multiples of 256 KB. 8 MB keeps a dropped chunk
// cheap to resend on a phone connection.
const CHUNK_BYTES = 8 * 1024 * 1024
// A chunk that reports no progress for this long is treated as a dead connection.
const STALL_MS = 60_000
// Consecutive failures before giving up on one video (about half an hour offline).
const MAX_FAILURES = 60

/** The sign-in expired or was revoked. */
export class SignedOutError extends Error {}

/** The server refused this file; `message` is written for the person uploading. */
export class RejectedError extends Error {}

class SessionGoneError extends Error {}

export async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/video-upload/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (res.status === 401) throw new SignedOutError()
  if (res.status >= 400 && res.status < 500) throw new RejectedError(data.error || "Something went wrong. Please try again.")
  if (!res.ok) throw new Error(data.error || `Server error ${res.status}`)
  return data
}

export interface StartResponse {
  uploadId: string
  done?: boolean
  sessionUri?: string
  offset?: number
}

export interface CheckResponse {
  done: boolean
  gone?: boolean
}

// Which earlier upload belongs to this file, so choosing the same video again
// after closing the page continues instead of starting over.
const resumeKey = (file: File) => `vu:${file.name}:${file.size}:${file.lastModified}`

// localStorage throws in some private-browsing modes; resuming is a bonus, so
// its absence must not stop an upload.
const storage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value)
    } catch {}
  },
  remove(key: string) {
    try {
      window.localStorage.removeItem(key)
    } catch {}
  },
}

/**
 * Ask the server for an upload link for this file, continuing an earlier
 * upload of the same file when there is one. Used by the background path;
 * uploadVideo below does the same inside its retry loop.
 */
export async function beginUpload(file: File): Promise<StartResponse> {
  const key = resumeKey(file)
  const started = await post<StartResponse>("start", {
    name: file.name,
    size: file.size,
    type: file.type,
    resumeId: storage.get(key),
  })
  if (started.done) storage.remove(key)
  else storage.set(key, started.uploadId)
  return started
}

/** The upload of this file is finished; stop remembering it. */
export const forgetUpload = (file: File) => storage.remove(resumeKey(file))

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// PUT one chunk to Drive. XMLHttpRequest rather than fetch because it reports
// progress while sending. Resolves with the status and, when Drive reveals it,
// the next byte Drive wants.
function putChunk(
  sessionUri: string,
  file: File,
  start: number,
  end: number,
  onProgress: (sentBytes: number) => void,
): Promise<{ status: number; next: number | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    let stall: ReturnType<typeof setTimeout>
    const armStall = () => {
      clearTimeout(stall)
      stall = setTimeout(() => xhr.abort(), STALL_MS)
    }

    xhr.open("PUT", sessionUri)
    xhr.setRequestHeader("Content-Range", `bytes ${start}-${end - 1}/${file.size}`)
    xhr.upload.onprogress = (event) => {
      armStall()
      onProgress(start + event.loaded)
    }
    xhr.onload = () => {
      clearTimeout(stall)
      const match = /bytes=0-(\d+)/.exec(xhr.getResponseHeader("Range") ?? "")
      resolve({ status: xhr.status, next: match ? Number.parseInt(match[1], 10) + 1 : null })
    }
    const fail = () => {
      clearTimeout(stall)
      reject(new Error("Connection lost"))
    }
    xhr.onerror = fail
    xhr.onabort = fail
    armStall()
    xhr.send(file.slice(start, end))
  })
}

/**
 * Upload one video and return once Google Drive confirms it has the whole file.
 *
 * Any failure short of a refusal is retried: after a pause, the server is asked
 * for the link again and reports the byte Drive has reached, so the upload
 * continues from there rather than from zero.
 */
export async function uploadVideo(
  file: File,
  callbacks: { onProgress: (sentBytes: number) => void; onWaiting: (waiting: boolean) => void },
): Promise<void> {
  const key = resumeKey(file)
  let resumeId = storage.get(key)
  let failures = 0

  for (;;) {
    try {
      const started = await post<StartResponse>("start", {
        name: file.name,
        size: file.size,
        type: file.type,
        resumeId,
      })
      if (started.done) break
      if (!started.sessionUri) throw new Error("No upload link")

      resumeId = started.uploadId
      storage.set(key, started.uploadId)

      let offset = started.offset ?? 0
      callbacks.onProgress(offset)

      while (offset < file.size) {
        const end = Math.min(offset + CHUNK_BYTES, file.size)
        const result = await putChunk(started.sessionUri, file, offset, end, callbacks.onProgress)
        if (result.status === 200 || result.status === 201) offset = file.size
        // 308 = "got it, send more". Drive may have kept less than the whole chunk.
        else if (result.status === 308) offset = result.next ?? end
        else if (result.status === 404 || result.status === 410) throw new SessionGoneError()
        else throw new Error(`Drive answered ${result.status}`)

        failures = 0
        callbacks.onWaiting(false)
        callbacks.onProgress(offset)
      }

      // Believe Drive, not our own byte count, before saying "done".
      const check = await post<CheckResponse>("check", { uploadId: started.uploadId })
      if (check.done) break
      if (check.gone) throw new SessionGoneError()
      throw new Error("Drive does not have the whole file yet")
    } catch (err) {
      if (err instanceof SignedOutError || err instanceof RejectedError) throw err
      if (err instanceof SessionGoneError) {
        resumeId = null
        storage.remove(key)
      }
      failures += 1
      if (failures > MAX_FAILURES) throw new Error("The upload could not be finished.")
      callbacks.onWaiting(true)
      await wait(Math.min(30_000, 2_000 * 2 ** Math.min(failures - 1, 4)))
    }
  }

  storage.remove(key)
  callbacks.onWaiting(false)
  callbacks.onProgress(file.size)
}

const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "3gp", "3g2", "webm", "mkv", "avi", "mts", "hevc"]

// Mirrors isVideoFile in lib/video-upload.ts; the server checks again.
export function looksLikeVideo(file: File): boolean {
  if (file.type.startsWith("video/")) return true
  return VIDEO_EXTENSIONS.includes(file.name.split(".").pop()?.toLowerCase() ?? "")
}
