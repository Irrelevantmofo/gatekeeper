// Background upload for Android Chrome (Background Fetch API).
//
// The page hands the videos to the phone itself, which keeps sending them to
// Google Drive with the screen locked or the browser closed and shows its own
// progress notification. Everything here is optional: when the phone cannot do
// it, or refuses, the caller falls back to the in-page upload in uploader.ts.
//
// The request is deliberately a "simple" one (POST, no headers, no content
// type): Chrome's Background Fetch has not reliably supported requests that
// need a CORS preflight, which a PUT or a Content-Range header would trigger.
// That is also why only uploads starting at byte 0 can go this way.

const SERVICE_WORKER = "/upload-sw.js"
const SCOPE = "/upload"
const JOB_KEY = "vu:background"
const ID_PREFIX = "vu:"

export interface BackgroundItem {
  uploadId: string
  name: string
  size: number
}

/** What the page remembers so it can show the upload again after being closed. */
export interface BackgroundJob {
  id: string
  items: BackgroundItem[]
}

// Background Fetch is not in TypeScript's DOM types.
interface FetchRegistration extends EventTarget {
  abort(): Promise<boolean>
  uploaded: number
  result: "" | "success" | "failure"
  failureReason: string
}

export interface BackgroundManager {
  fetch(id: string, requests: Request[], options: Record<string, unknown>): Promise<FetchRegistration>
  get(id: string): Promise<FetchRegistration | undefined>
  getIds(): Promise<string[]>
}

// With the page on screen, this many looks in a row (about two minutes) with
// no new bytes means the phone is not really uploading. The job is stopped and
// the page takes over, which is better than telling someone it is safe to
// leave while nothing moves.
const LOOK_EVERY_MS = 4000
const STALLED_LOOKS = 30

const timeout = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))

/**
 * The phone's background uploader, or null when this browser has none.
 * Limited to Android: that is where a locked screen stops an in-page upload.
 * Adding ?background to the address forces it on elsewhere, for testing.
 */
export async function backgroundManager(): Promise<BackgroundManager | null> {
  try {
    if (!("serviceWorker" in navigator) || !("BackgroundFetchManager" in window)) return null
    // Chrome starts a background upload PAUSED when it is asked for from inside
    // an iframe (a deliberate privacy rule, crbug.com/896311): the person has
    // to find the notification and press Resume. Inside the WordPress embed the
    // page therefore uploads the video itself.
    if (window.top !== window.self) return null
    const forced = new URLSearchParams(window.location.search).has("background")
    if (!forced && !/Android/i.test(navigator.userAgent)) return null

    await navigator.serviceWorker.register(SERVICE_WORKER, { scope: SCOPE })
    const registration = await Promise.race([navigator.serviceWorker.ready, timeout(8000, null)])
    const manager = (registration as unknown as { backgroundFetch?: BackgroundManager } | null)?.backgroundFetch
    return manager ?? null
  } catch {
    return null
  }
}

/** Hand the videos to the phone. Throws when the phone refuses. */
export async function startBackground(
  manager: BackgroundManager,
  uploads: { uploadId: string; sessionUri: string; file: File }[],
): Promise<BackgroundJob> {
  const job: BackgroundJob = {
    id: ID_PREFIX + uploads.map((upload) => upload.uploadId).join(","),
    items: uploads.map((upload) => ({ uploadId: upload.uploadId, name: upload.file.name, size: upload.file.size })),
  }
  const requests = uploads.map(
    (upload) =>
      new Request(upload.sessionUri, {
        method: "POST",
        // An untyped blob sends no Content-Type; Drive already has the type.
        body: upload.file.slice(0, upload.file.size, ""),
        mode: "cors",
        credentials: "omit",
      }),
  )
  await manager.fetch(job.id, requests, {
    // Android adds its own words under this ("Download complete" at the end),
    // so the title has to read sensibly both during and after.
    title: uploads.length === 1 ? "Your video upload" : `Your upload of ${uploads.length} videos`,
    icons: [{ src: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
    uploadTotal: uploads.reduce((sum, upload) => sum + upload.file.size, 0),
  })
  saveJob(job)
  return job
}

/**
 * Resolves when the phone has stopped working on the job, however it ended,
 * with a short note on how. Whether each video really arrived is then asked of
 * the server, which asks Drive.
 */
export function watchBackground(
  manager: BackgroundManager,
  job: BackgroundJob,
  onProgress: (uploadedBytes: number) => void,
): Promise<string> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    let watched: FetchRegistration | undefined
    let last = "ended"
    let lastUploaded = -1
    let stillLooks = 0

    // `timed` is false for a look prompted by a progress event; only the
    // evenly spaced timer looks count toward a stall.
    const look = async (timed: boolean) => {
      clearTimeout(timer)
      let registration: FetchRegistration | undefined
      try {
        registration = await manager.get(job.id)
      } catch {
        registration = undefined
      }
      // A finished job is forgotten by the phone once the worker has handled it.
      if (!registration) return resolve(last)
      if (registration !== watched) {
        watched = registration
        registration.addEventListener("progress", () => void look(false))
      }
      onProgress(registration.uploaded)
      if (registration.result !== "") return resolve(`${registration.result}:${registration.failureReason || "none"}`)
      last = "ended after progress"

      if (registration.uploaded !== lastUploaded) {
        lastUploaded = registration.uploaded
        stillLooks = 0
      } else if (timed && document.visibilityState === "visible") {
        stillLooks += 1
      }
      if (stillLooks >= STALLED_LOOKS) {
        await registration.abort().catch(() => false)
        return resolve(`stalled:${registration.uploaded}`)
      }
      // Progress events stop while the page is in the background; look again.
      clearTimeout(timer)
      timer = setTimeout(() => void look(true), LOOK_EVERY_MS)
    }
    void look(false)
  })
}

/** True while the phone is still working on an upload started from this browser. */
export async function backgroundBusy(manager: BackgroundManager | null): Promise<boolean> {
  if (!manager) return false
  try {
    return (await manager.getIds()).some((id) => id.startsWith(ID_PREFIX))
  } catch {
    return false
  }
}

export function loadJob(): BackgroundJob | null {
  try {
    const job = JSON.parse(window.localStorage.getItem(JOB_KEY) ?? "null") as BackgroundJob | null
    return job && typeof job.id === "string" && Array.isArray(job.items) && job.items.length > 0 ? job : null
  } catch {
    return null
  }
}

function saveJob(job: BackgroundJob) {
  try {
    window.localStorage.setItem(JOB_KEY, JSON.stringify(job))
  } catch {}
}

export function clearJob() {
  try {
    window.localStorage.removeItem(JOB_KEY)
  } catch {}
}
