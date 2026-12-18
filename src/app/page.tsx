"use client";

// 화면에서 고르는 백엔드. 요청은 next.config.ts의 rewrites가 해당 서버로 전달한다.
// v1: BackgroundTasks, 2초마다 상태 조회 / v2: Redis Queue + Worker, SSE로 상태 수신
type Version = "v1" | "v2";

import { useState, useRef, useEffect } from "react";

type FaceBox = { x: number; y: number; w: number; h: number };

type JobInfo = {
  id: number;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  result_uri: string | null;
  started_at: string | null;
  completed_at: string | null;
};

const TERMINAL_STATUSES: JobInfo["status"][] = ["COMPLETED", "FAILED", "CANCELLED"];

// 복원 중 버튼의 문구와 색. 상태가 바뀌면 버튼도 바뀐다 (v2 SSE는 즉시, v1은 2초마다).
const STATUS_BUTTON: Record<JobInfo["status"], { label: string; style: string }> = {
  PENDING: { label: "대기 중...", style: "bg-gray-600" },
  RUNNING: { label: "복원 중...", style: "bg-[var(--accent)] animate-pulse" },
  COMPLETED: { label: "완료 · 결과 불러오는 중...", style: "bg-green-700" },
  FAILED: { label: "실패", style: "bg-red-800" },
  CANCELLED: { label: "취소됨", style: "bg-gray-700" },
};

