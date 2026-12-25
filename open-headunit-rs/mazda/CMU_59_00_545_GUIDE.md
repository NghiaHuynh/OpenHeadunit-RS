# Báo cáo đánh giá & Hướng dẫn Mazda Connect CMU150 (59.00.545 4A N)

## 1. Phần cứng xác nhận từ ảnh thực tế
- **Hệ thống:** Mazda Connect thế hệ 1 (CMU150, JCI/Visteon)
- **Firmware:** `59.00.545 4A N` (Fail Safe `59.00.545`)
- **SoC:** NXP/Freescale i.MX6 (`armv7-unknown-linux-gnueabihf`, Cortex-A9 + NEON + VPU H.264)
- **RAM:** ~1 GB dùng chung · **Màn hình:** 800×480
- **OS:** Embedded Linux (KHÔNG phải Android, KHÔNG cài được APK)

## 2. Đánh giá thẳng thắn 3 phương án
| Tiêu chí | Hub USB chính hãng Mazda | Mazda AIO Tweaks (Linux) | Tự build `ohu-mazda` (Rust) |
| --- | --- | --- | --- |
| Mượt & ổn định | Rất cao (gốc hãng) | Khá | Tốt nếu hoàn tất kiểm thử VPU |
| Cần mở Serial UART (fw 59.00.545) | Không | Có | Có |
| Rủi ro lỗi/treo đầu | Rất thấp | Trung bình | Trung bình–Cao khi đang debug |
| Nút xoay Commander & Camera lùi | Đầy đủ gốc | Cần cấu hình | Đã viết ánh xạ `evdev`, cần test thực tế |
| Công sức tự làm | Rất thấp | Trung bình | Cao (cần Linux PC + debug trên xe) |

## 3. Hạng mục đã hoàn thiện & hạng mục cần kiểm thử trên xe thật
- **Đã viết đủ mã nguồn Rust:** Framing AAP zero-copy, cổng SPS/PPS + IDR, `MazdaHandshake` (800×480@60), `GStreamerVpuSink`, `AlsaAudioSink`, `TouchMapper` evdev, `WirelessTcp` và script biên dịch chéo.
- **Bắt buộc làm trên máy tính & xe thật trước khi chạy hằng ngày:**
  1. Biên dịch bằng `cross` hoặc `arm-linux-gnueabihf-gcc` và xác nhận `cargo test --workspace`.
  2. Mở SSH/autorun qua Serial UART trên firmware `59.00.545`.
  3. Nạp chứng chỉ client TLS hợp lệ cho Android Auto nếu điện thoại yêu cầu xác thực chặt.
  4. Kiểm tra thực tế `gst-inspect` (`vpudec` / `imxvpudec`), đường dẫn `/dev/input/event*` và thứ tự layer hiển thị JCI để không bị giao diện gốc đè lên hình chiếu.
