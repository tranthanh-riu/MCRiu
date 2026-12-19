# Hướng dẫn chạy lại test tự cập nhật tại chỗ (không cần GitHub)

Bài test này kiểm tra toàn bộ quy trình tự cập nhật (`electron-updater` + bộ cài NSIS) bằng một máy chủ HTTP cục bộ, không cần đăng release lên GitHub.

## Cách hoạt động
1. MCRiu hỗ trợ biến môi trường dành riêng cho test:
   - `MCRIU_UPDATE_URL=http://127.0.0.1:<port>` — trỏ `autoUpdater` sang máy chủ HTTP cục bộ (`provider: 'generic'`) thay vì GitHub Releases.
   - `MCRIU_UPDATE_SILENT=1` — gọi `quitAndInstall(true, true)` để trình cài đặt chạy âm thầm (`/S`) và tự mở lại app mới.
2. Kịch bản kiểm tra (`tests/update/run-local-update-test.mjs`):
   - Đóng gói và cài bản `1.0.0` (`/S`).
   - Tạo sẵn 1 server mẫu trong `%APPDATA%\MCRiu` và 1 khoá playit giả trong `%LOCALAPPDATA%\playit_gg` (kèm `.mcpanel-owned`).
   - Tạm nâng `version` trong `package.json` lên `1.0.1`, build bộ cài `MCRiu-Setup-1.0.1.exe` + `latest.yml` + `.blockmap`, rồi khôi phục lại `package.json` về `1.0.0`.
   - Khởi động HTTP server tại `127.0.0.1` phục vụ các file của `1.0.1`.
   - Mở `MCRiu.exe` bản `1.0.0` với `MCRIU_UPDATE_URL` và `MCRIU_UPDATE_SILENT=1`.
   - Trong trang **Cài đặt → Cập nhật ứng dụng**, app tự phát hiện `v1.0.1`, bấm **Tải bản mới**, chờ tải xong rồi bấm **Cài ngay**.
   - Chờ trình cài đặt cập nhật xong và xác nhận:
     - Phiên bản mới đã là `1.0.1`
     - Dữ liệu server trong `%APPDATA%\MCRiu\store.json` còn nguyên
     - Lối tắt `MCRiu.lnk` trên Desktop & Start Menu vẫn còn
     - `resources\playit\playit.exe` vẫn tồn tại
     - Khoá `%LOCALAPPDATA%\playit_gg\playit.toml` và `.mcpanel-owned` KHÔNG bị trình gỡ xoá khi cập nhật (`${isUpdated}`).

## Lệnh chạy lại
```powershell
.\node_modules\.bin\tsx.cmd tests/update/run-local-update-test.mjs
```
> **Lưu ý an toàn:** Kịch bản tự động sao lưu `%APPDATA%\MCRiu` và `%LOCALAPPDATA%\playit_gg` (nếu có) trước khi chạy, ghi đè `shell.openExternal` để không mở trình duyệt thật, và khôi phục lại nguyên trạng sau khi kết thúc. Tuy nhiên, nên ưu tiên chạy trên tài khoản Windows riêng hoặc máy ảo nếu bạn đang có server chạy thật.