export default function Home() {
  const [beforeImg, setBeforeImg] = useState<string | null>(null);
  const [afterImg, setAfterImg] = useState<string | null>(null);
  const afterUrlRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [imgRatio, setImgRatio] = useState<number | null>(null);
  const [prefix, setPrefix] = useState<string | null>(null);

  const [beforeFaces, setBeforeFaces] = useState<FaceBox[]>([]);
  const [afterFaces, setAfterFaces] = useState<FaceBox[]>([]);
  const [imgMetaBefore, setImgMetaBefore] = useState<{ width: number; height: number } | null>(null);
  const [imgMetaAfter, setImgMetaAfter] = useState<{ width: number; height: number } | null>(null);

  const [sliderPos, setSliderPos] = useState(0.5);
  const sliderRef = useRef<HTMLDivElement>(null);

  const [uploadedFile, setUploadedFile] = useState<File | null>(null);

  const [currentJobId, setCurrentJobId] = useState<number | null>(null);
  const [jobStatus, setJobStatus] = useState<JobInfo["status"] | null>(null);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  // 지금 지켜보는 Job. 끝났거나 새 작업을 시작하면 비워서, 늦게 도착한 응답이 다시 처리되지 않게 한다.
  const activeJobRef = useRef<number | null>(null);

  const [elapsedTime, setElapsedTime] = useState<number>(0);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const [croppedFaces, setCroppedFaces] = useState<string[]>([]);

  const [dragActive, setDragActive] = useState(false);

  const [useFaceEnhance, setUseFaceEnhance] = useState(true);

  const [version, setVersion] = useState<Version>("v2");
  const apiUrl = `/api/${version}`;

  const MAX_LONG_EDGE = 2500;
  const MAX_PIXELS = 4500000; // 4.5MP

  const [showPolicy, setShowPolicy] = useState(false);

  const loadImageInfo = (url: string) => {
    const img = new Image();
    img.onload = () => setImgRatio(img.height / img.width);
    img.src = url;
  };

  async function checkImageResolution(file: File): Promise<boolean> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.width;
        const h = img.height;

        if (w > MAX_LONG_EDGE || h > MAX_LONG_EDGE) {
          alert(`이미지가 너무 큽니다. 최대 해상도는 한 변 2500px 이하입니다.`);
          resolve(false);
        } else if (w * h > MAX_PIXELS) {
          alert(`이미지가 너무 큽니다. 최대 4.5MP (약 2500×1800)를 초과합니다.`);
          resolve(false);
        } else {
          resolve(true);
        }
      };
      img.src = URL.createObjectURL(file);
    });
  }

  // 탐지 모델은 640px로 줄여서 처리하므로, 큰 이미지는 미리 줄여 전송량을 아낀다.
  async function shrinkImage(file: File): Promise<Blob> {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Image resize failed"))), "image/jpeg", 0.9)
    );
  }

  async function requestFaceDetection(file: File) {
    const formData = new FormData();
    formData.append("file", await shrinkImage(file), file.name);

    const res = await fetch("/api/detect_faces", {
      method: "POST",
      body: formData,
    });

    if (!res.ok) throw new Error("Face detection failed");
    return await res.json();
  }

  async function cropFacesFromAfterImage(afterImgUrl: string, faces: FaceBox[], meta: { width: number; height: number }) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = afterImgUrl;
    await new Promise((resolve) => (img.onload = resolve));

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;

    const croppedUrls: string[] = [];

    const scaleX = img.width / meta.width;
    const scaleY = img.height / meta.height;

    for (const f of faces) {
      const cropW = f.w * scaleX;
      const cropH = f.h * scaleY;

      canvas.width = cropW;
      canvas.height = cropH;

      ctx.clearRect(0, 0, cropW, cropH);
      ctx.drawImage(img, f.x * scaleX, f.y * scaleY, cropW, cropH, 0, 0, cropW, cropH);

      croppedUrls.push(canvas.toDataURL("image/png"));
    }

    return croppedUrls;
  }

  // 업로드 로직 통합 (drag&drop + file input 공용)
  async function handleFileSelect(file: File) {
    const p = file.name.split(".")[0];
    setPrefix(p);
    
    // 이미지 해상도 제한 검사
    const isValid = await checkImageResolution(file);
    if (!isValid) return;

    setUploadedFile(file);
    const url = URL.createObjectURL(file);
    setBeforeImg(url);
    loadImageInfo(url);

    stopWatching();
    activeJobRef.current = null;
    setCurrentJobId(null);
    setLoading(false);
    showAfterImg(null);
    setAfterFaces([]);
    setSliderPos(0.5);

    try {
      const detection = await requestFaceDetection(file);
      setBeforeFaces(detection.faces);
      setImgMetaBefore({ width: detection.width, height: detection.height });
    } catch (e) {
      console.error(e);
    }
  }

  // Drag & Drop 핸들러
  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    const file = e.dataTransfer.files?.[0];
    if (file) handleFileSelect(file);
  };

  function stopWatching() {
    if (intervalRef.current) clearTimeout(intervalRef.current);
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
  }

  // 응답을 받은 뒤에 다음 조회를 예약한다 (응답이 느려도 요청이 겹치지 않는다).
  function startPolling(jobId: number) {
    intervalRef.current = setTimeout(async () => {
      await checkStatus(jobId);
      if (activeJobRef.current === jobId) startPolling(jobId);
    }, 500);
  }

  // 결과 이미지는 blob 주소로 보여 준다. 이전 주소는 메모리에서 해제한다.
  function showAfterImg(url: string | null) {
    if (afterUrlRef.current) URL.revokeObjectURL(afterUrlRef.current);
    afterUrlRef.current = url;
    setAfterImg(url);
  }

  // 타이머는 RUNNING이 된 순간부터 잰다 (업로드와 대기 시간은 빼고 복원 시간만).
  function updateStatus(status: JobInfo["status"]) {
    setJobStatus(status);
    if (status === "RUNNING" && !timerRef.current) {
      const start = Date.now();
      timerRef.current = setInterval(() => setElapsedTime((Date.now() - start) / 1000), 100);
    }
  }

  // 끝나면 서버가 기록한 시작·완료 시각으로 최종 시간을 표시한다 (polling의 2초 오차가 없다).
  function stopTimer(job?: JobInfo) {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    if (job?.started_at && job.completed_at) {
      setElapsedTime((Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000);
    }
  }

  // v2: 상태가 바뀔 때마다 서버가 보내 준다. 끝나면 결과 주소를 받으려고 한 번 조회한다.
  function startEvents(jobId: number) {
    const es = new EventSource(`${apiUrl}/jobs/${jobId}/events`);
    eventSourceRef.current = es;
    es.onmessage = (e) => {
      const { status } = JSON.parse(e.data) as Pick<JobInfo, "status">;
      updateStatus(status);
      if (TERMINAL_STATUSES.includes(status)) {
        stopWatching();
        checkStatus(jobId);
      }
    };
    // SSE를 지원하지 않는 서버(v1)라 연결이 닫히면 조회 방식으로 바꾼다. (끊김은 브라우저가 다시 연결한다)
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED && eventSourceRef.current === es) {
        eventSourceRef.current = null;
        startPolling(jobId);
      }
    };
  }

  async function checkStatus(jobId: number) {
    try {
      const res = await fetch(`${apiUrl}/jobs/${jobId}`);
      const data: JobInfo = await res.json();
      if (activeJobRef.current !== jobId) return;
      updateStatus(data.status);
      if (TERMINAL_STATUSES.includes(data.status)) activeJobRef.current = null;

      if (data.status === "COMPLETED") {
        stopWatching();
        stopTimer(data);
        setCurrentJobId(null);

        if (data.result_uri) {
          try {
            // 결과는 한 번만 받는다. S3 서명 주소는 요청마다 달라 브라우저 캐시가 재사용되지 않기 때문에,
            // 화면 표시·얼굴 탐지·잘라내기·다운로드가 모두 이 blob을 같이 쓴다.
            const res = await fetch(`${apiUrl}${data.result_uri}`);
            if (!res.ok) throw new Error(`result download failed: ${res.status}`);
            const blob = await res.blob();
            const restoredUrl = URL.createObjectURL(blob);
            showAfterImg(restoredUrl);

            const afterFileName = `${prefix}${useFaceEnhance ? "_out_face-enhanced.png" : "_out.png"}`;
            const restoredFile = new File([blob], afterFileName, { type: "image/png" });
            const detection = await requestFaceDetection(restoredFile);

            setAfterFaces(detection.faces);
            setImgMetaAfter({ width: detection.width, height: detection.height });

            const faceCrops = await cropFacesFromAfterImage(restoredUrl, detection.faces, {
              width: detection.width,
              height: detection.height,
            });
            setCroppedFaces(faceCrops);
          } catch (e) {
            console.error("AFTER face detect failed:", e);
          }
        }

        setLoading(false);
      } else if (data.status === "FAILED" || data.status === "CANCELLED") {
        stopWatching();
        stopTimer(data);
        setCurrentJobId(null);
        alert(data.status === "FAILED" ? "복원에 실패했습니다." : "복원이 취소되었습니다.");
        setLoading(false);
      }
    } catch (e) {
      console.error(e);
    }
  }

  async function runRestore() {
    if (!uploadedFile) return;

    setLoading(true);
    showAfterImg(null);
    setAfterFaces([]);
    setElapsedTime(0);
    setJobStatus(null);

    stopWatching();
    stopTimer();
    activeJobRef.current = null;

    try {
      const formData = new FormData();
      formData.append("image", uploadedFile);
      formData.append("face_enhance", useFaceEnhance ? "true" : "false");

      const res = await fetch(`${apiUrl}/jobs`, {
        method: "POST",
        body: formData,
      });

      if (!res.ok) throw new Error("Enhance request failed");

      const data: JobInfo = await res.json();

      activeJobRef.current = data.id;
      setCurrentJobId(data.id);
      updateStatus(data.status);
      if (version === "v2") startEvents(data.id);
      else startPolling(data.id);
    } catch (error) {
      console.error(error);
      setLoading(false);
    }
  }

  useEffect(() => {
    return () => {
      activeJobRef.current = null;
      if (intervalRef.current) clearTimeout(intervalRef.current);
      eventSourceRef.current?.close();
    };
  }, []);

  const statusButton = loading && jobStatus ? STATUS_BUTTON[jobStatus] : null;

  const updatePos = (clientX: number) => {
    const rect = sliderRef.current?.getBoundingClientRect();
    if (!rect) return;
    let ratio = (clientX - rect.left) / rect.width;
    ratio = Math.max(0, Math.min(1, ratio));
    setSliderPos(ratio);
  };

  const startDrag = (clientX: number) => {
    updatePos(clientX);
    const move = (e: any) => updatePos(e.touches ? e.touches[0].clientX : e.clientX);
    const end = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
    };

    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    window.addEventListener("touchmove", move);
    window.addEventListener("touchend", end);
  };

  function getRenderedImageRect(containerRect: DOMRect, imgW: number, imgH: number) {
    const containerW = containerRect.width;
    const containerH = containerRect.height;
    const imgRatio = imgW / imgH;
    const containerRatio = containerW / containerH;

    let renderW: number, renderH: number;
    if (imgRatio > containerRatio) {
      renderW = containerW;
      renderH = containerW / imgRatio;
    } else {
      renderH = containerH;
      renderW = containerH * imgRatio;
    }

    const offsetX = (containerW - renderW) / 2;
    const offsetY = (containerH - renderH) / 2;
    return { renderW, renderH, offsetX, offsetY };
  }

  return (
    <div className="max-w-6xl mx-auto px-6 py-12 space-y-10">
      <header className="flex items-center justify-between pb-6 border-b border-[var(--border)]">
        <h1 className="text-xl font-bold tracking-tight">저조도 이미지 복원 웹 서비스 v0.2.0</h1>
      </header>

      {/* DRAG & DROP 영역 포함 업로드 패널 */}
      <div className="grid grid-cols-1 md:grid-cols-[2fr_1fr] gap-10 items-start">

        <div className="flex justify-center w-full">
          <div className="w-full max-w-2xl flex flex-col items-center select-none relative">
            {/* Timer */}
            {elapsedTime > 0 && (
              <div className="absolute -top-8 right-0 z-[999]">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--panel)] px-3 py-1 text-xs text-white shadow-lg">
                  {elapsedTime.toFixed(1)}s
                </div>
              </div>
            )}

            {/* IMAGE SLIDER */}
            <div
              ref={sliderRef}
              className="relative w-full rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--panel)]"
              style={{ height: imgRatio ? `${imgRatio * 600}px` : "400px" }}
            >
              {/* BEFORE */}
              {beforeImg && imgMetaBefore && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{
                    clipPath: afterImg ? `inset(0 ${(1 - sliderPos) * 100}% 0 0)` : "none",
                    zIndex: 20,
                  }}
                >
                  <img src={beforeImg} className="absolute inset-0 w-full h-full object-contain" />
                  {beforeFaces.map((f, idx) => {
                    if (!sliderRef.current) return null;
                    const rect = sliderRef.current.getBoundingClientRect();
                    const { renderW, renderH, offsetX, offsetY } =
                      getRenderedImageRect(rect, imgMetaBefore.width, imgMetaBefore.height);
                  
                    const left = offsetX + f.x * (renderW / imgMetaBefore.width);
                    const top = offsetY + f.y * (renderH / imgMetaBefore.height);
                    const w = f.w * (renderW / imgMetaBefore.width);
                    const h = f.h * (renderH / imgMetaBefore.height);
                  
                    return (
                      <div
                        key={`b-${idx}`}
                        className="absolute animate-pulse rounded-sm"
                        style={{
                          left,
                          top,
                          width: w,
                          height: h,
                          border: "3px solid white",
                          boxShadow: "0 0 14px rgba(255, 255, 255, 1)",
                        }}
                      />
                    );
                  })}
                </div>
              )}

              {/* AFTER */}
              {afterImg && imgMetaAfter && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{ clipPath: `inset(0 0 0 ${sliderPos * 100}%)`, zIndex: 30 }}
                >
                  <img
                    src={afterImg}
                    className="absolute inset-0 w-full h-full object-contain contrast-[1.15] brightness-[1.1] saturate-[1.1]"
                  />
                  {afterFaces.map((f, idx) => {
                    if (!sliderRef.current) return null;
                    const rect = sliderRef.current.getBoundingClientRect();
                    const { renderW, renderH, offsetX, offsetY } =
                      getRenderedImageRect(rect, imgMetaAfter.width, imgMetaAfter.height);
                  
                    const left = offsetX + f.x * (renderW / imgMetaAfter.width);
                    const top = offsetY + f.y * (renderH / imgMetaAfter.height);
                    const w = f.w * (renderW / imgMetaAfter.width);
                    const h = f.h * (renderH / imgMetaAfter.height);
                  
                    return (
                      <div
                        key={`a-${idx}`}
                        className="absolute animate-pulse rounded-sm"
                        style={{
                          left,
                          top,
                          width: w,
                          height: h,
                          border: "3px solid #3b82f6",
                          boxShadow: "0 0 16px rgba(59, 130, 246, 1)",
                        }}
                      />
                    );
                  })}
                </div>
              )}

              {/* Slider Handle */}
              {afterImg && (
                <div
                  className="absolute top-0 bottom-0 w-[3px] bg-[var(--accent)] shadow-[0_0_15px_var(--accent-glow)] cursor-col-resize z-[999]"
                  style={{ left: `${sliderPos * 100}%` }}
                  onMouseDown={(e) => startDrag(e.clientX)}
                  onTouchStart={(e) => startDrag(e.touches[0].clientX)}
                >
                  <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
                    <div className="w-8 h-8 rounded-full bg-[var(--accent)] shadow-[0_0_15px_var(--accent-glow)] flex items-center justify-center text-white">
                      ⇆
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 업로드 / Drag & Drop 패널 */}
        <div
          onDragOver={handleDrag}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`rounded-xl border-2 p-6 transition-colors ${
            dragActive ? "border-[var(--accent)] bg-[var(--accent)]/10" : "border-[var(--border)] bg-[var(--panel)]"
          }`}
        >
          <h2 className="font-semibold text-lg mb-4">이미지 업로드</h2>

          <label className="block px-4 py-3 text-center bg-[var(--accent)]/15 text-[var(--accent)] rounded-md cursor-pointer border border-[var(--accent)]/40">
            파일 선택하기
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFileSelect(f);
              }}
            />
          </label>

          <div className="text-sm text-gray-300 text-center my-2">또는 이미지를 여기에 드래그하세요</div>

          <div className="mt-4 flex items-center gap-2 text-sm text-gray-200">
            <span>백엔드</span>
            {(["v1", "v2"] as const).map((v) => (
              <button
                key={v}
                disabled={loading}
                onClick={() => setVersion(v)}
                className={`flex-1 px-3 py-1 rounded-md border disabled:opacity-50 ${
                  version === v
                    ? "border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--accent)]"
                    : "border-[var(--border)]"
                }`}
              >
                {v === "v1" ? "v1 · Polling" : "v2 · SSE"}
              </button>
            ))}
          </div>

          <label className="mt-4 flex items-center gap-2 text-sm text-gray-200 cursor-pointer select-none">
            <input
              type="checkbox"
              className="accent-[var(--accent)]"
              checked={useFaceEnhance}
              onChange={(e) => setUseFaceEnhance(e.target.checked)}
            />
            <span>
              Real-ESRFAN <span className="font-semibold">Face Enhancement</span> 사용
            </span>
          </label>

          <button
            disabled={!beforeImg || loading}
            onClick={runRestore}
            className={`w-full px-4 py-2 mt-4 rounded-md text-white transition-colors ${
              statusButton ? statusButton.style : "bg-[var(--accent)] disabled:bg-gray-600"
            }`}
          >
            {statusButton ? statusButton.label : loading ? "업로드 중..." : "복원 실행"}
          </button>

          {afterImg && (
            <a
              href={afterImg}
              download="restored.png"
              className="block w-full px-4 py-2 mt-3 rounded-md bg-[var(--success)] text-[var(--bg)] hover:bg-[var(--success)]/80 font-medium text-center"
            >
              복원된 이미지 다운로드
            </a>
          )}
        </div>
      </div>

      {/* FACE CROPS */}
      {croppedFaces.length > 0 && (
        <div className="w-full flex justify-center mt-10">
          <div className="w-full max-w-5xl">
            <h3 className="text-lg font-semibold mb-3">Detected Faces</h3>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-4">
              <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {croppedFaces.map((src, idx) => (
                  <div key={idx} className="relative group">
                    <div className="w-full rounded-lg border border-[var(--border)] bg-black/40 p-1">
                      <img
                        src={src}
                        className="w-full h-auto object-contain rounded-md transition-transform duration-200 group-hover:scale-105"
                      />
                    </div>
                    <div className="absolute top-1 left-1 text-[10px] px-1.5 py-0.5 rounded bg-black/60 text-white">
                      #{idx + 1}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating Policy Button */}
      <button
        onClick={() => setShowPolicy(true)}
        className="fixed bottom-4 right-4 px-3 py-1.5 text-xs rounded-md 
                   bg-[var(--panel)] border border-[var(--border)] text-gray-300 
                   hover:bg-[var(--accent)]/20 hover:text-white transition-colors shadow-lg"
      >
        Privacy Policy
      </button>

      {/* Policy Modal */}
      {showPolicy && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[9999]">
          <div className="w-[90%] max-w-lg max-h-[80vh] overflow-y-auto 
                          bg-[var(--panel)] border border-[var(--border)] rounded-xl p-6 relative shadow-2xl">
            
            {/* Close Button */}
            <button
              onClick={() => setShowPolicy(false)}
              className="absolute top-3 right-3 text-gray-400 hover:text-gray-200"
            >
              ✕
            </button>

            <h2 className="text-lg font-semibold mb-4">Privacy &amp; Data Policy (시연용)</h2>

            <p className="mb-3 text-sm text-gray-300">
              이 웹 서비스는 <span className="font-medium">저조도 이미지 복원 기술 시연</span>을 위해 운영됩니다.
              사용자가 업로드한 이미지는 복원 처리를 위해 서버로 전송되며 일시적으로 저장·처리됩니다.
            </p>

            <ul className="list-disc pl-5 space-y-2 text-sm text-gray-300 mb-4">
              <li>
                업로드된 이미지는 오남용 방지 및 장애 분석을 위해 
                최대 <span className="font-medium">30일간</span> 저장될 수 있습니다.
              </li>
              <li>
                저장된 이미지는 시연 목적 외의 용도로 사용되지 않으며,
                재학습·마케팅 등 2차 활용은 이루어지지 않습니다.
              </li>
              <li>
                로그 및 이미지는 보관 기간 이후 자동 삭제됩니다.
              </li>
              <li>
                데이터는 운영 인원에게만 제한적으로 접근 가능하며, 제3자와 공유되지 않습니다.
              </li>
              <li>
                사용자는 타인의 초상권·저작권을 침해하지 않는 이미지만 업로드해야 합니다.
              </li>
            </ul>

            <p className="text-xs text-gray-400">
              본 데모는 상용 서비스가 아니며, 시연 환경에서의 기술 검증을 목적으로 합니다.
              시연 종료 후 관련 로그 및 캐시는 순차적으로 폐기될 수 있습니다. (Last update: 2025-11-30)
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
