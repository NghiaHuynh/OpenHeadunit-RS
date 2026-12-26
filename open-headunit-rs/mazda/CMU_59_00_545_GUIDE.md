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

## 3. Biến môi trường tinh chỉnh trực tiếp trên xe (không cần build lại)
| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `OHU_V4L_DEV` | Tự dò `/dev/video17` → `/dev/video16` | Thiết bị V4L2 overlay xuất từ `imxv4l2sink`/`mfw_v4lsink` |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | Ghi đè binary GStreamer |
| `OHU_GST_PIPELINE` | Tự chọn theo plugin VPU | Ghi đè pipeline thử nghiệm trực tiếp |
| `OHU_ALSA_DEVICE` | `default` | Thiết bị ALSA cho `aplay` |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | Tổng bộ đệm ALSA (4 period) |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | Chu kỳ nạp PCM khớp nhịp 60fps |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | Prefill 2 period giảm tiếng pop khi mở nhạc |
| `OHU_ALSA_DISABLE` | `0` | Đặt `1` để tắt ALSA khi test riêng hình ảnh |
| `OHU_JCI_MODE` | `overlay` | `overlay` (an toàn), `alpha`, `colorkey`, hoặc `none` |
| `OHU_JCI_FB_DEV` | Tự dò `/dev/fb1` → `/dev/fb0` | Framebuffer mục tiêu cho `mxcfb` ioctl |
| `OHU_JCI_ALPHA` | `0` | Độ trong suốt global alpha (0–255) khi `OHU_JCI_MODE=alpha` |
| `OHU_JCI_COLORKEY` | `0x000000` | Mã màu RGB hex trong suốt khi `OHU_JCI_MODE=colorkey` |

## 4. Hạng mục đã hoàn thiện & hạng mục cần kiểm thử trên xe thật
- **Đã tối ưu trong mã nguồn Rust:**
  1. **VPU cứng i.MX6 (`gst_sink.rs`):** chọn `imxvpudec`/`imxv4l2sink` hoặc `vpudec`/`mfw_v4lsink` kèm `low-latency=true framedrop=true frame-plus=1`, mở rộng pipe Linux lên 256 KiB (`F_SETPIPE_SZ`), bơm lại SPS/PPS bằng `write_vectored` (`IoSlice`) khi restart, có rate-limit chống vòng lặp fork.
  2. **Giảm copy khung hình H.264 (`video_sink.rs`, `session.rs`, `main.rs`):** duyệt NAL không cấp phát `Vec`, tắt hàng đợi `pending_video` trên Mazda, tái sử dụng buffer `actions`, di chuyển `Vec -> Bytes` không `copy_from_slice`.
  3. **ALSA buffer (`alsa_sink.rs`, `audio_ring.rs`):** cấu hình 64 ms / 16 ms / 32 ms prefill, rút PCM đều theo `tokio::select!` tick 16 ms bằng `pop_exact` (không bơm byte 0 giả), tự khởi động lại `aplay` có giới hạn tốc độ.
  4. **Layer hiển thị JCI (`jci_layer.rs`):** chẩn đoán `/dev/fb*` và tiến trình JCI, hỗ trợ `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY` chuẩn kernel i.MX6 và luôn tự khôi phục trong `Drop` / khi bấm Ctrl+C.
- **Bắt buộc kiểm thử trên xe thật trước khi dùng hằng ngày:**
  1. Mở SSH/autorun qua Serial UART trên firmware `59.00.545`.
  2. Chạy `ohu-mazda --check` và gửi lại log để chốt đúng `OHU_V4L_DEV`, `OHU_JCI_FB_DEV` và plugin GStreamer thực tế.
  3. Nạp chứng chỉ client TLS hợp lệ nếu điện thoại từ chối bắt tay tự ký.
  4. Kiểm thử thực tế camera lùi, chuyển bài Bluetooth và cảm ứng/núm xoay Commander (`input_evdev.rs`).
