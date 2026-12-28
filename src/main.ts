import "./style.css";

const SERVER_URL = "wss://shooter-easy.onrender.com/ws";
const REQUEST_FALLBACK_TIMEOUT_MS = 10_000;
const SHOT_COOLDOWN_MS = 290;
const BEAM_TRAVEL_MS = 140;
const TARGET_GRACE_MS = 180;

type CameraQualityMode = "720p-resize" | "720p-raw" | "480p-fast";

interface Player {
  id: string;
  name: string;
  hp: number;
  team?: string | null;
  isHost?: boolean;
  online?: boolean;
}

interface RoomSummary {
  id: string;
  hostName: string;
  modeLabel: string;
  players: number;
  maxPlayers: number;
  status: string;
}

type ServerMessage = Record<string, unknown>;

interface DetectionBox {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

interface DetectionCategory {
  categoryName: string;
  score: number;
}

interface Detection {
  boundingBox?: DetectionBox;
  categories?: DetectionCategory[];
}

interface DetectionResult {
  detections?: Detection[];
}

interface VisionObjectDetector {
  detectForVideo(video: HTMLVideoElement | HTMLCanvasElement, timestamp: number): DetectionResult;
  close?: () => void;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const video = el<HTMLVideoElement>("cam");
const lobby = el<HTMLElement>("lobby");
const nameInput = el<HTMLInputElement>("playerName");
const searchInput = el<HTMLInputElement>("roomSearch");
const createBtn = el<HTMLButtonElement>("createBtn");
const searchBtn = el<HTMLButtonElement>("searchBtn");
const roomsList = el<HTMLDivElement>("roomsList");
const roomInfo = el<HTMLDivElement>("roomInfo");
const statusEl = el<HTMLDivElement>("status");
const matchView = el<HTMLElement>("matchView");
const roomCodeEl = el<HTMLDivElement>("roomCode");
const ownNameEl = el<HTMLDivElement>("ownName");
const opponentNameEl = el<HTMLDivElement>("opponentName");
const ownScoreEl = el<HTMLDivElement>("ownScore");
const opponentScoreEl = el<HTMLDivElement>("opponentScore");
const tagBtn = el<HTMLButtonElement>("tagBtn");
const leaveBtn = el<HTMLButtonElement>("leaveBtn");
const hitPrompt = el<HTMLDivElement>("hitPrompt");
const promptText = el<HTMLDivElement>("promptText");
const acceptBtn = el<HTMLButtonElement>("acceptBtn");
const declineBtn = el<HTMLButtonElement>("declineBtn");
const endScreen = el<HTMLDivElement>("endScreen");
const endText = el<HTMLDivElement>("endText");
const backBtn = el<HTMLButtonElement>("backBtn");
const cameraNote = el<HTMLDivElement>("cameraNote");
const disclaimer = el<HTMLDivElement>("disclaimer");
const disclaimerBtn = el<HTMLButtonElement>("disclaimerBtn");

const wsUrl = new URL(SERVER_URL);
const httpBase = `${wsUrl.protocol === "wss:" ? "https:" : "http:"}//${wsUrl.host}`;

let socket: WebSocket | null = null;
let socketPromise: Promise<void> | null = null;
let cameraStream: MediaStream | null = null;
let myPlayerId: string | null = null;
let currentRoomId: string | null = null;
let players: Player[] = [];
let inMatch = false;
let requestId: string | null = null;
let requestTimer: number | null = null;
let lastTagAt = 0;
let cooldownTimer: number | null = null;
let flashTimer: number | null = null;

// --- Выбор режима качества камеры и ИИ в главном меню ---
const QUALITY_STORAGE_KEY = "irl-tag-camera-quality";
let cameraQualityMode: CameraQualityMode = "720p-resize";

try {
  const saved = localStorage.getItem(QUALITY_STORAGE_KEY);
  if (saved === "720p-resize" || saved === "720p-raw" || saved === "480p-fast") {
    cameraQualityMode = saved;
  }
} catch {
  /* storage optional */
}

const QUALITY_OPTIONS: Array<{ id: CameraQualityMode; title: string; sub: string }> = [
  { id: "720p-resize", title: "HD + ИИ ресайз", sub: "1280×720 экран / быстрый ИИ" },
  { id: "720p-raw", title: "HD без ресайза", sub: "1280×720 напрямую в ИИ" },
  { id: "480p-fast", title: "Макс. скорость", sub: "640×480 экран и ИИ" },
];

const qualityBox = document.createElement("div");
Object.assign(qualityBox.style, {
  marginTop: "14px",
  textAlign: "left",
});

const qualityLabel = document.createElement("label");
qualityLabel.className = "field-label";
qualityLabel.textContent = "КАЧЕСТВО КАМЕРЫ И ИИ";
qualityBox.appendChild(qualityLabel);

const qualityGrid = document.createElement("div");
Object.assign(qualityGrid.style, {
  display: "grid",
  gridTemplateColumns: "1fr",
  gap: "6px",
});

const qualityButtons = new Map<CameraQualityMode, HTMLButtonElement>();

function renderQualityButtons(): void {
  qualityButtons.forEach((btn, mode) => {
    const active = mode === cameraQualityMode;
    btn.style.border = active
      ? "1px solid rgba(85, 224, 194, 0.9)"
      : "1px solid rgba(149, 194, 204, 0.22)";
    btn.style.background = active
      ? "rgba(21, 58, 63, 0.9)"
      : "rgba(3, 10, 16, 0.65)";
    btn.style.boxShadow = active
      ? "0 0 0 1px rgba(85, 224, 194, 0.25)"
      : "none";
  });
}

for (const opt of QUALITY_OPTIONS) {
  const btn = document.createElement("button");
  btn.type = "button";
  Object.assign(btn.style, {
    minHeight: "42px",
    padding: "7px 12px",
    borderRadius: "11px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    color: "#eefbf8",
    textAlign: "left",
    transition: "all 0.12s ease",
  });

  const leftSpan = document.createElement("span");
  leftSpan.textContent = opt.title;
  Object.assign(leftSpan.style, {
    fontSize: "12px",
    fontWeight: "800",
    color: "#ffffff",
  });

  const rightSpan = document.createElement("span");
  rightSpan.textContent = opt.sub;
  Object.assign(rightSpan.style, {
    fontSize: "10px",
    fontWeight: "700",
    color: "#8fd4cc",
    textAlign: "right",
  });

  btn.append(leftSpan, rightSpan);
  btn.addEventListener("click", () => {
    cameraQualityMode = opt.id;
    try {
      localStorage.setItem(QUALITY_STORAGE_KEY, opt.id);
    } catch {
      /* storage optional */
    }
    renderQualityButtons();
  });

  qualityButtons.set(opt.id, btn);
  qualityGrid.appendChild(btn);
}

qualityBox.appendChild(qualityGrid);
renderQualityButtons();

// Вставляем блок выбора сразу после кнопки создания комнаты в главном меню
createBtn.insertAdjacentElement("afterend", qualityBox);
// -----------------------------------------------------------

// --- Скрытый canvas для быстрого ресайза кадра в режиме 720p-resize ---
const aiResizeCanvas = document.createElement("canvas");
const aiResizeCtx = aiResizeCanvas.getContext("2d", {
  alpha: false,
  desynchronized: true,
});
// ----------------------------------------------------------------------

// --- Прицел по центру экрана и индикатор TRUE / FALSE ---
const crosshairEl = document.createElement("div");
crosshairEl.id = "ai-crosshair";
Object.assign(crosshairEl.style, {
  position: "fixed",
  left: "50%",
  top: "50%",
  width: "26px",
  height: "26px",
  transform: "translate(-50%, -50%)",
  borderRadius: "50%",
  border: "3px solid rgba(255, 255, 255, 0.85)",
  boxShadow: "0 0 8px rgba(0, 0, 0, 0.8)",
  pointerEvents: "none",
  zIndex: "9999",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  transition: "border-color 0.08s ease, transform 0.08s ease",
});

const crosshairDot = document.createElement("div");
Object.assign(crosshairDot.style, {
  width: "6px",
  height: "6px",
  borderRadius: "50%",
  backgroundColor: "#ffffff",
});
crosshairEl.appendChild(crosshairDot);

const detectorBadge = document.createElement("div");
detectorBadge.id = "ai-detector-badge";
Object.assign(detectorBadge.style, {
  position: "fixed",
  left: "50%",
  top: "calc(50% + 26px)",
  transform: "translateX(-50%)",
  padding: "4px 10px",
  borderRadius: "12px",
  backgroundColor: "rgba(0, 0, 0, 0.72)",
  color: "#ffffff",
  fontSize: "12px",
  fontWeight: "700",
  letterSpacing: "0.4px",
  pointerEvents: "none",
  zIndex: "9999",
  textAlign: "center",
  maxWidth: "85vw",
});
detectorBadge.textContent = "ИИ: загрузка...";

matchView.appendChild(crosshairEl);
matchView.appendChild(detectorBadge);
// -------------------------------------------------------

// --- Быстрый детектор человека по центру кадра ---
let personDetector: VisionObjectDetector | null = null;
let detectorInitPromise: Promise<void> | null = null;
let detectorRafId: number | null = null;
let lastVideoTime = -1;

let currentTargetInCenter = false;
let currentConfidence = 0;
let lastTargetSeenAt = 0;
let lastUiState: "loading" | "error" | "true" | "false" | "" = "";
let lastUiDetail = "";

function updateCrosshairVisual(
  state: "loading" | "error" | "true" | "false",
  detail = ""
): void {
  if (state === lastUiState && detail === lastUiDetail) return;
  lastUiState = state;
  lastUiDetail = detail;

  if (state === "loading") {
    crosshairEl.style.borderColor = "rgba(255, 215, 0, 0.9)";
    crosshairDot.style.backgroundColor = "#ffd700";
    detectorBadge.style.color = "#ffd700";
    detectorBadge.textContent = detail || "ИИ: ЗАГРУЗКА...";
  } else if (state === "error") {
    crosshairEl.style.borderColor = "rgba(255, 100, 100, 0.9)";
    crosshairDot.style.backgroundColor = "#ff6464";
    detectorBadge.style.color = "#ff6464";
    detectorBadge.textContent = detail ? `ИИ ОШИБКА: ${detail}` : "ИИ: ОШИБКА";
  } else if (state === "true") {
    crosshairEl.style.borderColor = "#22c55e";
    crosshairEl.style.transform = "translate(-50%, -50%) scale(1.18)";
    crosshairDot.style.backgroundColor = "#22c55e";
    detectorBadge.style.color = "#4ade80";
    detectorBadge.textContent = detail ? `TRUE · ${detail}` : "TRUE · ЧЕЛОВЕК В ЦЕНТРЕ";
  } else {
    crosshairEl.style.borderColor = "rgba(255, 255, 255, 0.85)";
    crosshairEl.style.transform = "translate(-50%, -50%) scale(1)";
    crosshairDot.style.backgroundColor = "#ffffff";
    detectorBadge.style.color = "#e5e7eb";
    detectorBadge.textContent = "FALSE · ПУСТО";
  }
}

function loadClassicScript(url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${url}"]`);
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Не загружен скрипт: ${url}`));
    document.head.appendChild(script);
  });
}

async function initPersonDetector(): Promise<void> {
  if (personDetector) {
    startDetectorLoop();
    return;
  }
  if (detectorInitPromise) return detectorInitPromise;

  updateCrosshairVisual("loading", "ИИ: ЗАГРУЗКА ДВИЖКА...");

  detectorInitPromise = (async () => {
    try {
      const mirrors = [
        {
          bundle: "https://unpkg.com/@mediapipe/tasks-vision@0.10.14/vision_bundle.cjs",
          wasm: "https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm",
        },
        {
          bundle: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.cjs",
          wasm: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
        },
      ];

      const win = window as unknown as Record<string, unknown>;
      if (!win.exports) win.exports = {};
      if (!win.module) win.module = { exports: win.exports };

      let loadedWasmBase = "";
      let lastLoadErr = "";

      for (const mirror of mirrors) {
        try {
          await loadClassicScript(mirror.bundle);
          loadedWasmBase = mirror.wasm;
          break;
        } catch (e) {
          lastLoadErr = e instanceof Error ? e.message : String(e);
        }
      }

      if (!loadedWasmBase) {
        throw new Error(lastLoadErr || "CDN недоступен");
      }

      const modExports =
        (win.module as { exports?: Record<string, unknown> })?.exports ??
        (win.exports as Record<string, unknown>) ??
        win;

      const FilesetResolver = modExports.FilesetResolver as {
        forVisionTasks(wasmPath: string): Promise<unknown>;
      };
      const ObjectDetector = modExports.ObjectDetector as {
        createFromOptions(
          vision: unknown,
          options: Record<string, unknown>
        ): Promise<VisionObjectDetector>;
      };

      if (!FilesetResolver || !ObjectDetector) {
        throw new Error("Модуль ObjectDetector не экспортирован");
      }

      updateCrosshairVisual("loading", "ИИ: ЗАГРУЗКА МОДЕЛИ...");

      const vision = await FilesetResolver.forVisionTasks(loadedWasmBase);

      const modelUrls = [
        "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite",
        "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite",
      ];

      let modelBuffer: Uint8Array | null = null;
      for (const mUrl of modelUrls) {
        try {
          const resp = await fetch(mUrl);
          if (resp.ok) {
            const buf = await resp.arrayBuffer();
            modelBuffer = new Uint8Array(buf);
            break;
          }
        } catch {
          // пробуем следующее зеркало
        }
      }

      if (!modelBuffer) {
        throw new Error("Не скачана модель .tflite");
      }

      const detectorOptions = {
        runningMode: "VIDEO",
        scoreThreshold: 0.48,
        maxResults: 3,
        categoryAllowlist: ["person"],
      };

      try {
        personDetector = await ObjectDetector.createFromOptions(vision, {
          ...detectorOptions,
          baseOptions: {
            modelAssetBuffer: modelBuffer,
            delegate: "GPU",
          },
        });
      } catch {
        personDetector = await ObjectDetector.createFromOptions(vision, {
          ...detectorOptions,
          baseOptions: {
            modelAssetBuffer: modelBuffer,
            delegate: "CPU",
          },
        });
      }

      updateCrosshairVisual("false");
      startDetectorLoop();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("Ошибка детектора:", msg);
      personDetector = null;
      updateCrosshairVisual("error", msg.slice(0, 48));
    } finally {
      detectorInitPromise = null;
    }
  })();

  return detectorInitPromise;
}

/**
 * Выполняет один проход детекции с учётом выбранного режима качества.
 */
function runDetectionFrame(): { hit: boolean; confidence: number } {
  if (!personDetector || !cameraStream || video.readyState < 2 || video.videoWidth === 0) {
    return { hit: false, confidence: 0 };
  }

  try {
    const rawVw = video.videoWidth;
    const rawVh = video.videoHeight;

    let inputSource: HTMLVideoElement | HTMLCanvasElement = video;
    let srcW = rawVw;
    let srcH = rawVh;

    // В режиме "720p-resize" видео на экране остаётся 1280x720,
    // а в нейросеть подаётся уменьшенная копия (высота 360px с сохранением пропорций)
    if (cameraQualityMode === "720p-resize" && aiResizeCtx && rawVh > 360) {
      const scale = 360 / rawVh;
      srcW = Math.round(rawVw * scale);
      srcH = 360;
      if (aiResizeCanvas.width !== srcW || aiResizeCanvas.height !== srcH) {
        aiResizeCanvas.width = srcW;
        aiResizeCanvas.height = srcH;
      }
      aiResizeCtx.drawImage(video, 0, 0, srcW, srcH);
      inputSource = aiResizeCanvas;
    }

    const result = personDetector.detectForVideo(inputSource, performance.now());
    const detections = result.detections ?? [];
    if (!detections.length) return { hit: false, confidence: 0 };

    const rect = video.getBoundingClientRect();
    const centerX = srcW / 2;
    const centerY = srcH / 2;

    const videoAspect = srcW / srcH;
    const screenAspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : videoAspect;
    const visibleWidth = screenAspect < videoAspect ? srcH * screenAspect : srcW;
    const aimRadius = visibleWidth * 0.022;

    let bestScore = 0;

    for (const det of detections) {
      const box = det.boundingBox;
      const cat = det.categories?.[0];
      if (!box || !cat || cat.categoryName !== "person") continue;

      const areaRatio = (box.width * box.height) / (srcW * srcH);
      if (areaRatio < 0.015) continue;

      const padX = box.width * 0.14;
      const padTop = box.height * 0.03;
      const left = box.originX + padX;
      const right = box.originX + box.width - padX;
      const top = box.originY + padTop;
      const bottom = box.originY + box.height;

      const isInside =
        centerX + aimRadius >= left &&
        centerX - aimRadius <= right &&
        centerY + aimRadius >= top &&
        centerY - aimRadius <= bottom;

      if (isInside && cat.score > bestScore) {
        bestScore = cat.score;
      }
    }

    return { hit: bestScore > 0, confidence: bestScore };
  } catch {
    return { hit: false, confidence: 0 };
  }
}

/**
 * Непрерывный цикл анализа кадров через requestAnimationFrame.
 */
function detectorTick(): void {
  if (!inMatch || !personDetector) {
    detectorRafId = null;
    return;
  }

  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const { hit, confidence } = runDetectionFrame();
    const now = performance.now();

    if (hit) {
      currentTargetInCenter = true;
      currentConfidence = confidence;
      lastTargetSeenAt = now;
    } else if (now - lastTargetSeenAt <= TARGET_GRACE_MS) {
      currentTargetInCenter = true;
    } else {
      currentTargetInCenter = false;
      currentConfidence = 0;
    }

    updateCrosshairVisual(
      currentTargetInCenter ? "true" : "false",
      currentTargetInCenter ? `ЧЕЛОВЕК (${Math.round(currentConfidence * 100)}%)` : ""
    );
  }

  detectorRafId = window.requestAnimationFrame(detectorTick);
}

function startDetectorLoop(): void {
  stopDetectorLoop();
  lastVideoTime = -1;
  detectorRafId = window.requestAnimationFrame(detectorTick);
}

function stopDetectorLoop(): void {
  if (detectorRafId !== null) {
    window.cancelAnimationFrame(detectorRafId);
    detectorRafId = null;
  }
  currentTargetInCenter = false;
  currentConfidence = 0;
  lastTargetSeenAt = 0;
}
// ------------------------------------------------------------

function setStatus(message: string): void {
  statusEl.textContent = message;
}

function getName(): string {
  const name = nameInput.value.trim().replace(/\s+/g, " ").slice(0, 20);
  if (name.length < 2) throw new Error("Имя должно содержать минимум 2 символа.");
  return name;
}

function currentPlayer(): Player | undefined {
  return players.find((player) => player.id === myPlayerId);
}

function opponent(): Player | undefined {
  return players.find((player) => player.id !== myPlayerId);
}

function updateScoreboard(): void {
  const me = currentPlayer();
  const other = opponent();
  ownNameEl.textContent = me?.name ?? "Вы";
  opponentNameEl.textContent = other?.name ?? "Ожидание игрока";
  ownScoreEl.textContent = `${Math.max(0, me?.hp ?? 100)}`;
  opponentScoreEl.textContent = `${Math.max(0, other?.hp ?? 100)}`;
  const onCooldown = cooldownTimer !== null;
  tagBtn.disabled = !inMatch || !other || (other.hp ?? 0) <= 0 || onCooldown;
}

function showMatch(): void {
  lobby.style.display = "none";
  matchView.style.display = "block";
  endScreen.style.display = "none";
  inMatch = true;
  updateScoreboard();
  void startCamera();
}

function showLobby(message = ""): void {
  inMatch = false;
  if (cooldownTimer !== null) {
    window.clearTimeout(cooldownTimer);
    cooldownTimer = null;
  }
  matchView.style.display = "none";
  lobby.style.display = "flex";
  hitPrompt.style.display = "none";
  endScreen.style.display = "none";
  if (message) setStatus(message);
  stopDetectorLoop();
  stopCamera();
}

function clearRequestTimer(): void {
  if (requestTimer !== null) {
    window.clearTimeout(requestTimer);
    requestTimer = null;
  }
}

function hideHitPrompt(): void {
  hitPrompt.style.display = "none";
  requestId = null;
  clearRequestTimer();
}

async function startCamera(): Promise<void> {
  if (cameraStream) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraNote.textContent = "Камера недоступна на этом устройстве.";
    cameraNote.style.display = "block";
    return;
  }

  const isFast480 = cameraQualityMode === "480p-fast";
  const videoConstraints: MediaTrackConstraints = isFast480
    ? {
        facingMode: { ideal: "environment" },
        width: { ideal: 640, max: 960 },
        height: { ideal: 480, max: 720 },
        frameRate: { ideal: 30, max: 60 },
      }
    : {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 60 },
      };

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints,
    });
    cameraStream = stream;
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    cameraNote.style.display = "none";

    void initPersonDetector();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    cameraNote.textContent = `Не удалось включить камеру: ${reason}`;
    cameraNote.style.display = "block";
  }
}

function stopCamera(): void {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  video.srcObject = null;
}

function flashScreen(): void {
  document.body.classList.add("tag-flash");
  if (flashTimer !== null) window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    document.body.classList.remove("tag-flash");
    flashTimer = null;
  }, 520);
}

/**
 * Запускает лазерный луч ВСЕГДА (даже если прицел не на человеке).
 * Во время полёта луча можно подтвердить попадание.
 */
function launchLaserBeam(initialHit: boolean): { confirmHitDuringFlight: () => void } {
  const beam = document.createElement("div");
  beam.className = initialHit ? "laser-beam is-hit" : "laser-beam";
  matchView.appendChild(beam);

  let hitConfirmed = initialHit;

  beam.addEventListener("animationend", () => beam.remove(), { once: true });
  window.setTimeout(() => beam.remove(), BEAM_TRAVEL_MS + 140);

  return {
    confirmHitDuringFlight() {
      if (hitConfirmed) return;
      hitConfirmed = true;
      beam.classList.add("is-hit");
    },
  };
}

function triggerHitSpark(): void {
  if (!inMatch) return;
  const spark = document.createElement("div");
  spark.className = "hit-spark";
  matchView.appendChild(spark);
  spark.addEventListener("animationend", () => spark.remove(), { once: true });
  window.setTimeout(() => spark.remove(), 260);
}

function send(message: Record<string, unknown>): void {
  if (socket?.readyState !== WebSocket.OPEN) {
    setStatus("Нет соединения с сервером. Вернись в меню и подключись снова.");
    return;
  }
  socket.send(JSON.stringify(message));
}

function connect(): Promise<void> {
  if (socket?.readyState === WebSocket.OPEN) return Promise.resolve();
  if (socketPromise) return socketPromise;

  socketPromise = new Promise<void>((resolve, reject) => {
    setStatus("Подключение к игровому серверу…");
    const nextSocket = new WebSocket(SERVER_URL);
    socket = nextSocket;
    const timeout = window.setTimeout(() => {
      if (nextSocket.readyState === WebSocket.CONNECTING) {
        nextSocket.close();
        reject(new Error("Сервер не ответил. Проверь адрес и попробуй ещё раз."));
      }
    }, 15_000);

    nextSocket.onopen = () => {
      window.clearTimeout(timeout);
      setStatus("Соединение установлено.");
      resolve();
    };
    nextSocket.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Не удалось подключиться. Возможно, сервер ещё не запущен."));
    };
    nextSocket.onclose = () => {
      window.clearTimeout(timeout);
      if (socket === nextSocket) socket = null;
      socketPromise = null;
      if (inMatch) showLobby("Соединение закрыто. Подключись к комнате заново.");
    };
    nextSocket.onmessage = (event: MessageEvent<string>) => {
      let message: ServerMessage;
      try {
        const parsed: unknown = JSON.parse(event.data);
        if (!parsed || typeof parsed !== "object") return;
        message = parsed as ServerMessage;
      } catch {
        return;
      }
      handleServerMessage(message);
    };
  }).finally(() => {
    socketPromise = null;
  });

  return socketPromise;
}

function setPlayers(value: unknown): void {
  if (!Array.isArray(value)) return;
  players = value
    .filter((player): player is Player => {
      if (!player || typeof player !== "object") return false;
      const candidate = player as Partial<Player>;
      return typeof candidate.id === "string" && typeof candidate.name === "string";
    })
    .map((player) => ({
      ...player,
      hp: Math.max(0, Math.min(100, Number(player.hp) || 0)),
    }));
  updateScoreboard();
}

function showIncomingRequest(message: ServerMessage): void {
  const id = typeof message.requestId === "string" ? message.requestId : "";
  if (!id) return;
  hideHitPrompt();
  requestId = id;
  const attacker = typeof message.attackerName === "string" ? message.attackerName : "Другой игрок";
  promptText.textContent = `${attacker} отправил запрос на виртуальную метку. Подтверждаешь?`;
  hitPrompt.style.display = "flex";
  const timeout = Math.max(
    1000,
    Math.min(REQUEST_FALLBACK_TIMEOUT_MS, Number(message.timeoutMs) || REQUEST_FALLBACK_TIMEOUT_MS)
  );
  requestTimer = window.setTimeout(() => {
    if (requestId === id) {
      hideHitPrompt();
      setStatus("Время ответа истекло. Очки не изменились.");
    }
  }, timeout);
}

function handleServerMessage(message: ServerMessage): void {
  const type = String(message.type ?? "");
  switch (type) {
    case "connected":
      setStatus("Сервер готов.");
      break;
    case "room:created":
    case "room:joined": {
      const room = message.room as Record<string, unknown> | undefined;
      myPlayerId = typeof message.playerId === "string" ? message.playerId : myPlayerId;
      currentRoomId = typeof room?.id === "string" ? room.id : currentRoomId;
      if (currentRoomId) {
        roomInfo.textContent = `Код комнаты: ${currentRoomId}`;
        roomCodeEl.textContent = currentRoomId;
      }
      setStatus(
        type === "room:created"
          ? "Комната создана. Отправь её код второму игроку."
          : "Вошёл в комнату. Ожидаем начало матча…"
      );
      break;
    }
    case "room:update":
      setPlayers(message.players);
      break;
    case "game:start":
      setPlayers(message.players);
      showMatch();
      setStatus("Матч начался. Наведи прицел на игрока и нажми кнопку.");
      break;
    case "game:hit-request":
      showIncomingRequest(message);
      break;
    case "game:shot-sent":
      setStatus("Запрос отправлен. Ожидаем ответ второго игрока.");
      break;
    case "game:hit-declined":
      setStatus("Игрок отклонил запрос. Очки не изменились.");
      break;
    case "game:hit": {
      setPlayers(message.players);
      const targetId = String(message.targetId ?? "");
      if (targetId === myPlayerId) flashScreen();
      setStatus(
        targetId === myPlayerId
          ? "Метка подтверждена. Снято 20 очков."
          : "Второй игрок подтвердил виртуальную метку."
      );
      break;
    }
    case "game:state":
      setPlayers(message.players);
      break;
    case "game:end": {
      setPlayers(message.players);
      inMatch = false;
      if (cooldownTimer !== null) {
        window.clearTimeout(cooldownTimer);
        cooldownTimer = null;
      }
      stopDetectorLoop();
      const winnerId = String(message.winnerId ?? "");
      const winner = players.find((player) => player.id === winnerId);
      endText.textContent =
        winnerId === myPlayerId ? "ПОБЕДА" : winner ? `Победил ${winner.name}` : "МАТЧ ЗАВЕРШЁН";
      endScreen.style.display = "flex";
      tagBtn.disabled = true;
      break;
    }
    case "room:player-left":
      setStatus("Второй игрок вышел из комнаты.");
      setPlayers(players.filter((player) => player.id !== message.playerId));
      break;
    case "room:expired":
      currentRoomId = null;
      myPlayerId = null;
      players = [];
      showLobby("Комната закрылась из-за бездействия. Создай новую.");
      break;
    case "room:left":
      currentRoomId = null;
      myPlayerId = null;
      players = [];
      showLobby("Ты вышел из комнаты.");
      break;
    case "error":
      setStatus(String(message.message ?? "Ошибка сервера."));
      break;
  }
}

async function createRoom(): Promise<void> {
  try {
    const playerName = getName();
    await connect();
    send({ type: "room:create", playerName, mode: "duel" });
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Не удалось создать комнату.");
  }
}

async function joinRoom(roomId: string): Promise<void> {
  try {
    const playerName = getName();
    if (!/^\d{6}$/.test(roomId)) throw new Error("ID комнаты должен состоять из 6 цифр.");
    await connect();
    send({ type: "room:join", playerName, roomId });
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Не удалось войти в комнату.");
  }
}

async function searchRooms(): Promise<void> {
  const query = searchInput.value.trim();
  roomsList.replaceChildren();
  setStatus("Ищем свободные комнаты…");
  try {
    const response = await fetch(`${httpBase}/api/rooms?q=${encodeURIComponent(query)}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Ошибка поиска: HTTP ${response.status}`);
    const data = (await response.json()) as { rooms?: RoomSummary[] };
    const rooms = Array.isArray(data.rooms) ? data.rooms : [];
    if (!rooms.length) {
      setStatus("Свободных комнат не найдено. Можно создать свою.");
      return;
    }
    for (const room of rooms) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "room-result";
      button.textContent = `${room.hostName} · ${room.id} · ${room.players}/${room.maxPlayers}`;
      button.addEventListener("click", () => void joinRoom(room.id));
      roomsList.append(button);
    }
    setStatus(`Найдено комнат: ${rooms.length}. Нажми на нужную, чтобы войти.`);
  } catch (error) {
    setStatus(
      error instanceof Error
        ? `${error.message}. Если сервер спит, повтори поиск.`
        : "Не удалось выполнить поиск."
    );
  }
}

function sendTagRequest(): void {
  const now = Date.now();
  const other = opponent();

  if (!inMatch || !other || tagBtn.disabled || now - lastTagAt < SHOT_COOLDOWN_MS) {
    return;
  }

  lastTagAt = now;
  const targetId = other.id;

  tagBtn.disabled = true;
  if (cooldownTimer !== null) window.clearTimeout(cooldownTimer);
  cooldownTimer = window.setTimeout(() => {
    cooldownTimer = null;
    updateScoreboard();
  }, SHOT_COOLDOWN_MS);

  let hitDetected = currentTargetInCenter;

  // Луч вылетает ВСЕГДА, куда бы ты ни целился
  const beamCtrl = launchLaserBeam(hitDetected);

  // Во время полёта луча продолжаем проверять свежие кадры детектора
  const flightStartedAt = performance.now();
  const checkFlightInterval = window.setInterval(() => {
    if (!inMatch) {
      window.clearInterval(checkFlightInterval);
      return;
    }
    if (currentTargetInCenter) {
      hitDetected = true;
      beamCtrl.confirmHitDuringFlight();
    }
    if (performance.now() - flightStartedAt >= BEAM_TRAVEL_MS) {
      window.clearInterval(checkFlightInterval);
    }
  }, 16);

  window.setTimeout(() => {
    window.clearInterval(checkFlightInterval);
    if (!inMatch) return;

    if (hitDetected || currentTargetInCenter) {
      beamCtrl.confirmHitDuringFlight();
      triggerHitSpark();
      send({ type: "game:hit", targetId });
    }
  }, BEAM_TRAVEL_MS);
}

function answerRequest(confirmed: boolean): void {
  const id = requestId;
  if (!id) return;
  send({ type: "game:hit-confirm", requestId: id, confirmed });
  hideHitPrompt();
  setStatus(confirmed ? "Подтверждение отправлено." : "Запрос отклонён. Очки не изменятся.");
}

function leaveRoom(): void {
  hideHitPrompt();
  if (socket?.readyState === WebSocket.OPEN) send({ type: "game:leave" });
  currentRoomId = null;
  myPlayerId = null;
  players = [];
  showLobby("Ты вышел из комнаты.");
}

createBtn.addEventListener("click", () => void createRoom());
searchBtn.addEventListener("click", () => void searchRooms());
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void searchRooms();
});
nameInput.addEventListener("change", () => {
  try {
    localStorage.setItem("irl-tag-player-name", getName());
  } catch {
    /* storage optional */
  }
});
tagBtn.addEventListener("click", sendTagRequest);
acceptBtn.addEventListener("click", () => answerRequest(true));
declineBtn.addEventListener("click", () => answerRequest(false));
leaveBtn.addEventListener("click", leaveRoom);
backBtn.addEventListener("click", leaveRoom);
disclaimerBtn.addEventListener("click", () => {
  disclaimer.style.display = "none";
  try {
    localStorage.setItem("irl-tag-disclaimer-seen", "1");
  } catch {
    /* storage optional */
  }
});

try {
  nameInput.value = localStorage.getItem("irl-tag-player-name") ?? "";
  if (localStorage.getItem("irl-tag-disclaimer-seen") !== "1") disclaimer.style.display = "flex";
} catch {
  disclaimer.style.display = "flex";
}

roomInfo.textContent = "";
setStatus("Введи имя и создай комнату или найди свободную по имени/ID.");
window.addEventListener("pagehide", () => {
  stopDetectorLoop();
  stopCamera();
  clearRequestTimer();
  if (cooldownTimer !== null) {
    window.clearTimeout(cooldownTimer);
    cooldownTimer = null;
  }
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && inMatch && !cameraStream) void startCamera();
});
