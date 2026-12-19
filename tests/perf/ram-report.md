### SAU (dot 1) — 2026-12-19T07:20:01.121Z

| Kịch bản | Mô tả | MCRiu.exe Working Set (MB) | MCRiu.exe Private (MB) | Số tiến trình | Java (MB) | playit (MB) | Ghi chú |
|---|---|---|---|---|---|---|---|
| S1 | Danh sách server, chưa bật server | 341 | 169 | 4 | 0 | 0 |  |
| S2 | Chi tiết server Paper đang chạy (Console) | 363 | 178 | 4 | 1299 | 0 |  |
| S3 | Log đổ đều 5 phút (297 dòng say) | 366 | 178 | 4 | 1313 | 0 | (tăng 3 MB WS / 0 MB private so với đầu S3) |
| S4 | Ẩn xuống khay 2 phút | 364 | 178 | 4 | 1316 | 0 |  |
| S5 | Mở/đóng Mời bạn bè + Chẩn đoán 20 lần | 373 | 185 | 4 | 1316 | 0 | (tăng 7 MB WS so với trước S5) |

### TRUOC (v1.0.4) — 2026-12-19T07:28:37.046Z

| Kịch bản | Mô tả | MCRiu.exe Working Set (MB) | MCRiu.exe Private (MB) | Số tiến trình | Java (MB) | playit (MB) | Ghi chú |
|---|---|---|---|---|---|---|---|
| S1 | Danh sách server, chưa bật server | 344 | 172 | 4 | 0 | 0 |  |
| S2 | Chi tiết server Paper đang chạy (Console) | 360 | 177 | 4 | 954 | 0 |  |
| S3 | Log đổ đều 5 phút (297 dòng say) | 373 | 179 | 4 | 957 | 0 | (tăng 13 MB WS / 2 MB private so với đầu S3) |
| S4 | Ẩn xuống khay 2 phút | 372 | 179 | 4 | 959 | 0 |  |
| S5 | Bản này chưa có Mời bạn bè / Chẩn đoán | - | - | - | - | - |  |

### Ghi chú về S4 (2026-12-19)

Hai bảng trên đo S4 bằng `BrowserWindow.hide()`, KHÔNG phải cách người dùng thu xuống khay.
Khi bấm X, app gọi `win.destroy()` (đóng hẳn tiến trình giao diện, server và playit vẫn chạy nền).
Đo lại đúng cách trên bản "SAU (dot 1)":

| Trạng thái | Working Set (MB) | Private (MB) | Số tiến trình |
|---|---|---|---|
| Cửa sổ đang mở | 346 | 174 | 4 |
| Bấm X, nằm khay 30 giây | 236 | 130 | 3 |
| Nằm khay 2 phút | 229 | 121 | 3 |

Script đã được sửa: S4 giờ bấm X (close) và chạy sau cùng.
