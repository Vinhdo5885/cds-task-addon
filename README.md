# CDS Task 0.12-test

Addon Chrome/Edge/Cốc Cốc hỗ trợ theo dõi task CDS HCM, cảnh báo Telegram, tự hoàn thành theo %, tiện ích đăng nhập CAS và chạy 24/7 **100% trên Vercel** (không cần Cloudflare Worker hay proxy trung gian).

## Điểm mới ở 0.12-test

- **100% Vercel Server 24/7 (`vercel-server/`):** bỏ hoàn toàn Cloudflare Worker & Relay (triệt tiêu lỗi `HTTP 530 / error code: 1016` trên `api_cds.hcmict.io`). Vercel Functions gọi thẳng API CDS, lưu trạng thái trên **Private Vercel Blob** (`cds-state.json`, tối ưu ghi theo heartbeat 2 giờ để tiết kiệm quota gói Hobby) và tự quét bằng **Vercel Schedules** (`*/15 * * * *`, múi giờ `Asia/Ho_Chi_Minh`).
- **Chế độ chạy rõ ràng (tránh xung đột đóng trùng):** chọn 1 nơi chạy tự động duy nhất — **Trình duyệt (Local — 1 phút/lần)** hoặc **Vercel Server (24/7 — 15 phút/lần)**. Khi chọn Vercel, addon ở trình duyệt chỉ đọc để hiển thị tiến độ và tự đẩy phiên CDS mới lên Vercel.
- **Đóng ngay khi chạm ngưỡng % (mặc định):** tắt mặc định *Chờ đến ngày kết thúc* để task đóng ngay khi chạm ngưỡng (khi chạy Vercel 15 phút, khuyến nghị đặt **`95–97%`**). Nếu bật *Chờ đến ngày kết thúc*, hệ thống so sánh đúng ngày ISO (`schedule_ed` / `DD/MM/YYYY`) và **tự tạm dừng bảo vệ ở ~98.5%** trước hạn để tránh chạy lố 100% giờ kế hoạch.
- **Chống trùng comment & xử lý trạng thái chuẩn CDS:** kiểm tra `GetTaskComment` trước khi gọi `AddTaskComment`; tự bật `DoingTask` trước `DoneTask` nếu task đang tạm dừng; nhận đúng cả `status_id = 10` (chờ đánh giá) và `status_id = 3` (đã đánh giá); tự gỡ task xong khỏi hàng đợi.
- **Ghi chú riêng & ETA:** hỗ trợ sắp xếp hàng đợi (`↑`/`↓`), ghi chú hoàn thành riêng theo từng task (biến mẫu `{{code}}`, `{{task_name}}`), hiển thị thời gian dự kiến chạm ngưỡng (ETA), cảnh báo mốc `80% / 90% / 95%` trên cả Local lẫn Vercel.
- **Tự quét & tự chạy task mới khi rảnh:** báo Telegram khi có task mới được giao (`notifyNewTasks`, mặc định bật) và tùy chọn **Tự chạy task mới được giao khi không có task nào đang chạy** (`autoStartNew`, ưu tiên hàng đợi đã tick trước).
- **Bền vững với giới hạn 10 req/s & CAS OTP:** retry tự động HTTP `429`, chuẩn hóa Unicode NFC cho `GetTaskLog`, tự đồng bộ `cdsToken` ngay khi đăng nhập `cds.hcmict.io` (không cần F5), giữ lại token `execution` mới nếu nhập nhầm OTP, khung giờ yên tĩnh `21:00–07:00` và cooldown chống spam OTP/lỗi.
- **Tùy chỉnh chu kỳ quét (`15p / 1h / 3h / 5h`) & tự tăng tốc thông minh:** chọn chu kỳ quét ngay trong **⚙ Cấu hình** (không cần deploy lại Vercel). Bật sẵn *Tự tăng tốc về 15 phút khi có task chạy ≥ 85%* để tránh chạy lố giờ kế hoạch làm tụt điểm Hiệu suất BSC.
- **Thẻ tóm tắt Giờ làm tháng & BSC + đẩy Telegram tự động:** giữ gọn **2 tab (`Task` + `Vercel`)** với 1 thẻ tóm tắt gọn ngay trong tab `Task` (hiển thị giờ thực hiện/quỹ chuẩn, `%`, điểm BSC, nút `↻` tải lại & `✈` gửi Telegram; bấm mở rộng để đổi tháng `MM/YYYY` và xem 6 tiêu chí BSC + công thức tính). Tự đẩy báo cáo cuối ngày lên Telegram (mặc định `17:30`, chỉnh được giờ), đính kèm tóm tắt sau khi đóng task và hỗ trợ lệnh `/bsc [MM/YYYY]` tức thì.
- **Giao diện gọn 2 tab (`Task` + `Vercel`), nút thao tác dạng icon:** bỏ tab `Script` và bỏ quyền `userScripts` (không cần bật *"Cho phép user script"*); tích hợp sẵn **tự điền Email VNPT** và **tự focus ô OTP** trên trang CAS (`cas-helper.js`). Trên mỗi task card hiển thị gọn nút icon (`▶` chạy, `⏸` dừng, `✓` đóng task, `↑`/`↓` sắp xếp hàng đợi, `✎` ghi chú riêng). Task đã hoàn thành hiển thị màu xanh lá ngọc `✓ Hoàn thành` (tự xếp xuống dưới).
- **Bảo mật & UI:** xác thực hằng thời gian `SYNC_KEY`, bảo vệ webhook Telegram bằng `secret_token`, hàm `api/cron.js` private (`schedule/v1beta`, không public URL), nút **Quét thử trên Vercel** (`/admin/check`), bảng trạng thái chi tiết (`/admin/status`) và bộ logo/icon CDS Task mới.

