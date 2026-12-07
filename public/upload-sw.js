// Service worker for the private video upload page (/upload).
//
// Its only job is Background Fetch: on Android Chrome the page hands the
// upload to the phone, which keeps sending the video to Google Drive with the
// screen off or the browser closed. When the phone finishes (or gives up) it
// wakes this worker, which asks our server to confirm each video with Drive so
// the upload is logged and the team is notified even if the page never
// reopens. See docs/video-upload.md.
//
// There is no fetch handler: this worker never touches page or API requests.

const ID_PREFIX = "vu:"

self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(Promise.all([self.clients.claim(), report("worker:activate")])))

// A line in the server log. Nothing here is visible to anyone otherwise.
function report(note, uploadId) {
  return fetch("/api/video-upload/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uploadId, note }),
    credentials: "same-origin",
  }).catch(() => {})
}

// The registration id is "vu:" + the upload ids, comma-separated.
function uploadIds(registration) {
  return registration.id.startsWith(ID_PREFIX) ? registration.id.slice(ID_PREFIX.length).split(",") : []
}

function confirmWithServer(event) {
  const note = `worker:${event.type}:${event.registration.failureReason || "none"}`
  return Promise.all(uploadIds(event.registration).map((uploadId) => report(note, uploadId)))
}

async function settle(event, title) {
  // Changes the wording on the phone's own notification. First, so it does
  // not wait on the network.
  if (title && event.updateUI) await event.updateUI({ title }).catch(() => {})
  await confirmWithServer(event)
}

self.addEventListener("backgroundfetchsuccess", (event) => {
  event.waitUntil(settle(event, "Your video upload is finished"))
})

self.addEventListener("backgroundfetchfail", (event) => {
  event.waitUntil(settle(event, "Video upload stopped. Open the upload page."))
})

self.addEventListener("backgroundfetchabort", (event) => {
  event.waitUntil(settle(event, ""))
})

// Tapping the notification brings the upload page back if it is still open.
self.addEventListener("backgroundfetchclick", (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const page = clients.find((client) => new URL(client.url).pathname.startsWith("/upload"))
      return page && "focus" in page ? page.focus() : undefined
    }),
  )
})
