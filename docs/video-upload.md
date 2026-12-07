# Private video upload page

`/upload` lets a short list of people send videos from a phone straight into a
Google Drive folder. It was built so Sam can hand over raw footage without
installing an app. It is additive: nothing in the Business Analyzer or Credit
Analyzer imports it.

## How it works

1. **Sign in (once per phone, lasts 90 days).** The person types their cell
   number. If it is in `UPLOAD_ALLOWED_PHONES`, a 6-digit code is texted through
   GoHighLevel (the same code store and SMS send the credit analyzer uses).
   A correct code sets a signed, HTTP-only cookie.
2. **Choose videos.** For each video the browser calls `/api/video-upload/start`.
   The server checks the cookie, opens a Google Drive *resumable upload session*
   in the configured folder, logs a row in `video_uploads`, and returns the
   session link.
3. **Upload.** The browser sends the file to Google in 8 MB chunks. The video
   never passes through Vercel or Supabase. If the connection drops, the page
   waits, asks the server which byte Drive has reached, and continues from
   there. Choosing the same video again after closing the page also continues.
4. **Confirm.** `/api/video-upload/check` asks Drive whether it has the whole
   file. Only then does the page say "All done", the row is marked `completed`,
   and `UPLOAD_NOTIFY_WEBHOOK_URL` (n8n) is called with the Drive link.

| Route | Purpose |
|---|---|
| `POST /api/video-upload/session` | Is this browser signed in? |
| `POST /api/video-upload/code` | Text a sign-in code to an allowed phone |
| `POST /api/video-upload/verify` | Check the code, set the cookie |
| `POST /api/video-upload/start` | Open (or resume) a Drive upload for one video |
| `POST /api/video-upload/check` | Ask Drive how far an upload got / whether it finished |

Code: `app/upload/` (page + browser uploader), `lib/video-upload.ts` (sign-in
session, Drive calls), `lib/video-upload-store.ts` (the log table).

## Who can upload

- Only phones in `UPLOAD_ALLOWED_PHONES` can get a code, and the cookie is
  re-checked against that list on every request. Remove a number to sign that
  person out. Change `UPLOAD_SESSION_VERSION` to sign everyone out.
- Every route rejects requests that do not come from the page's own origin.
  They bypass the `ALLOWED_ORIGINS` guard in `proxy.ts` for that reason; every
  other route stays guarded.
- Only creditcrb.com may show the page in an iframe (`frame-ancestors`, set in
  `next.config.mjs`; override with `UPLOAD_EMBED_ORIGINS` at build time).
- The page can only add files. It cannot list, open or delete anything in Drive.
- The Google service account should be a member of the one Shared Drive only.
- The dev bypass code (`OTP_BYPASS=on`) is ignored by this page in production
  builds, so a bypass left on in Vercel cannot open it.
- Limits: videos only, `UPLOAD_MAX_FILE_GB` per file, `UPLOAD_MAX_FILES_PER_DAY`
  per phone, 6 codes per phone per day, 15 code requests per IP per day.

## One-time setup

1. **Supabase:** apply `supabase/migrations/0003_video_uploads.sql` (after 0001
   and 0002).
2. **Google Cloud:** create a project, enable the *Google Drive API*, create a
   service account, and download a JSON key.
3. **Google Drive:** create a **Shared Drive** (a service account cannot own
   files in an ordinary My Drive folder; Drive answers 403). Add the service
   account's email as **Contributor**. Add the team as members. Create a folder
   for the videos and copy its id from the URL.
4. **Vercel env vars:** everything in the "Private video upload page" block of
   `.env.example`. `ALLOWED_ORIGINS` needs no change: `proxy.ts` lets
   `/api/video-upload/*` through because those routes check origin and session
   themselves. Redeploy.
5. **GoHighLevel:** the token already needs `conversations/message.write` for
   the credit analyzer's codes; nothing new.
6. **Domain:** in Vercel add `upload.creditcrb.com` to this project, and add the
   CNAME record Vercel shows at the DNS host for creditcrb.com. The bare
   subdomain redirects to `/upload` (`next.config.mjs`).
7. **n8n (optional):** a Webhook workflow that receives
   `{ event, fileName, driveName, sizeBytes, driveFileId, driveUrl,
   uploadedByPhoneEnding, completedAt }` and messages the team. Check the
   `x-upload-secret` header against `UPLOAD_NOTIFY_SECRET`.
8. **Sam's phone:** open the page, sign in once, then use the browser menu's
   "Add to Home screen" so it becomes an "Upload Videos" icon.

## Showing it on the WordPress site

The page is embedded in a WordPress page with an iframe. In the WordPress
editor add a **Custom HTML** block containing:

```html
<iframe
  src="https://gatekeeper-gold.vercel.app/upload"
  title="Upload Videos"
  allow="screen-wake-lock"
  style="display:block;width:100%;height:90vh;min-height:680px;border:0;">
</iframe>
```

- Use a page template with no header, menu, sidebar or footer if the theme has
  one (often called "Canvas" or "Blank"), so the upload button is the only
  thing on the screen to press.
- Set the page to "noindex" in the SEO plugin and leave it out of the menus.
- The sign-in cookie is `SameSite=None; Secure; Partitioned` so it works inside
  the iframe. A phone signed in on the WordPress page is not signed in when
  opening the app's own address directly, and the other way round.
- If the site later moves to another domain, set `UPLOAD_EMBED_ORIGINS` and
  redeploy, or the browser will refuse to show the iframe.

## Testing

Local, without texting anyone: set `OTP_BYPASS=on`, `OTP_TOKEN_SECRET`,
`UPLOAD_ALLOWED_PHONES` and the Supabase and Google variables in `.env.local`,
run `pnpm dev`, open `http://localhost:3000/upload`, and sign in with the code
`000000`.

| Check | Expected |
|---|---|
| Number not on the list | "That phone number is not set up for this page." No text sent. |
| Wrong code | "That code is not right." |
| Choose one short video | Percent climbs to 100, "All done", file appears in the Drive folder named `YYYY-MM-DD <original name>`, row in `video_uploads` is `completed`. |
| Choose several videos | They upload one after another; each is listed as "Uploaded". |
| Turn Wi-Fi off mid-upload, then on | Yellow-bar message that the connection dropped; upload continues from where it stopped, not from 0%. |
| Close the page mid-upload, reopen, choose the same video | Continues from where it stopped. |
| Choose a photo or PDF | "That was not a video." |
| Open `/upload` in a private window | Asks for the phone number again. |
| Open the WordPress page, sign in, close the browser, open it again | Still signed in; goes straight to "Choose videos". |
| Put the iframe on a page of any other website | The browser refuses to show it. |

## Not yet verified

Built and tested with Google Drive, Supabase and GoHighLevel simulated. The
first real upload should confirm: the service account can create the upload
session in the Shared Drive folder, the browser's chunk requests to Google are
accepted from the upload origin, the code text arrives, and the sign-in is
remembered inside the WordPress iframe on Sam's own phone. On an iPhone, Safari
may spend time preparing a video after it is picked and before the percent
starts moving.
