import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, CameraOff } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { Button } from './Button'
import { Label } from './Field'

/**
 * PLAN §2.3 + §6.2. The camera path is opportunistic: `BarcodeDetector` is only
 * in some browsers, and a farm phone may deny camera permission. The typed-code
 * fallback is therefore always rendered — a scanner with no keyboard path is a
 * dead end on the one device that matters.
 */
interface DetectedCode {
  rawValue: string
}

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<DetectedCode[]>
}

interface BarcodeDetectorConstructor {
  new (options: { formats: string[] }): BarcodeDetectorLike
}

declare global {
  interface Window {
    BarcodeDetector?: BarcodeDetectorConstructor
  }
}

const DETECT_INTERVAL_MS = 500

export interface QRScannerProps {
  onCode: (code: string) => void
  label?: string
  placeholder?: string
}

export function QRScanner({
  onCode,
  label = COPY.qr.scan,
  placeholder = COPY.qr.manualCode,
}: QRScannerProps): React.JSX.Element {
  const [cameraOn, setCameraOn] = useState(false)
  const [manual, setManual] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const handledRef = useRef(false)

  const stopCamera = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraOn(false)
  }, [])

  const accept = useCallback(
    (raw: string): void => {
      const code = raw.trim()
      if (code === '') {
        return
      }
      handledRef.current = true
      stopCamera()
      onCode(code)
    },
    [onCode, stopCamera],
  )

  useEffect(() => {
    if (!cameraOn || videoRef.current === null) {
      return
    }
    const Detector = window.BarcodeDetector
    if (Detector === undefined) {
      return
    }
    const detector = new Detector({ formats: ['qr_code'] })
    const video = videoRef.current
    timerRef.current = window.setInterval(() => {
      void detector
        .detect(video)
        .then((found) => {
          const first = found[0]
          if (first !== undefined && !handledRef.current) {
            accept(first.rawValue)
          }
        })
        .catch(() => {
          // A frame read can fail while the video is still warming up; the next tick retries.
          setMessage(null)
        })
    }, DETECT_INTERVAL_MS)
    return () => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
    }
  }, [cameraOn, accept])

  useEffect(() => stopCamera, [stopCamera])

  const startCamera = (): void => {
    setMessage(null)
    handledRef.current = false
    const media = navigator.mediaDevices
    if (media === undefined) {
      setMessage(COPY.qr.cameraUnsupported)
      return
    }
    void media
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then((stream) => {
        streamRef.current = stream
        setCameraOn(true)
        if (window.BarcodeDetector === undefined) {
          setMessage(COPY.qr.cameraUnsupported)
        }
      })
      .catch(() => {
        // Denied or absent: keep the manual path front and centre, say so plainly.
        setMessage(COPY.qr.cameraUnsupported)
        setCameraOn(false)
      })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        {cameraOn ? (
          <Button variant="secondary" icon={<CameraOff size={16} aria-hidden="true" />} onClick={stopCamera}>
            {COPY.common.close}
          </Button>
        ) : (
          <Button variant="secondary" icon={<Camera size={16} aria-hidden="true" />} onClick={startCamera}>
            {COPY.qr.scan}
          </Button>
        )}
      </div>

      {cameraOn ? (
        <video
          ref={videoRef}
          className="h-48 w-full rounded-[var(--radius-card)] bg-ink object-cover"
          autoPlay
          muted
          playsInline
          onLoadedMetadata={(event) => {
            void event.currentTarget.play().catch(() => {
              setMessage(COPY.qr.cameraUnsupported)
            })
          }}
        />
      ) : null}

      {message === null ? null : (
        <p role="status" className="rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-xs font-semibold text-warning-strong">
          {message}
        </p>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (manual.trim() === '') {
            setMessage(COPY.qr.badCode)
            return
          }
          accept(manual)
        }}
      >
        <Label htmlFor="qr-manual-code">{COPY.qr.manualCode}</Label>
        <div className="flex gap-2">
          <input
            id="qr-manual-code"
            dir="ltr"
            value={manual}
            autoComplete="off"
            placeholder={placeholder}
            onChange={(event) => setManual(event.target.value.toUpperCase())}
            className="min-h-[var(--size-touch)] flex-1 rounded-[var(--radius-field)] border border-line bg-surface-2 px-3 text-start text-base text-ink"
          />
          <Button type="submit" variant="primary" disabled={manual.trim() === ''}>
            {COPY.qr.go}
          </Button>
        </div>
      </form>
    </div>
  )
}
