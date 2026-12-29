# CDS Task 0.12-test

Addon Chrome/Edge/Cốc Cốc hỗ trợ theo dõi task CDS HCM, cảnh báo Telegram, tự hoàn thành theo %, tiện ích đăng nhập CAS và đồng bộ Cloudflare Worker + Vercel Relay chạy 24/7.

## Điểm mới ở 0.12-test

- **Chế độ chạy rõ ràng (tránh xung đột đóng trùng):** chọn 1 nơi chạy tự động duy nhất — **Trình duyệt (Local)** hoặc **Cloudflare Worker (24/7)**. Khi chọn Worker, addon ở trình duyệt chỉ đọc để hiển thị tiến độ và tự đẩy phiên CDS mới lên Worker.
- **Đóng ngay khi chạm ngưỡng % (mặc định):** tắt mặc định *Chờ đến ngày kết thúc* để task đóng ngay khi chạm ngưỡng (vd `99%`). Nếu bật *Chờ đến ngày kết thúc*, hệ thống so sánh đúng ngày ISO (`schedule_ed` / `DD/MM/YYYY`) và **tự tạm dừng bảo vệ ở ~98.5%** trước hạn để tránh chạy lố 100% giờ kế hoạch.
- **Chống trùng comment & xử lý trạng thái chuẩn CDS:** kiểm tra `GetTaskComment` trước khi gọi `AddTaskComment`; tự bật `DoingTask` trước `DoneTask` nếu task đang tạm dừng; nhận đúng cả `status_id = 10` (chờ đánh giá) và `status_id = 3` (đã đánh giá); tự gỡ task xong khỏi hàng đợi.
- **Ghi chú riêng & ETA:** hỗ trợ sắp xếp hàng đợi (`↑`/`↓`), ghi chú hoàn thành riêng theo từng task (biến mẫu `{{code}}`, `{{task_name}}`), hiển thị thời gian dự kiến chạm ngưỡng (ETA), cảnh báo mốc `80% / 90% / 95%` trên cả Local lẫn Worker.
- **Tự quét & tự chạy task mới khi rảnh:** báo Telegram khi có task mới được giao (`notifyNewTasks`, mặc định bật) và tùy chọn **Tự chạy task mới được giao khi không có task nào đang chạy** (`autoStartNew`, ưu tiên hàng đợi đã tick trước).
- **Khắc phục lỗi Cloudflare `HTTP 530 / error 1016` bằng Vercel Relay (`vercel-relay/`):** hỗ trợ chuyển tiếp lời gọi `api_cds.hcmict.io` qua Vercel Functions (zero-dependency Node.js) có xác thực hằng thời gian `X-Relay-Key`.
- **Bền vững với giới hạn 10 req/s & CAS OTP:** retry tự động HTTP `429`, chuẩn hóa Unicode NFC cho `GetTaskLog`, tự đồng bộ `cdsToken` ngay khi đăng nhập `cds.hcmict.io` (không cần F5), giữ lại token `execution` mới nếu nhập nhầm OTP, khung giờ yên tĩnh `21:00–07:00` và cooldown chống spam OTP/lỗi.
- **Giao diện gọn 2 tab (`Task` + `Cloudflare`), phân màu theo trạng thái:** bỏ tab `Script` và bỏ quyền `userScripts` (không cần bật *"Cho phép user script"*); tích hợp sẵn **tự điền Email VNPT** và **tự focus ô OTP** trên trang CAS (`cas-helper.js`). Task đã hoàn thành hiển thị màu xanh lá ngọc `✓ Hoàn thành` + nút `✓ Đã xong` (tự xếp xuống dưới), task đang chạy màu xanh dương (thanh tiến độ vàng khi ≥80%, đỏ khi ≥95%), tạm dừng màu vàng cam, chưa bắt đầu màu tím nhạt.
- **Bảo mật & UI:** xác thực hằng thời gian `SYNC_KEY`, bảo vệ webhook Telegram bằng `secret_token`, thanh thông báo dùng chung trên mọi tab, bảng trạng thái Worker chi tiết (`/admin/status`), và bộ logo/icon CDS Task mới.

## 2 tab chính

- **Task:** danh sách task đang thực hiện & đã xong (phân màu rõ theo trạng thái, bộ lọc `Tất cả / Đang chạy / Hàng đợi / Đã xong`), nút Chạy/Dừng từng task, tick đưa vào hàng đợi theo thứ tự (có `↑`/`↓`), ghi chú riêng (`✎`), ETA chạm ngưỡng, nút **Gỡ khóa đóng**.
- **Cloudflare:** đồng bộ cấu hình/hàng đợi/phiên CDS lên Worker riêng, kiểm tra trạng thái Worker chi tiết (`/admin/status`), đẩy phiên CDS thủ công và đặt webhook Telegram kèm `secret_token`.

## Tải addon

- Chrome: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Chrome.zip
- Edge: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Edge.zip
- Cốc Cốc: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-CocCoc.zip

Giải nén ZIP, mở trang extensions của trình duyệt, bật **Developer mode**, chọn **Load unpacked** và chọn thư mục vừa giải nén.

## Mỗi người tự tạo Worker riêng

Không dùng chung Worker của người khác. Mỗi người tự tạo Worker trên tài khoản Cloudflare của mình, vì Worker giữ cấu hình, hàng đợi và phiên CDS/Telegram riêng trong KV `STATE`.

