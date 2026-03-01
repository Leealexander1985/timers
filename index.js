require("dotenv").config();
const express = require("express");
const nunjucks = require("nunjucks");
const cookieParser = require("cookie-parser");
const http = require("http");
const WebSocket = require("ws");
const functions = require('./functions');
const { URLSearchParams } = require("url");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const clients = new Map();

nunjucks.configure("views", {
  autoescape: true,
  express: app,
  tags: {
    blockStart: "[%",
    blockEnd: "%]",
    variableStart: "[[",
    variableEnd: "]]",
    commentStart: "[#",
    commentEnd: "#]",
  },
});

app.set("view engine", "njk");

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static("public"));

wss.on("connection", async (ws, req) => {
  const urlParam = new URLSearchParams(req.url.slice(1));
    const sessionId = urlParam.get("sessionId");
    if(!sessionId) {
      ws.close(1008, "No sessionId!");
      return;
    }
    try {
    const session = await functions.findSessionBySessionId(sessionId);
    if (!session) {
      ws.close(1008, "Invalid session");
      return;
    }

    const userId = session.user_id.toString();
    await functions.updateSessionLastVisit(sessionId);

    // Сохраняем соединение
    if (!clients.has(userId)) {
      clients.set(userId, new Set());
    }
    clients.get(userId).add(ws);

    // Отправляем all_timers
    const allTimers = await getAllTimers(userId);
    ws.send(JSON.stringify({ type: "all_timers", data: allTimers }));

    // Обработка закрытия соединения
    ws.on("close", () => {
      const userSockets = clients.get(userId);
      if (userSockets) {
        userSockets.delete(ws);
        if (userSockets.size === 0) {
          clients.delete(userId);
        }
      }
    });

    // Обработка ошибок
    ws.on("error", console.error);
  } catch (err) {
    console.error("WebSocket auth error:", err);
    ws.close(1011, "Internal server error");
  }
});

// Вспомогательная функция для получения всех таймеров пользователя (с progress для активных)
async function getAllTimers(userId) {
  const timers = await functions.findTimersByUser(userId); // без фильтра = все
  return timers.map((timer) => {
    const t = {
      id: timer.id,
      description: timer.description,
      start: Number(timer.start),
      isActive: timer.isActive,
      userId: timer.user_id,
    };
    if (t.isActive) {
      t.progress = Date.now() - t.start;
    } else {
      t.end = timer.end ? new Date(timer.end).getTime() : null;
      t.duration = timer.duration || null;
    }
    return t;
  });
}

// Вспомогательная функция для получения активных таймеров с progress
async function getActiveTimers(userId) {
  const timers = await functions.findTimersByUser(userId, true); // только активные
  return timers.map((timer) => ({
    id: timer.id,
    description: timer.description,
    start: Number(timer.start),
    progress: Date.now() - Number(timer.start),
    isActive: true,
    userId: timer.user_id,
  }));
}

// Отправка сообщения всем сокетам конкретного пользователя
function broadcastToUser(userId, message) {
  const userSockets = clients.get(userId);
  if (!userSockets) return;
  const messageStr = JSON.stringify(message);
  userSockets.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(messageStr);
    }
  });
}

// Периодическая отправка active_timers раз в секунду
setInterval(async () => {
  for (const [userId, sockets] of clients.entries()) {
    try {
      const activeTimers = await getActiveTimers(userId);
      if (activeTimers.length > 0) {
        broadcastToUser(userId, { type: "active_timers", data: activeTimers });
      }
    } catch (err) {
      console.error(`Error sending active timers to user ${userId}:`, err);
    }
  }
}, 1000);


// Проверка сессии (middleware)
app.use(async (req, res, next) => {
  const sessionId = req.cookies?.sessionId;
  if (sessionId) {
    try {
      const session = await functions.findSessionBySessionId(sessionId);
      if (session) {
        // Обновляем lastVisit
        await functions.updateSessionLastVisit(sessionId);
        // Находим пользователя (преобразуем ObjectId в строку)
        const user = await functions.findUserById(session.user_id.toString());
        if (user) {
          req.user = user;
        }
      }
    } catch (err) {
      console.error("Session middleware error:", err);
    }
  }
  next();
});

const requireAuth = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
};

