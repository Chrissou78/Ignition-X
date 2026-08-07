"use client";

// Compact UI wrapper around lib/livenessCheck.ts's LivenessChecker — the
// Artist KYC tier's extra requirement (5-challenge webcam liveness check,
// entirely client-side TensorFlow.js, no server round-trip until the
// resulting screenshots get uploaded afterward).
import { useEffect, useRef, useState } from "react";
import { getLivenessChecker, LivenessChallenge, LivenessResult } from "@/lib/livenessCheck";
import { Button } from "@/components/ui/Button";

export function LivenessCapture({ onComplete }: { onComplete: (result: LivenessResult) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "running" | "done" | "error">("idle");
  const [challenge, setChallenge] = useState<{ current: LivenessChallenge; index: number; total: number } | null>(null);
  const [faceDetected, setFaceDetected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      getLivenessChecker().cleanup();
    };
  }, []);

  async function handleStart() {
    if (!videoRef.current || !canvasRef.current) return;
    setStatus("loading");
    setError(null);

    const checker = getLivenessChecker();
    const initialized = await checker.initialize(videoRef.current, canvasRef.current, {
      onChallengeUpdate: (current, index, total) => setChallenge({ current, index, total }),
      onProgress: () => {},
      onFaceDetected: setFaceDetected,
    });

    if (!initialized) {
      setStatus("error");
      setError("Couldn't access your camera — check browser permissions and try again.");
      return;
    }

    setStatus("running");
    const result = await checker.start();
    setStatus("done");
    onComplete(result);
  }

  return (
    <div className="space-y-3">
      <div className="relative aspect-video max-w-sm mx-auto rounded-lg overflow-hidden border border-line bg-bg-2">
        <video ref={videoRef} muted playsInline className="w-full h-full object-cover -scale-x-100" />
        <canvas ref={canvasRef} className="hidden" />
        {status === "running" && (
          <div
            className={`absolute inset-0 border-4 rounded-lg pointer-events-none transition-colors ${
              faceDetected ? "border-green/60" : "border-red-400/60"
            }`}
          />
        )}
      </div>

      {challenge && status === "running" && (
        <div className="text-center">
          <div className="text-2xl">{challenge.current.icon}</div>
          <p className="text-sm font-bold mt-1">{challenge.current.instruction}</p>
          <p className="text-[11px] text-muted">
            Step {challenge.index + 1} of {challenge.total}
          </p>
        </div>
      )}

      {status === "idle" && (
        <Button onClick={handleStart}>Start liveness check</Button>
      )}
      {status === "loading" && <p className="text-xs text-muted text-center">Loading camera and models…</p>}
      {status === "done" && <p className="text-xs text-green-lite text-center">Liveness check complete.</p>}
      {error && <p className="text-xs text-red-400 text-center">{error}</p>}
    </div>
  );
}
