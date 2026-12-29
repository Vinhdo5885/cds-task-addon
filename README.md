# CDS Task — Editor Script 0.10-test

Addon Edge/Chrome có 3 tab: Task, Script, Cloudflare.

- Task: danh sách nhiều task, nút Chạy/Dừng từng task bằng API DoingTask (bắt từ HAR), tick đưa vào hàng đợi theo thứ tự, bật tự chạy task tiếp theo khi task hiện tại hoàn thành/đủ ngưỡng đóng; chỉ tự chạy task đã tick. Mọi thao tác Chạy/Dừng/Hoàn thành/tự chuyển/lỗi đều gửi Telegram mã/tên/thời gian/%/giờ và task tiếp theo. Theo dõi task CDS khi trình duyệt mở, cảnh báo Telegram, tùy chọn tự ghi nội dung + báo hoàn thành mặc định vào ngày kết thúc của task (`schedule_end`), lúc giờ đóng cài đặt (mặc định 17:00 giờ Việt Nam) và khi đủ ngưỡng % (mặc định 99%) (mặc định tắt).
- Script: editor như Tampermonkey, lưu/bật/tắt/khôi phục; chạy trên CDS và CAS bằng userScripts. Trình duyệt có thể yêu cầu bật “Cho phép user script” trong chi tiết addon.
- Cloudflare: đồng bộ script/cài đặt lên Worker; Worker mẫu ở `worker/worker.js`, cron kiểm tra task 24/7 và nhận OTP qua Telegram webhook.

Đã nối đăng nhập CAS/OTP theo form bắt được ngày 29/12/2026: username/password/lt/execution/_eventId, rồi validate_pass_otp, ticket và login-sso. Worker cần KV binding `STATE`, cron mỗi phút và secret `SYNC_KEY`; email/mật khẩu VNPT, CDS User ID và Telegram nhập trong addon rồi đồng bộ lên Worker KV.

Worker đã deploy 29/12/2026: https://cds-task.vinhdh-bdg.workers.dev — KV `cds-task-state` binding `STATE`, cron `* * * * *`, `/health` trả `{"ok":true,"service":"cds-task-worker","version":"0.10-test"}`. `SYNC_KEY` đã đặt trong Cloudflare Secrets ngày 29/12/2026; dán Worker URL + cùng Sync key vào tab Cloudflare của addon rồi Đồng bộ lên Cloudflare. Secret CDS/Telegram nhập trong addon, không đưa lên GitHub.

## Tải addon

- Chrome: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Chrome.zip
- Edge: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-Edge.zip
- Cốc Cốc: https://github.com/Vinhdo5885/cds-task-addon/releases/latest/download/CDS-Task-CocCoc.zip

Giải nén ZIP, mở trang extensions của trình duyệt, bật Developer mode, Load unpacked chọn thư mục vừa giải nén.
