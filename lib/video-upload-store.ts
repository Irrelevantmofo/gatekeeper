import type { SupabaseClient } from "@supabase/supabase-js"
import { getDriveUploadState, notifyUploadComplete } from "@/lib/video-upload"

// Supabase side of the upload page: the video_uploads log (migration 0003).

export interface VideoUploadRow {
  id: string
  phone: string
  file_name: string
  drive_name: string
  size_bytes: number
  session_uri: string | null
  drive_file_id: string | null
  status: "uploading" | "completed"
  created_at: string
}

const COLUMNS = "id, phone, file_name, drive_name, size_bytes, session_uri, drive_file_id, status, created_at"

// Scoped to the signed-in phone, so one uploader cannot poke at another's row.
export async function findUpload(supabase: SupabaseClient, id: string, phone: string): Promise<VideoUploadRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await supabase.from("video_uploads").select(COLUMNS).eq("id", id).eq("phone", phone).maybeSingle()
  return (data as VideoUploadRow | null) ?? null
}

export type UploadProgress = { done: true } | { done: false; offset: number } | { done: false; gone: true }

// Ask Drive where an upload stands. When Drive says it is finished, mark the row
// completed and notify the team, once: the update only matches a row still
// 'uploading', so two overlapping checks cannot both send the notification.
export async function refreshUpload(supabase: SupabaseClient, row: VideoUploadRow): Promise<UploadProgress> {
  if (row.status === "completed") return { done: true }
  if (!row.session_uri) return { done: false, gone: true }

  const state = await getDriveUploadState(row.session_uri, row.size_bytes)
  if (state.state === "gone") return { done: false, gone: true }
  if (state.state === "active") return { done: false, offset: state.offset }

  const { data } = await supabase
    .from("video_uploads")
    .update({
      status: "completed",
      drive_file_id: state.fileId,
      completed_at: new Date().toISOString(),
      session_uri: null,
    })
    .eq("id", row.id)
    .eq("status", "uploading")
    .select("id")
  if (data && data.length > 0) {
    await notifyUploadComplete({
      fileName: row.file_name,
      driveName: row.drive_name,
      sizeBytes: row.size_bytes,
      driveFileId: state.fileId,
      phone: row.phone,
    })
  }
  return { done: true }
}
