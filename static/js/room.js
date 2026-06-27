/* =========================================================
   RAVE ROOM — клиентская логика комнаты
   ========================================================= */

const ROOM_ID = window.ROOM_ID;
const socket = io();

let username = "";
let suppressEvents = false;     // true пока применяем состояние с сервера (чтобы не уйти в эхо)
let currentVideoType = null;    // 'youtube' | 'vk' | 'direct' | null
let currentDirectUrl = null;
let currentYoutubeId = null;
let currentVkUrl = null;

let ytPlayer = null;
let ytApiReady = false;
let pendingYoutube = null;      // {videoId, time, playing} — если IFrame API ещё не загрузился

// ---------- DOM ----------
const nameModal = document.getElementById("nameModal");
const nameInput = document.getElementById("nameInput");
const nameSubmit = document.getElementById("nameSubmit");

const videoUrlInput = document.getElementById("videoUrlInput");
const setVideoBtn = document.getElementById("setVideoBtn");
const videoPlaceholder = document.getElementById("videoPlaceholder");
const directPlayer = document.getElementById("directPlayer");
const youtubePlayerEl = document.getElementById("youtubePlayer");
const embedPlayer = document.getElementById("embedPlayer");

const chatLog = document.getElementById("chatLog");
const chatInput = document.getElementById("chatInput");
const chatSendBtn = document.getElementById("chatSendBtn");

const userCountEl = document.getElementById("userCount");
const copyLinkBtn = document.getElementById("copyLinkBtn");

// ---------- вход в комнату ----------
function randomGuestName() {
  return "Гость" + Math.floor(1000 + Math.random() * 9000);
}

function enterRoom() {
  username = nameInput.value.trim().slice(0, 30) || randomGuestName();
  nameModal.style.display = "none";
  socket.emit("join", { room_id: ROOM_ID, username });
}

nameSubmit.addEventListener("click", enterRoom);
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") enterRoom();
});
nameInput.focus();

// ---------- чат ----------
function scrollChatToBottom() {
  chatLog.scrollTop = chatLog.scrollHeight;
}

function appendChatMessage(msg) {
  const row = document.createElement("div");
  row.className = "chat-msg";

  const time = document.createElement("span");
  time.className = "time";
  time.textContent = msg.time || "";

  const name = document.createElement("span");
  name.className = "name";
  name.textContent = msg.username + ":";

  const text = document.createElement("span");
  text.textContent = msg.text;

  row.append(time, name, text);
  chatLog.appendChild(row);
  scrollChatToBottom();
}

function appendSystemMessage(text) {
  const row = document.createElement("div");
  row.className = "chat-msg system";
  row.textContent = text;
  chatLog.appendChild(row);
  scrollChatToBottom();
}

function sendChatMessage() {
  const text = chatInput.value.trim();
  if (!text) return;
  socket.emit("chat_message", { room_id: ROOM_ID, text });
  chatInput.value = "";
}

chatSendBtn.addEventListener("click", sendChatMessage);
chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendChatMessage();
});

