require("dotenv").config();
const { nanoid } = require("nanoid");
const crypto = require("crypto");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");

// Подключение к MongoDB 
const clientPromise = MongoClient.connect(process.env.DB_URL, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

const hashPassword = (password) => {
  return crypto.createHash("sha256").update(password).digest("hex");
};

// Вспомогательная функция для получения коллекций
const getCollections = async () => {
  const client = await clientPromise;
  const db = client.db(); // база берётся из URL
  return {
    users: db.collection("users"),
    sessions: db.collection("sessions"),
    timers: db.collection("timers"),
  };
};

// _id
const withId = (doc) => {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id.toString(), ...rest };
};

// Создать нового пользователя
const createUser = async (username, password) => {
  const { users } = await getCollections();
  const hashed = hashPassword(password);
  const result = await users.insertOne({
    username,
    password: hashed,
  });
  return result.insertedId.toString();
};

// Поиск пользователя по username
const findUserByUsername = async (username) => {
  const { users } = await getCollections();
  const user = await users.findOne({ username });
  return withId(user);
};

// Поиск пользователя по id
const findUserById = async (id) => {
  const { users } = await getCollections();
  if (!ObjectId.isValid(id)) return null;
  const user = await users.findOne({ _id: new ObjectId(id) });
  return withId(user);
};
function getUserByCredentials(db, username, password) {
  return db
    .collection("users")
    .findOne({ name: username, password: hash(password.trim()) }, { name: 1, password: 0 })
    .then((user) => {
      user._id = user._id.toString();
      return user;
    });
}
// Создать новую сессию
const createSession = async (userId) => {
  const { sessions } = await getCollections();
  const sessionId = nanoid();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 дней
  await sessions.insertOne({
    user_id: new ObjectId(userId),
    session_id: sessionId,
    lastVisit: new Date(),
    expires_at: expiresAt,
  });
  return sessionId;
};

// Поиск сессии по session_id
const findSessionBySessionId = async (sessionId) => {
  const { sessions } = await getCollections();
  const session = await sessions.findOne({
    session_id: sessionId,
    expires_at: { $gt: new Date() },
  });
  return withId(session);
};

// Обновление времени последнего визита сессии
const updateSessionLastVisit = async (sessionId) => {
  const { sessions } = await getCollections();
  await sessions.updateOne(
    { session_id: sessionId },
    { $set: { lastVisit: new Date() } }
  );
};

// Удаление сессии
const deleteSession = async (sessionId) => {
  const { sessions } = await getCollections();
  await sessions.deleteOne({ session_id: sessionId });
};

// Создать новый таймер
const createTimer = async (userId, description) => {
  const { timers } = await getCollections();
  const newTimer = {
    user_id: new ObjectId(userId),
    description: description.trim(),
    start: Date.now(),
    isActive: true,
  };
  const result = await timers.insertOne(newTimer);
  return withId({ ...newTimer, _id: result.insertedId });
};

// Найти таймеры пользователя с возможной фильтрацией по isActive
const findTimersByUser = async (userId, isActive) => {
  const { timers } = await getCollections();
  if (!ObjectId.isValid(userId)) return [];

  const filter = { user_id: new ObjectId(userId) };
  if (isActive !== undefined) {
    const active = isActive === "true" || isActive === true;
    filter.isActive = active;
  }

  const timersList = await timers.find(filter).toArray();
  return timersList.map(withId);
};

// Остановить таймер
const stopTimer = async (timerId, userId) => {
  const { timers } = await getCollections();
  if (!ObjectId.isValid(timerId) || !ObjectId.isValid(userId)) return null;
console.log('Searching for timer with _id:', new ObjectId(timerId), 'user_id:', new ObjectId(userId));
  const timer = await timers.findOne({
    _id: new ObjectId(timerId),
    user_id: new ObjectId(userId),
  });
  if (!timer) return null;
  if (!timer.isActive) return withId(timer);

  const endTime = Date.now();
  const durationMs = endTime - timer.start;

  const result = await timers.findOneAndUpdate(
    { _id: new ObjectId(timerId) },
    {
      $set: {
        end: endTime,
        duration: durationMs,
        isActive: false,
      },
    },
    { returnDocument: "after" }
  );

  return withId(result.value);
};

module.exports = {
  createUser,
  findUserByUsername,
  findUserById,
  getUserByCredentials,
  createSession,
  findSessionBySessionId,
  updateSessionLastVisit,
  deleteSession,
  createTimer,
  findTimersByUser,
  stopTimer,
  hashPassword,
};