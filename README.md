# MCRiu — Ứng dụng Desktop Quản lý Server Minecraft Java Edition

**MCRiu** là ứng dụng desktop gọn nhẹ giúp bạn tạo và quản lý server Minecraft Java Edition ngay trên máy tính Windows 11 hoặc Linux — **không cần cài Node.js hay Java**, không phải gõ lệnh phức tạp.

## Tính năng chính
- **Tạo & điều khiển server**: Hỗ trợ **Vanilla, Paper, Purpur, Fabric, Forge, NeoForge**; tự tải file server kèm kiểm tra mã băm an toàn.
- **Java hoàn toàn tự động**: Tự tận dụng Java có sẵn trên máy (kể cả Java của Minecraft Launcher) hoặc tự tải Adoptium Temurin đúng phiên bản cần thiết.
- **Mở server cho bạn bè cực dễ**: Tích hợp sẵn **playit.gg** — chỉ cần bật công tắc để nhận địa chỉ vào server mà không cần mở cổng modem, không lộ IP nhà.
- **Console realtime & Tối ưu RAM**: Xem log tiếng Việt rõ ràng, chọn chế độ RAM (Cân bằng / Hiệu năng tối đa / Tiết kiệm RAM), tự ẩn xuống khay hệ thống để tiết kiệm RAM.
- **Quản lý Plugin & Mod bằng kéo thả**: Tìm & cài từ Modrinth, Hangar (và CurseForge nếu nhập API key), kéo thả file `.jar`, thư mục, `.zip` hoặc modpack `.mrpack`.
- **Quản lý World & Backup**: Kéo thả upload world `.zip`, tạo backup thủ công hoặc theo lịch, khôi phục 1-click.
- **Kết nối server từ xa**: Hỗ trợ Pterodactyl/Pelican và FTP/SFTP + RCON.

---

## Cài đặt & Sử dụng
1. Vào mục [Releases](https://github.com/tranthanh-riu/MCRiu/releases) và tải file `MCRiu-Setup-x.y.z.exe` (Windows).
2. Chạy file cài đặt rồi mở **MCRiu** từ Desktop hoặc Start Menu — **không cần cài Node.js hay Java**.
   > **Lưu ý khi cài lần đầu:** Vì app chưa ký chứng chỉ số (code signing), Windows SmartScreen có thể hiện bảng cảnh báo xanh *"Windows protected your PC"*. Bạn chỉ cần bấm **More info (Thông tin thêm) → Run anyway (Vẫn chạy)**. Các lần tự cập nhật về sau sẽ **không** bị cảnh báo này nữa.
3. Toàn bộ dữ liệu (server, world, backup, Java tự tải) được lưu ở `%APPDATA%\MCRiu`, nên khi cập nhật phiên bản mới sẽ không bị mất dữ liệu. Người dùng bản cũ **MC Panel** khi cài MCRiu sẽ được tự động chuyển toàn bộ dữ liệu sang.

---

## Ra bản mới (dành cho chủ dự án)
Mỗi khi bạn muốn phát hành bản cập nhật mới cho mọi người, chỉ cần làm đúng 4 bước sau:

1. Mở file `package.json`, sửa dòng `"version"` lên số mới (ví dụ từ `"1.0.0"` thành `"1.0.1"`).
2. Lưu thay đổi vào git:
   ```bash
   git add package.json
   git commit -m "Release v1.0.1"
   ```
3. Gắn nhãn phiên bản (tag) rồi đẩy lên GitHub:
   ```bash
   git tag v1.0.1
   git push && git push --tags
   ```
4. Mở tab **Actions** trên GitHub (`https://github.com/tranthanh-riu/MCRiu/actions`) và đợi quy trình **Release Windows Installer** chạy xong (khoảng 3–5 phút).
   - GitHub sẽ tự đóng gói `MCRiu-Setup-1.0.1.exe`, `.blockmap` và `latest.yml` rồi đăng lên mục **Releases**.
   - Bạn bè đang dùng MCRiu sẽ tự động thấy chấm xanh ở mục **Cài đặt → Cập nhật ứng dụng** để tải và cài bản mới chỉ với 1 cú bấm.

> **Lưu ý:** App chưa ký số nên khi bạn bè tải bộ cài về cài **lần đầu tiên**, Windows SmartScreen có thể cảnh báo. Khi cập nhật bằng nút **Cập nhật ứng dụng** bên trong MCRiu thì sẽ **không** bị SmartScreen chặn.

---

## Phát triển & Đóng gói từ mã nguồn
Yêu cầu Node.js LTS (20+):

```bash
npm install
npm run dev        # Chạy chế độ phát triển
npm run typecheck  # Kiểm tra TypeScript
npm test           # Chạy bộ test tự động
npm run test:e2e   # Chạy bộ test giao diện Playwright Electron
npm run build      # Build production vào out/
npm run dist       # Tải playit.exe + build + đóng gói Windows Setup.exe vào release/
```

---

## Mở server cho bạn bè kết nối từ xa

### Cách 1: Dùng playit.gg tích hợp sẵn (Khuyên dùng)
Trong trang chi tiết server → khung **Cách vào server**, bật mục **Bạn bè ở xa — dễ nhất** để liên kết máy với playit.gg và nhận ngay địa chỉ gửi cho bạn bè. Không cần mở cổng modem, không lộ IP thật.

### Cách 2: Mở cổng 25565 (Port Forwarding) trên modem
1. Kiểm tra IP nội bộ của máy (hiện sẵn trong khung **Cách vào server** → mục LAN).
2. Đăng nhập trang quản trị modem (thường là `192.168.1.1`).
3. Vào mục **Port Forwarding / Virtual Server / NAT**, mở cổng `25565` (TCP) trỏ về IP nội bộ của máy.
4. Nếu Windows Defender Firewall hỏi quyền cho Java, hãy bấm **Allow access**.