// ---------- ссылка на видео ----------
function extractYoutubeId(url) {
  const patterns = [
    /youtu\.be\/([^?&#]+)/,
    /youtube\.com\/watch\?v=([^?&#]+)/,
    /youtube\.com\/embed\/([^?&#]+)/,
    /youtube\.com\/shorts\/([^?&#]+)/,
  ];
  for (const re of patterns) {
    const m = url.match(re);
    if (m) return m[1];
  }
  return null;
}

function extractVkParams(url) {
  // примеры: vk.com/video-214518082_456239325, vk.com/group/video123_456
  const m = url.match(/vk\.com\/.*?video(-?\d+)_(\d+)/);
  if (!m) return null;
  return { oid: m[1], id: m[2] };
}

setVideoBtn.addEventListener("click", () => {
  const url = videoUrlInput.value.trim();
  if (!url) return;
  socket.emit("set_video", { room_id: ROOM_ID, url });
});
videoUrlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") setVideoBtn.click();
});

// ---------- управление плеерами ----------
function showYoutube() {
  videoPlaceholder.style.display = "none";
  directPlayer.style.display = "none";
  embedPlayer.style.display = "none";
  youtubePlayerEl.style.display = "block";
}
function showDirect() {
  videoPlaceholder.style.display = "none";
  youtubePlayerEl.style.display = "none";
  embedPlayer.style.display = "none";
  directPlayer.style.display = "block";
}
function showEmbed() {
  videoPlaceholder.style.display = "none";
  youtubePlayerEl.style.display = "none";
  directPlayer.style.display = "none";
  embedPlayer.style.display = "block";
}
function showPlaceholder() {
  directPlayer.style.display = "none";
  youtubePlayerEl.style.display = "none";
  embedPlayer.style.display = "none";
  videoPlaceholder.style.display = "block";
}

function withSuppressedEvents(fn) {
  suppressEvents = true;
  fn();
  setTimeout(() => { suppressEvents = false; }, 600);
}

function applyYoutubeState(videoId, time, playing) {
  if (!ytApiReady) {
    pendingYoutube = { videoId, time, playing };
    return;
  }
  showYoutube();
  if (!ytPlayer) {
    ytPlayer = new YT.Player("youtubePlayer", {
      videoId,
      playerVars: { controls: 1, modestbranding: 1, rel: 0 },
      events: {
        onReady: () => {
          currentYoutubeId = videoId;
          withSuppressedEvents(() => {
            ytPlayer.seekTo(time, true);
            playing ? ytPlayer.playVideo() : ytPlayer.pauseVideo();
          });
        },
        onStateChange: onYoutubeStateChange,
      },
    });
    return;
  }
  if (currentYoutubeId !== videoId) {
    currentYoutubeId = videoId;
    ytPlayer.loadVideoById(videoId, time);
    if (!playing) {
      // loadVideoById всегда запускает воспроизведение — ставим на пауза, если нужно
      setTimeout(() => withSuppressedEvents(() => ytPlayer.pauseVideo()), 300);
    }
    return;
  }
  withSuppressedEvents(() => {
    ytPlayer.seekTo(time, true);
    playing ? ytPlayer.playVideo() : ytPlayer.pauseVideo();
  });
}

function onYoutubeStateChange(event) {
  if (suppressEvents || !ytPlayer) return;
  if (event.data === YT.PlayerState.PLAYING) {
    socket.emit("video_action", { room_id: ROOM_ID, action: "play", time: ytPlayer.getCurrentTime() });
  } else if (event.data === YT.PlayerState.PAUSED) {
    socket.emit("video_action", { room_id: ROOM_ID, action: "pause", time: ytPlayer.getCurrentTime() });
  }
}

// глобальный колбэк, который вызывает сам скрипт youtube/iframe_api
window.onYouTubeIframeAPIReady = function () {
  ytApiReady = true;
  if (pendingYoutube) {
    const p = pendingYoutube;
    pendingYoutube = null;
    applyYoutubeState(p.videoId, p.time, p.playing);
  }
};

function applyDirectState(url, time, playing) {
  showDirect();
  if (currentDirectUrl !== url) {
    currentDirectUrl = url;
    directPlayer.src = url;
  }
  withSuppressedEvents(() => {
    directPlayer.currentTime = time;
    if (playing) {
      directPlayer.play().catch(() => {});
    } else {
      directPlayer.pause();
    }
  });
}

directPlayer.addEventListener("play", () => {
  if (suppressEvents) return;
  socket.emit("video_action", { room_id: ROOM_ID, action: "play", time: directPlayer.currentTime });
});
directPlayer.addEventListener("pause", () => {
  if (suppressEvents) return;
  socket.emit("video_action", { room_id: ROOM_ID, action: "pause", time: directPlayer.currentTime });
});
directPlayer.addEventListener("seeked", () => {
  if (suppressEvents) return;
  socket.emit("video_action", { room_id: ROOM_ID, action: "seek", time: directPlayer.currentTime });
});

// ---------- обработка состояния видео с сервера ----------
function applyVideoState(data) {
  currentVideoType = data.video_type;

  if (!data.video_url) {
    currentDirectUrl = null;
    currentYoutubeId = null;
    currentVkUrl = null;
    showPlaceholder();
    return;
  }

  if (data.video_type === "youtube") {
    const id = extractYoutubeId(data.video_url);
    if (!id) { showPlaceholder(); return; }
    applyYoutubeState(id, data.current_time || 0, data.is_playing);
  } else if (data.video_type === "vk") {
    const vk = extractVkParams(data.video_url);
    if (!vk) { showPlaceholder(); return; }
    if (currentVkUrl !== data.video_url) {
      currentVkUrl = data.video_url;
      embedPlayer.src = `https://vk.com/video_ext.php?oid=${vk.oid}&id=${vk.id}&hd=2`;
      appendSystemMessage("Видео VK не синхронизируется автоматически — договоритесь в чате, когда жать play");
    }
    showEmbed();
  } else {
    applyDirectState(data.video_url, data.current_time || 0, data.is_playing);
  }
}

function applyVideoAction(data) {
  // у VK нет публичного API управления плеером в iframe — play/pause/seek
  // там просто не пересылаем (каждый жмёт play в своём окне сам)
  if (currentVideoType === "vk") return;

  withSuppressedEvents(() => {
    if (currentVideoType === "youtube" && ytPlayer) {
      if (data.action === "play") {
        ytPlayer.seekTo(data.time, true);
        ytPlayer.playVideo();
      } else if (data.action === "pause") {
        ytPlayer.seekTo(data.time, true);
        ytPlayer.pauseVideo();
      } else if (data.action === "seek") {
        ytPlayer.seekTo(data.time, true);
      }
    } else if (currentVideoType === "direct") {
      directPlayer.currentTime = data.time;
      if (data.action === "play") directPlayer.play().catch(() => {});
      if (data.action === "pause") directPlayer.pause();
    }
  });
}

// ---------- socket.io события ----------
socket.on("video_state", applyVideoState);
socket.on("video_action", applyVideoAction);
socket.on("chat_history", (messages) => messages.forEach(appendChatMessage));
socket.on("chat_message", appendChatMessage);
socket.on("system_message", (data) => appendSystemMessage(data.text));
socket.on("user_count", (data) => { userCountEl.textContent = data.count; });

// ---------- копирование ссылки ----------
copyLinkBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(window.location.href);
    const original = copyLinkBtn.textContent;
    copyLinkBtn.textContent = "скопировано!";
    setTimeout(() => { copyLinkBtn.textContent = original; }, 1500);
  } catch {
    alert(window.location.href);
  }
});
