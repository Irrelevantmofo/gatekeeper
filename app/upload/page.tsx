"use client"

import { useEffect, useRef, useState } from "react"
import styles from "./upload.module.css"
import { RejectedError, SignedOutError, looksLikeVideo, post, uploadVideo } from "./uploader"

// The private video upload page. One person, on a phone, not technical:
//   1. (first time on a phone) type cell number, type the texted code
//   2. press "Choose videos", pick them, and the upload starts by itself
//   3. read "All done"
// Every screen has one main button and says what is happening in a sentence.

type Stage = "loading" | "phone" | "code" | "ready" | "uploading" | "finished"

interface Item {
  file: File
  state: "waiting" | "uploading" | "done" | "failed"
  sent: number
  problem?: string
}

const plural = (n: number) => (n === 1 ? "video" : "videos")

export default function UploadPage() {
  const [stage, setStage] = useState<Stage>("loading")
  const [phone, setPhone] = useState("")
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const [items, setItems] = useState<Item[]>([])
  const [waiting, setWaiting] = useState(false)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    post<{ signedIn: boolean }>("session", {})
      .then((res) => setStage(res.signedIn ? "ready" : "phone"))
      .catch(() => setStage("phone"))
  }, [])

  // While uploading: keep the screen awake, and warn before the page is closed.
  useEffect(() => {
    if (stage !== "uploading") return

    let lock: WakeLockSentinel | null = null
    let released = false
    const keepAwake = async () => {
      try {
        lock = (await navigator.wakeLock?.request("screen")) ?? null
        if (released) void lock?.release()
      } catch {
        // Not supported or refused (low battery). The upload still works.
      }
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void keepAwake()
    }
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault()

    void keepAwake()
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("beforeunload", onLeave)
    return () => {
      released = true
      void lock?.release()
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("beforeunload", onLeave)
    }
  }, [stage])

  async function sendCode() {
    setBusy(true)
    setProblem("")
    try {
      await post("code", { phone })
      setCode("")
      setStage("code")
    } catch (err) {
      setProblem(err instanceof RejectedError ? err.message : "We could not text your code. Please try again in a minute.")
    } finally {
      setBusy(false)
    }
  }

  async function checkCode() {
    setBusy(true)
    setProblem("")
    try {
      await post("verify", { phone, code })
      setStage("ready")
    } catch (err) {
      setProblem(err instanceof RejectedError ? err.message : "We could not check your code. Please try again in a minute.")
    } finally {
      setBusy(false)
    }
  }

  async function run(list: Item[]) {
    setItems(list)
    setWaiting(false)
    setProblem("")
    setStage("uploading")

    const update = (index: number, change: Partial<Item>) =>
      setItems((current) => current.map((item, i) => (i === index ? { ...item, ...change } : item)))

    for (let index = 0; index < list.length; index++) {
      if (list[index].state === "done") continue
      update(index, { state: "uploading", problem: undefined })
      try {
        await uploadVideo(list[index].file, {
          onProgress: (sent) => update(index, { sent }),
          onWaiting: setWaiting,
        })
        update(index, { state: "done", sent: list[index].file.size })
      } catch (err) {
        if (err instanceof SignedOutError) {
          setProblem("Please sign in again, then choose your videos again.")
          setStage("phone")
          return
        }
        update(index, {
          state: "failed",
          problem: err instanceof RejectedError ? err.message : "This video did not finish uploading.",
        })
      }
      setWaiting(false)
    }
    setStage("finished")
  }

  function onPicked(event: React.ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? [])
    // Cleared so picking the same video again still fires this handler.
    event.target.value = ""
    if (chosen.length === 0) return

    const videos = chosen.filter(looksLikeVideo)
    if (videos.length === 0) {
      setProblem("That was not a video. Please choose a video.")
      setStage("ready")
      return
    }
    void run(videos.map((file) => ({ file, state: "waiting", sent: 0 })))
  }

  const total = items.reduce((sum, item) => sum + item.file.size, 0)
  const sent = items.reduce((sum, item) => sum + Math.min(item.sent, item.file.size), 0)
  const percent = total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : 0
  const doneCount = items.filter((item) => item.state === "done").length
  const failed = items.filter((item) => item.state === "failed")
  const currentNumber = Math.min(items.length, items.findIndex((item) => item.state === "uploading") + 1 || doneCount + 1)

  const fileList = (
    <ul className={styles.list}>
      {items.map((item, index) => (
        <li key={index} className={styles.item}>
          <span className={styles.itemName}>{item.file.name}</span>
          {item.state === "done" && <span className={styles.itemDone}>Uploaded</span>}
          {item.state === "failed" && <span className={styles.itemFailed}>Not uploaded</span>}
          {item.state === "uploading" && <span className={styles.itemState}>Uploading now</span>}
          {item.state === "waiting" && <span className={styles.itemState}>Waiting its turn</span>}
        </li>
      ))}
    </ul>
  )

  return (
    <main className={styles.page}>
      <div className={styles.column}>
        <input
          ref={picker}
          type="file"
          accept="video/*"
          multiple
          onChange={onPicked}
          className={styles.hidden}
          tabIndex={-1}
          aria-hidden="true"
        />

        {stage === "loading" && <p className={styles.text}>One moment…</p>}

        {stage === "phone" && (
          <form
            className={styles.column}
            style={{ padding: 0 }}
            onSubmit={(event) => {
              event.preventDefault()
              void sendCode()
            }}
          >
            <h1 className={styles.title}>Upload Videos</h1>
            <p className={styles.text}>First, we need to check it is you. We will text a code to your cell phone.</p>
            {problem && (
              <p className={styles.problem} role="alert">
                {problem}
              </p>
            )}
            <div className={styles.field}>
              <label htmlFor="phone" className={styles.label}>
                Your cell phone number
              </label>
              <input
                id="phone"
                className={styles.input}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                required
              />
            </div>
            <button type="submit" className={styles.button} disabled={busy}>
              {busy ? "Sending…" : "Text me a code"}
            </button>
          </form>
        )}

        {stage === "code" && (
          <form
            className={styles.column}
            style={{ padding: 0 }}
            onSubmit={(event) => {
              event.preventDefault()
              void checkCode()
            }}
          >
            <h1 className={styles.title}>Type your code</h1>
            <p className={styles.text}>We just texted a 6-digit code to your phone. It can take a minute to arrive.</p>
            {problem && (
              <p className={styles.problem} role="alert">
                {problem}
              </p>
            )}
            <div className={styles.field}>
              <label htmlFor="code" className={styles.label}>
                The code from the text
              </label>
              <input
                id="code"
                className={styles.input}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
              />
            </div>
            <button type="submit" className={styles.button} disabled={busy}>
              {busy ? "Checking…" : "Continue"}
            </button>
            <button type="button" className={styles.buttonSecondary} disabled={busy} onClick={() => void sendCode()}>
              Text me a new code
            </button>
          </form>
        )}

        {stage === "ready" && (
          <>
            <h1 className={styles.title}>Upload Videos</h1>
            <p className={styles.text}>Press the blue button, then pick the videos you want to send us.</p>
            {problem && (
              <p className={styles.problem} role="alert">
                {problem}
              </p>
            )}
            <button type="button" className={styles.button} onClick={() => picker.current?.click()}>
              Choose videos
            </button>
            <p className={styles.quiet}>You can pick more than one. Wi-Fi is fastest.</p>
          </>
        )}

        {stage === "uploading" && (
          <>
            <h1 className={styles.title}>
              Uploading video {currentNumber} of {items.length}
            </h1>
            <p className={styles.percent} aria-live="polite">
              {percent}%
            </p>
            <div className={styles.track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
              <div className={styles.fill} style={{ width: `${percent}%` }} />
            </div>
            {waiting ? (
              <p className={styles.note} role="status">
                The internet connection dropped. Nothing is lost. It will carry on by itself when the connection is back.
              </p>
            ) : (
              <p className={styles.text}>Please keep this page open until it says “All done”.</p>
            )}
            {fileList}
          </>
        )}

        {stage === "finished" && (
          <>
            <h1 className={styles.title}>{failed.length === 0 ? "All done" : "Not quite done"}</h1>
            {doneCount > 0 && (
              <p className={styles.success} role="status">
                {failed.length === 0
                  ? `Your ${doneCount === 1 ? "video is" : `${doneCount} videos are`} safely uploaded. You can close this page.`
                  : `${doneCount} ${plural(doneCount)} safely uploaded.`}
              </p>
            )}
            {failed.length > 0 && (
              <p className={styles.problem} role="alert">
                {failed.length} {plural(failed.length)} did not upload. {failed[0].problem}
              </p>
            )}
            {fileList}
            {failed.length > 0 && (
              <button type="button" className={styles.button} onClick={() => void run(items)}>
                Try again
              </button>
            )}
            <button
              type="button"
              className={failed.length > 0 ? styles.buttonSecondary : styles.button}
              onClick={() => picker.current?.click()}
            >
              Upload more videos
            </button>
          </>
        )}
      </div>
    </main>
  )
}
