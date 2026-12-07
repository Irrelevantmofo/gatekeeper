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
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

// The registration id is "vu:" + the upload ids, comma-separated.
function uploadIds(registration) {
  return registration.id.startsWith(ID_PREFIX) ? registration.id.slice(ID_PREFIX.length).split(",") : []
}

function confirmWithServer(event) {
  const note = `worker:${event.type}:${event.registration.failureReason || "none"}`
  return Promise.all(
    uploadIds(event.registration).map((uploadId) =>
      fetch("/api/video-upload/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId, note }),
        credentials: "same-origin",
      }).catch(() => {}),
    ),
  )
}

async function settle(event, title) {
  await confirmWithServer(event)
  // Changes the wording on the phone's own notification.
  if (title && event.updateUI) await event.updateUI({ title }).catch(() => {})
}

self.addEventListener("backgroundfetchsuccess", (event) => {
  event.waitUntil(settle(event, "Your videos are uploaded"))
})

self.addEventListener("backgroundfetchfail", (event) => {
  event.waitUntil(settle(event, "Upload stopped. Open the upload page to finish."))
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
