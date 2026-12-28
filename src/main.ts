import "./style.css";

const SERVER_URL = "wss://shooter-easy.onrender.com/ws";
const REQUEST_FALLBACK_TIMEOUT_MS = 10_000;
const SHOT_COOLDOWN_MS = 290;
const BEAM_TRAVEL_MS = 100;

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
  detectForVideo(video: HTMLVideoElement, timestamp: number): DetectionResult;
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
  transition: "border-color 0.12s ease, transform 0.12s ease",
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

// --- Детектор человека строго по центру кадра (COCO ObjectDetector: class "person") ---
let personDetector: VisionObjectDetector | null = null;
let detectorInitPromise: Promise<void> | null = null;
let detectorLoopTimer: number | null = null;
let currentTargetInCenter = false;

function updateCrosshairVisual(
  state: "loading" | "error" | "true" | "false",
  detail = ""
): void {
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

      personDetector = await ObjectDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetBuffer: modelBuffer,
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        scoreThreshold: 0.55,
        maxResults: 5,
        categoryAllowlist: ["person"],
      });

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
 * Проверяет, находится ли реальный человек в центре кадра.
 * Учитывает кроп при object-fit: cover и сужает рамку силуэта по краям.
 */
function detectPersonInCenter(): { hit: boolean; confidence: number } {
  if (!personDetector || !cameraStream || video.readyState < 2 || video.videoWidth === 0) {
    return { hit: false, confidence: 0 };
  }

  try {
    const result = personDetector.detectForVideo(video, performance.now());
    const detections = result.detections ?? [];
    if (!detections.length) return { hit: false, confidence: 0 };

    const vw = video.videoWidth;
    const vh = video.videoHeight;

    const centerX = vw / 2;
    const centerY = vh / 2;
    const aimRadius = vw * 0.015;

    let bestScore = 0;

    for (const det of detections) {
      const box = det.boundingBox;
      const cat = det.categories?.[0];
      if (!box || !cat || cat.categoryName !== "person") continue;

      const areaRatio = (box.width * box.height) / (vw * vh);
      if (areaRatio < 0.025) continue;

      const padX = box.width * 0.12;
      const left = box.originX + padX;
      const right = box.originX + box.width - padX;
      const top = box.originY;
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

function startDetectorLoop(): void {
  stopDetectorLoop();
  detectorLoopTimer = window.setInterval(() => {
    if (!inMatch || !personDetector) return;
    const { hit, confidence } = detectPersonInCenter();
    currentTargetInCenter = hit;
    updateCrosshairVisual(
      hit ? "true" : "false",
      hit ? `ЧЕЛОВЕК (${Math.round(confidence * 100)}%)` : ""
    );
  }, 120);
}

function stopDetectorLoop(): void {
  if (detectorLoopTimer !== null) {
    window.clearInterval(detectorLoopTimer);
    detectorLoopTimer = null;
  }
  currentTargetInCenter = false;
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
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24, max: 30 },
      },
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

function spawnLaserBeam(isHit: boolean): void {
  const beam = document.createElement("div");
  beam.className = isHit ? "laser-beam is-hit" : "laser-beam";
  matchView.appendChild(beam);

  beam.addEventListener("animationend", () => beam.remove(), { once: true });
  window.setTimeout(() => beam.remove(), 250);

  if (isHit) {
    window.setTimeout(() => {
      if (!inMatch) return;
      const spark = document.createElement("div");
      spark.className = "hit-spark";
      matchView.appendChild(spark);
      spark.addEventListener("animationend", () => spark.remove(), { once: true });
      window.setTimeout(() => spark.remove(), 260);
    }, BEAM_TRAVEL_MS);
  }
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

  tagBtn.disabled = true;
  if (cooldownTimer !== null) window.clearTimeout(cooldownTimer);
  cooldownTimer = window.setTimeout(() => {
    cooldownTimer = null;
    updateScoreboard();
  }, SHOT_COOLDOWN_MS);

  const { hit, confidence } = detectPersonInCenter();
  currentTargetInCenter = hit;
  updateCrosshairVisual(
    hit ? "true" : "false",
    hit ? `ЧЕЛОВЕК (${Math.round(confidence * 100)}%)` : ""
  );

  spawnLaserBeam(hit);

  if (hit) {
    const targetId = other.id;
    window.setTimeout(() => {
      if (!inMatch) return;
      send({ type: "game:hit", targetId });
    }, BEAM_TRAVEL_MS);
  }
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