## 2 tab chính

- **Task:** thẻ tóm tắt Giờ tháng & BSC (mở rộng để chọn tháng & xem 6 tiêu chí BSC), danh sách task phân màu rõ theo trạng thái (bộ lọc `Tất cả / Đang chạy / Hàng đợi / Đã xong`), bộ nút icon gọn (`▶`, `⏸`, `✓`, `↑`/`↓`, `✎`), ETA chạm ngưỡng, nút **Gỡ khóa đóng**.
- **Vercel:** đồng bộ cấu hình/hàng đợi/phiên CDS lên Vercel Server riêng, kiểm tra trạng thái (`/admin/status`), **Quét thử trên Vercel** (`/admin/check`), đẩy phiên CDS thủ công và đặt webhook Telegram kèm `secret_token`.

## Tải addon

- Chrome: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Chrome.zip
- Edge: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Edge.zip
- Cốc Cốc: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-CocCoc.zip

Giải nén ZIP, mở trang extensions của trình duyệt, bật **Developer mode**, chọn **Load unpacked** và chọn thư mục vừa giải nén.

## Tự triển khai Vercel Server riêng (`vercel-server/`)

1. Import repo lên **Vercel**, chọn **Root Directory = `vercel-server`** (hoặc deploy trực tiếp bằng Vercel CLI trong `vercel-server/`).
2. Vào **Storage → Create → Blob** tạo 1 store chế độ **Private** (vd `cds-task-state`, region `sin1`) và gắn vào project.
3. Vào **Settings → Environment Variables**, thêm biến bắt buộc:
   - `SYNC_KEY`: chuỗi bí mật dài, khó đoán (trùng với ô *Sync key* trong addon).
   - **Tùy chọn (ưu tiên hơn giá trị đồng bộ từ addon):** `CDS_USERNAME`, `CDS_PASSWORD`, `CDS_USER_ID`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TG_WEBHOOK_SECRET`, `CDS_API_KEY`.
4. **Redeploy** bản Production để nhận biến môi trường và kích hoạt Vercel Schedule `cds-task-check` (`*/15 * * * *`, `Asia/Ho_Chi_Minh`).
5. Mở `https://<ten-app>.vercel.app/health` thấy `{"ok":true,"service":"cds-task-vercel","version":"0.12-test"}` là hoàn tất.

## Kết nối addon & Telegram

1. Mở addon, bấm biểu tượng bánh răng **⚙**:
   - Chọn **Chế độ chạy** (*Trình duyệt (Local — 1 phút/lần)* hoặc *Vercel Server (24/7 — 15 phút/lần)*).
   - Với chế độ Vercel, khuyến nghị đặt *Ngưỡng % đóng task* khoảng **`95–97%`**.
   - Điền *Email đăng nhập VNPT*, *Mật khẩu VNPT*, *CDS User ID*, *Bot token*, *Chat ID* (có thể để trống các trường đã đặt trong Vercel Environment Variables).
   - Điền *Vercel Server URL* và *Sync key* (trùng `SYNC_KEY`).
2. Bấm **Lưu + đồng bộ Vercel**. Nếu đang đăng nhập sẵn `cds.hcmict.io`, addon tự gửi kèm phiên CDS sang Vercel.
3. Ở tab **Vercel**, bấm **Đặt webhook Telegram** (addon tự tạo và đồng bộ `secret_token` lên Vercel rồi gọi Telegram `setWebhook` kèm `secret_token`), sau đó bấm **Quét thử trên Vercel** để xác nhận.

## Lệnh Telegram 2 chiều

Khi đã đặt webhook Telegram, mọi lệnh đều phản hồi **tức thì** (không phụ thuộc lịch 15 phút):

| Lệnh | Tác dụng |
|---|---|
| `OTP 123456` | Gửi mã OTP sau khi server yêu cầu đăng nhập lại |
| `/login` | Chủ động khởi tạo đăng nhập CAS xin OTP mới |
| `/status` | Xem danh sách task đang thực hiện, %, giờ và ETA |
| `/bsc [MM/YYYY]` | Xem giờ làm tháng và tổng điểm + 6 tiêu chí BSC (mặc định tháng hiện tại) |
| `/start <mã>` | Chạy task theo mã hoặc ID (không toggle nhầm nếu đang chạy) |
| `/pause <mã>` | Tạm dừng task theo mã hoặc ID |
| `/done <mã>` | Ghi nội dung và báo hoàn thành task ngay |
| `/help` | Hiện danh sách lệnh |

*Lưu ý bảo mật:* không dùng chung URL Vercel của người khác, không chia sẻ `SYNC_KEY`, bot token, mật khẩu VNPT hay file HAR chứa dữ liệu phiên.
