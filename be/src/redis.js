import Redis from "ioredis";

const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6379";
export const DB = Number(process.env.REDIS_DB || 0);

// Connection thường: chạy SET/GET/EVAL...
export const redis = new Redis(REDIS_URL, { db: DB });

// Connection RIÊNG cho subscribe. Một khi đã SUBSCRIBE, connection đó không
// chạy được lệnh thường nữa — ràng buộc của Redis pub/sub, nên phải tách.
export const sub = new Redis(REDIS_URL, { db: DB });

// Key cho session token. session:{token} -> "1", có TTL 30p.
export const tokenKey = (token) => `session:${token}`;
// Từ tên key suy ngược ra token (dùng khi nhận event expired).
export const tokenFromKey = (key) => {
  const m = /^session:(.+)$/.exec(key);
  return m ? m[1] : null;
};

export const TTL_SECONDS = Number(process.env.TTL_SECONDS || 30 * 60); // 30 phút

// Gia hạn (re-set) TTL chỉ khi token còn tồn tại. Trả 1 nếu gia hạn được, 0 nếu đã hết.
export const RENEW_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  return 1
end
return 0
`;

export async function pingOrExit() {
  try {
    await redis.ping();
  } catch (e) {
    console.error(
      `[redis] Không kết nối được ${REDIS_URL}. Chạy 'docker compose up -d' trước.\n`,
      e.message
    );
    process.exit(1);
  }
}
