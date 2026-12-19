# Hướng dẫn chạy lại test tự cập nhật tại chỗ (không cần GitHub)

Bài test này kiểm tra toàn bộ quy trình tự cập nhật (`electron-updater` + bộ cài NSIS) bằng một máy chủ HTTP cục bộ, không cần đăng release lên GitHub.

## Cách hoạt động
1. MCRiu hỗ trợ biến môi trường dành riêng cho test:
   - `MCRIU_UPDATE_URL=http://127.0.0.1:<port>` — trỏ `autoUpdater` sang máy chủ HTTP cục bộ (`provider: 'generic'`) thay vì GitHub Releases.
   - `MCRIU_UPDATE_SILENT=1` — gọi `quitAndInstall(true, true)` để trình cài đặt chạy âm thầm (`/S`) và tự mở lại app mới.
2. Kịch bản kiểm tra (`tests/update/run-local-update-test.mjs`):
   - **Bảo vệ dữ liệu thật:** mặc định **TỪ CHỐI CHẠY** nếu `%APPDATA%\MCRiu` hoặc `%LOCALAPPDATA%\playit_gg` đang có dữ liệu. Chỉ chạy trên máy ảo / tài khoản Windows riêng, hoặc khi đặt `MCRIU_ALLOW_REAL_PROFILE=1`.
   - Khi được phép chạy, kịch bản đổi tên (`fs.renameSync`) hai thư mục thật sang thư mục sao lưu cạnh bên (`*.mcriu-test-backup-<timestamp>`), in rõ đường dẫn ngay từ đầu, và tự khôi phục qua `try/finally` + `exit`/`SIGINT`/`SIGTERM`.
   - Đóng gói và cài bản `1.0.0` (`/S`), tạo dữ liệu mẫu, rồi build `1.0.1` phục vụ qua HTTP cục bộ.
   - Mở `MCRiu.exe` bản `1.0.0`, phát hiện `v1.0.1`, bấm **Tải bản mới** → **Cài ngay**, và xác nhận phiên bản mới + dữ liệu server + lối tắt + `playit.exe` + khoá playit đều còn nguyên.

## Lệnh chạy lại
Trên máy ảo / tài khoản Windows trống:
```powershell
.\node_modules\.bin\tsx.cmd tests/update/run-local-update-test.mjs
```

Nếu buộc phải chạy trên tài khoản đã có dữ liệu thật:
```powershell
$env:MCRIU_ALLOW_REAL_PROFILE = "1"
.\node_modules\.bin\tsx.cmd tests/update/run-local-update-test.mjs
```

## Khôi phục bằng tay nếu test bị dừng đột ngột
Đóng hẳn MCRiu (và `playit.exe` nếu đang chạy), sau đó chạy:
```powershell
node tests/update/restore-backup.mjs
```
Script sẽ tìm bản sao lưu `*.mcriu-test-backup-*` mới nhất cạnh `%APPDATA%\MCRiu` và `%LOCALAPPDATA%\playit_gg` để đổi tên trả lại đúng chỗ (không xoá dữ liệu hiện có mà dời sang `*.before-restore-*`).
