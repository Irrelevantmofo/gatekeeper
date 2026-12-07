-- ============================================================================
-- Video upload page (docs/video-upload.md).
--
-- One row per video sent from the private /upload page straight to Google
-- Drive. The file itself never touches Supabase; this is the log, plus the
-- Drive resumable-session link the server needs to ask Drive how far an
-- interrupted upload got.
--
-- Additive only. Nothing here is read by the Business Analyzer or the Credit
-- Analyzer. Idempotent: safe to re-run.
-- ============================================================================

create table if not exists public.video_uploads (
  id             uuid primary key default gen_random_uuid(),
  phone          text not null,                 -- E.164 of the signed-in uploader
  file_name      text not null,                 -- name on the uploader's phone
  drive_name     text not null,                 -- name given to the file in Drive
  size_bytes     bigint not null,
  mime_type      text,
  -- Google's resumable session link. Anyone holding it can finish THIS upload
  -- and nothing else, and Google expires it after a week. Cleared on completion.
  session_uri    text,
  drive_file_id  text,
  status         text not null default 'uploading',
  created_at     timestamptz not null default now(),
  completed_at   timestamptz,
  constraint video_uploads_status_check check (status in ('uploading', 'completed'))
);

create index if not exists video_uploads_phone_created_idx on public.video_uploads (phone, created_at desc);

-- RLS on, no anon/authenticated policies => service-role only (matches other tables).
alter table public.video_uploads enable row level security;
