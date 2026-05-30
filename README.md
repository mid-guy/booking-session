# booking-session

Demo đúng **một** cơ chế: một session token sống **30 phút**, hết hạn thì server
**tự bắn event về client** (push-based qua SSE) — không cần client polling. Client
có thể **re-set** (gia hạn) khi còn sống.

BE và FE tách riêng.

## Mảnh ghép cốt lõi

| Yêu cầu | Cách làm |
|---|---|
| Token sống 30p rồi tự chết | Redis per-key TTL: `SET session:{token} 1 EX 1800`. Tự expire, không cần cron. |
| Server biết lúc token chết | Redis **keyspace notification** (`--notify-keyspace-events Ex`) bắn `__keyevent@0__:expired`. |
| Bắn event về client | Server `SUBSCRIBE` kênh expired → push xuống đúng client qua **SSE**. |
| Re-set (gia hạn) | Lua atomic: nếu key còn thì `EXPIRE` lại về 1800; nếu hết → `410 Gone`. |
| Còn bao lâu? | `TTL session:{token}` — point lookup, chính xác 100%. |

> Vì sao **không** dùng Bloom filter / bitmap cho việc này: cả hai không có
> per-element TTL và không bắt được sự kiện hết hạn. `EXISTS`/`TTL` + keyspace
> notification mới là công cụ khớp ràng buộc (point lookup, cần chính xác, auto-expire).

## API

| Method | Path | Mô tả |
|---|---|---|
| POST | `/session` | Tạo token, trả `{token, ttl}`. |
| POST | `/session/renew?token=` | Gia hạn về đủ TTL. `200` nếu còn sống, `410` nếu đã hết. |
| GET  | `/session/ttl?token=` | Số giây còn lại (`-2` = không tồn tại). |
| GET  | `/session/events?token=` | SSE stream: nhận `expired` / `renewed`. |

## Chạy

### Redis — chọn 1 trong 2

**Docker** (khi đã cài Docker Desktop):
```bash
docker compose up -d   # redis 7, đã bật --notify-keyspace-events Ex
```

**Hoặc brew (không cần Docker):**
```bash
redis-server --notify-keyspace-events Ex --daemonize yes --port 6379
```

### BE
```bash
cd be && npm install
npm start                       # TTL mặc định 1800s (30p)
# Test nhanh vòng đời với TTL ngắn:
TTL_SECONDS=5 npm start
```

### FE
Mở `fe/index.html` bằng trình duyệt (hoặc `npx serve fe`). Bấm **Tạo session** →
đợi hết hạn → thấy log `⬅ PUSH expired` và đồng hồ chuyển 🔥 *đã cook*.

## Đã verify
- Tạo token → `TTL` đếm ngược → hết hạn Redis tự xóa (`ttl: -2`).
- SSE client nhận `event: expired` ngay khi key hết hạn.
- Renew: token còn sống → TTL nhảy lại; token đã chết → `410 Gone`.

## Biến môi trường
`PORT` (3000) · `TTL_SECONDS` (1800) · `REDIS_URL` (`redis://127.0.0.1:6379`) · `REDIS_DB` (0)