### Cách 1: Copy-paste trên Cloudflare Dashboard

1. Vào **Cloudflare → Workers & Pages → Create Worker**, đặt tên tùy ý (vd `cds-task`).
2. Mở `worker/worker.js` trong repo này, chép toàn bộ nội dung dán đè code mẫu rồi **Deploy**. (File này tự chứa 100%, không cần npm.)
3. Tạo KV namespace (vd `cds-task-state`), vào **Settings → Bindings**, thêm binding tên đúng là `STATE` trỏ tới KV vừa tạo.
4. Vào **Settings → Variables and secrets**, thêm secret bắt buộc:
   - `SYNC_KEY`: chuỗi bí mật dài, khó đoán (trùng với ô *Sync key* trong addon).
   - **Khuyến nghị đặt trong Secrets** (Worker ưu tiên Secrets hơn giá trị đồng bộ từ addon): `CDS_USERNAME` (Email đăng nhập VNPT), `CDS_PASSWORD` (Mật khẩu VNPT), `CDS_USER_ID`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
   - **Tùy chọn:** `TG_WEBHOOK_SECRET`, `CDS_API_KEY`.
5. Vào **Settings → Triggers**, thêm Cron Trigger `* * * * *`.
6. Mở `https://<ten-worker>.<tai-khoan>.workers.dev/health` thấy `{"ok":true,...,"version":"0.12-test"}` là Worker đã chạy.

### Cách 2: Deploy bằng Wrangler CLI (`worker/wrangler.jsonc`)

File `worker/wrangler.jsonc` đã cấu hình sẵn `compatibility_date`, Cron `* * * * *`, và `observability` (Workers Logs & Traces):

```bash
cd worker
npx wrangler kv namespace create STATE
# Dán id KV vừa tạo vào worker/wrangler.jsonc
npx wrangler secret put SYNC_KEY
npx wrangler secret put CDS_USERNAME
npx wrangler secret put CDS_PASSWORD
npx wrangler secret put CDS_USER_ID
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler deploy
```

## Khắc phục lỗi `HTTP 530 / error code: 1016` trên Cloudflare Worker (Vercel Relay)

Tên miền `api_cds.hcmict.io` có dấu gạch dưới (`_`) và đứng sau Cloudflare, nên `fetch()` trực tiếp từ Cloudflare Workers có thể trả về **`HTTP 530: error code: 1016`**. Thư mục `vercel-relay/` giải quyết triệt để lỗi này:

1. Deploy thư mục `vercel-relay/` lên Vercel (qua GitHub Import chọn **Root Directory = `vercel-relay`** hoặc `npx vercel --prod` bên trong `vercel-relay/`).
2. Thêm biến môi trường **`RELAY_KEY`** (khuyến nghị đặt trùng với `SYNC_KEY` của Worker) rồi Redeploy.
3. Mở `https://<ten-app>.vercel.app/api/health` thấy `{"ok":true,"service":"cds-vercel-relay",...}` là xong.
4. Trong addon → **⚙ Cấu hình → Cloudflare Worker**, dán `https://<ten-app>.vercel.app/api/cds` vào ô **URL Relay Vercel** (hoặc đặt secret `CDS_API_BASE` + `CDS_RELAY_KEY` trên Cloudflare Worker) → bấm **Lưu + đồng bộ Cloudflare**.

## Kết nối addon & Telegram

1. Mở addon, bấm biểu tượng bánh răng **⚙** để cấu hình:
   - Chọn **Chế độ chạy tự động** (*Trình duyệt (Local)* hoặc *Cloudflare Worker (24/7)*).
   - Điền *Email đăng nhập VNPT*, *Mật khẩu VNPT*, *CDS User ID*, *Bot token*, *Chat ID* (có thể để trống các trường đã đặt trong Cloudflare Secrets).
   - Điền *Worker URL* và *Sync key* (trùng `SYNC_KEY`).
2. Bấm **Lưu + đồng bộ Cloudflare**. Nếu đang đăng nhập sẵn `cds.hcmict.io`, addon tự gửi kèm phiên CDS sang Worker.
3. Ở tab **Cloudflare**, bấm **Đặt webhook Telegram** (addon tự tạo và đồng bộ `secret_token` lên Worker rồi gọi Telegram `setWebhook` kèm `secret_token`).

## Lệnh Telegram 2 chiều

Khi đã đặt webhook Telegram, bạn có thể nhắn trực tiếp cho bot:

| Lệnh | Tác dụng |
|---|---|
| `OTP 123456` | Gửi mã OTP sau khi Worker yêu cầu đăng nhập lại |
| `/login` | Chủ động khởi tạo đăng nhập CAS xin OTP mới |
| `/status` | Xem danh sách task đang thực hiện, %, giờ và ETA |
| `/start <mã>` | Chạy task theo mã hoặc ID (không toggle nhầm nếu đang chạy) |
| `/pause <mã>` | Tạm dừng task theo mã hoặc ID |
| `/done <mã>` | Ghi nội dung và báo hoàn thành task ngay |
| `/help` | Hiện danh sách lệnh |

*Lưu ý bảo mật:* không dán Worker URL của người khác, không chia sẻ `SYNC_KEY`, bot token, mật khẩu VNPT hay file HAR chứa dữ liệu phiên.