app.get("/", (req, res) => {
  res.render("index", {
    user: req.user,
    sessionId: req.cookies?.sessionId,
    authError: req.query.authError === "true" ? "Wrong username or password" : req.query.authError,
  });
});

// Регистрация нового пользователя
app.post("/signup", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.redirect("/?authError=Username%20and%20password%20are%20required");
    }
    if (username.length < 3) {
      return res.redirect("/?authError=Username%20must%20be%20at%20least%203%20characters");
    }
    if (password.length < 3) {
      return res.redirect("/?authError=Password%20must%20be%20at%20least%203%20characters");
    }

    const userExists = await functions.findUserByUsername(username);
    if (userExists) {
      return res.redirect("/?authError=Username%20already%20exists");
    }

    const userId = await functions.createUser(username, password);
    const sessionId = await functions.createSession(userId);

    res.cookie("sessionId", sessionId, {
      httpOnly: true,
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 дней
    });

    res.redirect("/");
  } catch (error) {
    console.error("Signup error:", error);
    res.redirect("/?authError=Registration%20failed");
  }
});

// Вход
app.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.redirect("/?authError=Username%20and%20password%20are%20required");
    }

   /* const user = await functions.findUserByUsername(username);
    if (!user) {
      return res.redirect("/?authError=true");
    }*/
    const user = await functions.findUserByCredentials(username, password);
    if (!user) {
      return res.redirect("/?authError=true");
    }
    const hashedInput = functions.hashPassword(password);
    if (user.password !== hashedInput) {
      return res.redirect("/?authError=true");
    }

    const sessionId = await functions.createSession(user.id);
    res.cookie("sessionId", sessionId, {
      httpOnly: true,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });

    res.redirect("/");
  } catch (error) {
    console.error("Login error:", error);
    res.redirect("/?authError=Login%20failed");
  }
});

// Выход
app.post("/logout", async (req, res) => {
  const sessionId = req.cookies?.sessionId;
  if (sessionId) {
    await functions.deleteSession(sessionId);
  }
  res.clearCookie("sessionId");
  res.redirect("/");
});

app.get("/logout", async (req, res) => {
  const sessionId = req.cookies?.sessionId;
  if (sessionId) {
    await functions.deleteSession(sessionId);
  }
  res.clearCookie("sessionId");
  res.redirect("/");
});

// Получение таймеров пользователя
app.get("/api/timers", requireAuth, async (req, res) => {
  try {
    const { isActive } = req.query;
    let userTimers = await functions.findTimersByUser(req.user.id, isActive);

    const timersWithProgress = userTimers.map((timer) => {
      const t = {
        id: timer.id,
        description: timer.description,
        start: Number(timer.start),
        isActive: timer.isActive,
        userId: timer.user_id,
      };
      if (t.isActive) {
        t.progress = Date.now() - t.start;
      } else {
        t.end = timer.end ? new Date(timer.end).getTime() : null;
        t.duration = timer.duration || null; // уже в миллисекундах
      }
      return t;
    });

    res.json(timersWithProgress);
  } catch (error) {
    console.error("Error fetching timers:", error);
    res.status(500).send("Internal server error");
  }
});

// Создание нового таймера
app.post("/api/timers", requireAuth, async (req, res) => {
  try {
    const { description } = req.body;

    if (!description || description.trim() === "") {
      return res.status(400).json({ error: "Description is required" });
    }

    const newTimer = await functions.createTimer(req.user.id, description.trim());
    res.status(201).json({ ...newTimer, progress: 0 });
  } catch (error) {
    console.error("Error creating timer:", error);
    res.status(500).send("Internal server error");
  }
});

// Остановка таймера
app.post("/api/timers/:id/stop", requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    console.log(`Stop request: timerId=${id}, userId=${req.user.id}`);
    const stoppedTimer = await functions.stopTimer(id, req.user.id);
    if (!stoppedTimer) {
      console.log(`Timer ${id} not found or not owned by user ${req.user.id}`);
      return res.status(404).json({ error: "Timer not found" });
    }
    res.json(stoppedTimer);
  } catch (error) {
    console.error("Error stopping timer:", error);
    res.status(500).send("Internal server error");
  }
});

const port = process.env.PORT || 3000;
//app.listen(port, () => {
server.listen(port, () => {
  console.log(`  Listening on http://localhost:${port}`);
  console.log('WebSocket server is running');
});