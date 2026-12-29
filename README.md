# CDS Task — Editor Script 0.11-test

Addon Chrome/Edge/Cốc Cốc hỗ trợ theo dõi task CDS HCM, có 3 tab: Task, Script, Cloudflare.

- **Task:** danh sách nhiều task, nút Chạy/Dừng từng task, tick đưa vào hàng đợi theo thứ tự, bật **Tự chạy task tiếp theo** để khi task hiện tại hoàn thành hoặc đủ ngưỡng đóng thì tự chạy task kế tiếp đã tick. Chỉ tự chạy task đã tick, không tự chạy task ngoài hàng đợi. Mọi thao tác Chạy/Dừng/Hoàn thành/tự chuyển task/lỗi đều gửi Telegram kèm mã task, tên task, thời gian và %/giờ.
- **Script:** editor script như Tampermonkey, lưu/bật/tắt/khôi phục, chạy trên CDS và CAS. Trình duyệt có thể yêu cầu bật “Cho phép user script” trong chi tiết addon.
- **Cloudflare:** đồng bộ cài đặt, hàng đợi và script lên Worker riêng của từng người dùng để Worker kiểm tra task 24/7, kể cả khi máy và trình duyệt đã đóng.

Lần đầu vẫn phải mở `https://cds.hcmict.io` và đăng nhập CDS bình thường để addon đọc được task. Khi phiên hết hạn, Worker đăng nhập lại qua CAS và nhắn Telegram xin OTP; bạn trả lời theo mẫu `OTP 123456` (thay bằng OTP thật của bạn).

## Tải addon

- Chrome: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Chrome.zip
- Edge: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Edge.zip
- Cốc Cốc: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-CocCoc.zip

Giải nén ZIP, mở trang extensions của trình duyệt, bật Developer mode, chọn Load unpacked và chọn thư mục vừa giải nén.

## Mỗi người tự tạo Worker riêng

Không dùng chung Worker của người khác. Mỗi người tự tạo Worker trên tài khoản Cloudflare của mình, vì Worker giữ cấu hình, hàng đợi và thông tin đăng nhập CDS/Telegram của chính người đó trong KV riêng.

**Bước 1.** Vào Cloudflare → Workers & Pages → Create Worker, đặt tên tùy ý, ví dụ `cds-task`.

**Bước 2.** Mở `worker/worker.js` trong repo này, chép toàn bộ nội dung, dán đè code mẫu của Worker rồi Deploy.

**Bước 3.** Tạo một KV namespace, ví dụ `cds-task-state`, rồi vào Settings của Worker → Bindings, thêm binding tên đúng là `STATE` trỏ tới KV vừa tạo.

**Bước 4.** Vào Settings của Worker → Variables and secrets, thêm secret tên `SYNC_KEY` với một khóa bí mật tự nghĩ, dài và khó đoán. Khóa này phải trùng với ô Sync key trong addon.

**Bước 5.** Vào Settings của Worker → Triggers, thêm Cron Trigger `* * * * *` để Worker kiểm tra task mỗi phút.

**Bước 6.** Mở địa chỉ Worker của bạn cộng thêm `/health`, ví dụ `https://cds-task.<tên-của-bạn>.workers.dev/health`. Thấy `{"ok":true,...}` là Worker đã chạy.

**Bước 7.** Sau khi điền Telegram Bot token và Worker URL trong addon, bấm **Đặt webhook Telegram** ở tab Cloudflare. Addon tự gọi Telegram đặt webhook về địa chỉ Worker của bạn cộng thêm `/telegram` để Worker nhận được tin OTP bạn trả lời, và báo thành công hoặc lỗi ngay trong addon.

**Bước 8.** Mở addon, điền tài khoản CDS, CDS User ID, Telegram Bot token và Chat ID. Ở tab Cloudflare, dán Worker URL của chính bạn và Sync key ở Bước 4, rồi bấm **Đồng bộ lên Cloudflare**.

*Lưu ý:* thông tin đăng nhập CDS và Telegram bạn nhập trong addon được đồng bộ lên KV của Worker riêng của bạn để Worker đăng nhập lại và gửi Telegram khi máy đã đóng. Chỉ đồng bộ lên Worker của chính bạn, không dán Worker URL của người khác, không chia sẻ Sync key, bot token hay mật khẩu CDS cho bất kỳ ai.
