import http from "node:http";
import { randomUUID } from "node:crypto";
import {
  redis,
  sub,
  DB,
  tokenKey,
  tokenFromKey,
  TTL_SECONDS,
  RENEW_LUA,
  pingOrExit,
} from "./redis.js";

const PORT = Number(process.env.PORT || 3000);

// --- SSE hub: token -> Set<res> (1 token có thể mở nhiều tab) ---
const clients = new Map();

function addClient(token, res) {
  if (!clients.has(token)) clients.set(token, new Set());
  clients.get(token).add(res);
}
function removeClient(token, res) {
  const set = clients.get(token);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) clients.delete(token);
}
function pushTo(token, event, data) {
  const set = clients.get(token);
  if (!set) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(payload);
}

function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // CORS preflight (FE chạy origin riêng).
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    return res.end();
  }

  // 1) Tạo session token, sống TTL_SECONDS (mặc định 30p). Redis tự expire.
  if (req.method === "POST" && url.pathname === "/session") {
    const token = randomUUID();
    await redis.set(tokenKey(token), "1", "EX", TTL_SECONDS);
    return send(res, 201, { token, ttl: TTL_SECONDS });
  }

  // 2) Re-set: gia hạn TTL về đủ 30p, chỉ khi token còn sống.
  if (req.method === "POST" && url.pathname === "/session/renew") {
    const token = url.searchParams.get("token");
    if (!token) return send(res, 400, { error: "missing token" });
    const ok = await redis.eval(RENEW_LUA, 1, tokenKey(token), TTL_SECONDS);
    if (ok === 1) {
      pushTo(token, "renewed", { token, ttl: TTL_SECONDS });
      return send(res, 200, { token, ttl: TTL_SECONDS });
    }
    return send(res, 410, { error: "expired", token }); // 410 Gone: đã cook
  }

  // 3) Trạng thái còn lại (giây) — point lookup chính xác qua TTL.
  if (req.method === "GET" && url.pathname === "/session/ttl") {
    const token = url.searchParams.get("token");
    if (!token) return send(res, 400, { error: "missing token" });
    const ttl = await redis.ttl(tokenKey(token)); // -2 = không tồn tại
    return send(res, 200, { token, ttl, alive: ttl > 0 });
  }

  // 4) SSE stream: client lắng nghe event "expired" / "renewed" cho token của mình.
  if (req.method === "GET" && url.pathname === "/session/events") {
    const token = url.searchParams.get("token");
    if (!token) return send(res, 400, { error: "missing token" });

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ token })}\n\n`);
    addClient(token, res);

    // Heartbeat giữ connection sống (qua proxy hay bị cắt idle).
    const hb = setInterval(() => res.write(`: ping\n\n`), 15000);
    req.on("close", () => {
      clearInterval(hb);
      removeClient(token, res);
    });
    return;
  }

  send(res, 404, { error: "not found" });
});

// --- Nghe sự kiện key hết hạn từ Redis, push xuống đúng client ---
// Cần redis-server chạy với --notify-keyspace-events Ex (đã set trong compose).
async function startExpirySubscriber() {
  const channel = `__keyevent@${DB}__:expired`;
  await sub.subscribe(channel);
  sub.on("message", (_chan, key) => {
    const token = tokenFromKey(key);
    if (!token) return;
    console.log(`[expired] ${token} → push "expired" về client`);
    pushTo(token, "expired", { token, reason: "ttl", at: Date.now() });
  });
  console.log(`[redis] subscribed ${channel}`);
}

await pingOrExit();
await startExpirySubscriber();
server.listen(PORT, () =>
  console.log(`[be] http://localhost:${PORT}  (TTL=${TTL_SECONDS}s)`)
);
