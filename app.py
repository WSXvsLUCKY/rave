"""
RAVE ROOM — совместный просмотр видео + чат.
Без регистрации: комната создаётся на лету, ссылка — единственный "пароль".
Состояние хранится в памяти процесса (никакой базы данных).
"""

import random
import re
import string
import time
from datetime import datetime

from flask import Flask, render_template, redirect, url_for, request
from flask_socketio import SocketIO, join_room, leave_room, emit

app = Flask(__name__)
app.config["SECRET_KEY"] = "rave-secret-change-me"
# async_mode="threading" + пакет simple-websocket (см. requirements.txt) —
# даёт полноценный WebSocket без eventlet/gevent и их проблем с компиляцией
# C-расширений на новых версиях Python. Под gunicorn используем воркер
# "gthread" (см. README, раздел "продакшен").
socketio = SocketIO(app, async_mode="threading")

# rooms[room_id] = {
#     "video_url":  str | None,
#     "video_type": "youtube" | "direct" | None,
#     "is_playing": bool,
#     "current_time": float,   # позиция видео (сек) на момент last_update
#     "last_update": float,    # time.time() последнего изменения состояния
#     "users": {sid: username},
#     "messages": [{"username", "text", "time"}, ...],
# }
rooms = {}

ROOM_ID_ALPHABET = string.ascii_lowercase + string.digits
MAX_CHAT_HISTORY = 100


def generate_room_id(length=6):
    while True:
        rid = "".join(random.choice(ROOM_ID_ALPHABET) for _ in range(length))
        if rid not in rooms:
            return rid


def empty_room():
    return {
        "video_url": None,
        "video_type": None,
        "is_playing": False,
        "current_time": 0.0,
        "last_update": time.time(),
        "users": {},
        "messages": [],
    }


VK_VIDEO_RE = re.compile(r"vk\.com/.*?video(-?\d+)_(\d+)")


def detect_video_type(url: str) -> str:
    low = url.lower()
    if "youtube.com" in low or "youtu.be" in low:
        return "youtube"
    if VK_VIDEO_RE.search(low):
        return "vk"
    return "direct"


def live_current_time(r: dict) -> float:
    """Текущая позиция плеера с учётом времени, прошедшего с last_update."""
    if r["is_playing"]:
        return r["current_time"] + (time.time() - r["last_update"])
    return r["current_time"]


# ---------- HTTP-маршруты ----------

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/create_room", methods=["POST"])
def create_room():
    room_id = generate_room_id()
    rooms[room_id] = empty_room()
    return redirect(url_for("room", room_id=room_id))


@app.route("/join", methods=["POST"])
def join_by_code():
    code = (request.form.get("room_code") or "").strip().lower()
    if not code:
        return redirect(url_for("index"))
    return redirect(url_for("room", room_id=code))


@app.route("/room/<room_id>")
def room(room_id):
    room_id = room_id.lower()
    if room_id not in rooms:
        # Заходим по ссылке в комнату, которой ещё нет (например, после
        # перезапуска сервера) — создаём её, чтобы ссылка не "умирала".
        rooms[room_id] = empty_room()
    return render_template("room.html", room_id=room_id)


# ---------- WebSocket-события ----------

@socketio.on("join")
def on_join(data):
    room_id = (data.get("room_id") or "").lower()
    username = (data.get("username") or "Гость").strip()[:30] or "Гость"

    if room_id not in rooms:
        rooms[room_id] = empty_room()

    join_room(room_id)
    r = rooms[room_id]
    r["users"][request.sid] = username

    # новому участнику — текущее состояние видео и историю чата
    emit("video_state", {
        "video_url": r["video_url"],
        "video_type": r["video_type"],
        "is_playing": r["is_playing"],
        "current_time": live_current_time(r),
    })
    emit("chat_history", r["messages"][-50:])
    emit("joined", {"username": username})

    emit("system_message", {"text": f"{username} присоединился к комнате"}, room=room_id)
    emit("user_count", {"count": len(r["users"])}, room=room_id)


@socketio.on("disconnect")
def on_disconnect():
    sid = request.sid
    for room_id, r in list(rooms.items()):
        if sid in r["users"]:
            username = r["users"].pop(sid)
            emit("system_message", {"text": f"{username} вышел из комнаты"}, room=room_id)
            emit("user_count", {"count": len(r["users"])}, room=room_id)
            leave_room(room_id)


@socketio.on("chat_message")
def on_chat_message(data):
    room_id = (data.get("room_id") or "").lower()
    text = (data.get("text") or "").strip()[:500]
    if room_id not in rooms or not text:
        return
    r = rooms[room_id]
    username = r["users"].get(request.sid, "Гость")
    msg = {
        "username": username,
        "text": text,
        "time": datetime.now().strftime("%H:%M"),
    }
    r["messages"].append(msg)
    r["messages"] = r["messages"][-MAX_CHAT_HISTORY:]
    emit("chat_message", msg, room=room_id)


@socketio.on("set_video")
def on_set_video(data):
    room_id = (data.get("room_id") or "").lower()
    url = (data.get("url") or "").strip()
    if room_id not in rooms or not url:
        return
    r = rooms[room_id]
    r["video_url"] = url
    r["video_type"] = detect_video_type(url)
    r["is_playing"] = False
    r["current_time"] = 0.0
    r["last_update"] = time.time()

    username = r["users"].get(request.sid, "Гость")
    emit("video_state", {
        "video_url": r["video_url"],
        "video_type": r["video_type"],
        "is_playing": r["is_playing"],
        "current_time": r["current_time"],
    }, room=room_id)
    emit("system_message", {"text": f"{username} включил(а) новое видео"}, room=room_id)


@socketio.on("video_action")
def on_video_action(data):
    """data: {room_id, action: 'play' | 'pause' | 'seek', time: float}"""
    room_id = (data.get("room_id") or "").lower()
    if room_id not in rooms:
        return
    r = rooms[room_id]
    action = data.get("action")
    t = float(data.get("time", r["current_time"]))

    if action == "play":
        r["is_playing"] = True
        r["current_time"] = t
        r["last_update"] = time.time()
    elif action == "pause":
        r["is_playing"] = False
        r["current_time"] = t
        r["last_update"] = time.time()
    elif action == "seek":
        r["current_time"] = t
        r["last_update"] = time.time()
    else:
        return

    # пересылаем действие остальным участникам комнаты (не себе — иначе будет эхо)
    emit("video_action", {"action": action, "time": t}, room=room_id, include_self=False)


if __name__ == "__main__":
    print(" * RAVE ROOM запущен — открой http://localhost:5000")
    socketio.run(app, host="0.0.0.0", port=5000, debug=True, allow_unsafe_werkzeug=True)
