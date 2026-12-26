# OpenHeadunit RS

**Ngôn ngữ:** [English](../README.md) | **Tiếng Việt** | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Português (BR)](README.pt-BR.md)

---

## Giới thiệu (About)

**OpenHeadunit RS** là bản viết lại lõi giao thức **Android Auto (AAP)** bằng **Rust**, lấy cảm hứng từ [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit), tối ưu cho 2 nền tảng phần cứng:

1. **Mazda Connect CMU150 (Linux nhúng, firmware `59.00.545 4A N`):** Binary Rust thuần **ARMv7 Linux** (`armv7-unknown-linux-gnueabihf`), không JVM/Android, tối ưu cho RAM ~1 GB và màn **800×480@60**, dùng giải mã cứng **i.MX6 VPU (GStreamer)**, âm thanh **ALSA** tinh chỉnh độ trễ thấp và quản lý **layer hiển thị JCI** an toàn.
2. **Đầu / Tablet Android đời mới (Android 11–15):** Kiến trúc lai **Rust Core (`libohu_jni.so`) + vỏ Kotlin mỏng**, giữ nguyên quyền hệ thống và `MediaCodec`, bổ sung **tự phục hồi màn hình đen VPU 3 tầng**, **zero-copy `DirectByteBuffer`** và **khóa tần số quét 60 Hz** trên màn 90/120 Hz.

> **Gợi ý điền mục "About" trên sidebar GitHub**
> - **Description:** `Rust Android Auto (AAP) core for Mazda Connect CMU150 (ARMv7 Linux / i.MX6 VPU) & Android tablets with low-latency ALSA, zero-copy H.264, and VPU black-screen recovery.`
> - **Topics:** `rust` `android-auto` `aap` `mazda-connect` `cmu150` `imx6` `armv7` `gstreamer` `alsa` `embedded-linux` `android` `jni`

> **Trạng thái thực tế:** Repo gồm cả ứng dụng web phân tích/mô phỏng (`src/`) và mã nguồn Cargo workspace thật (`open-headunit-rs/`) kèm workflow GitHub Actions (`.github/workflows/build-mazda.yml`). File ELF ARMv7 được build tự động trên GitHub Actions; **việc kiểm chứng thực tế trên đầu Mazda Connect `59.00.545 4A N` (chứng chỉ TLS, plugin GStreamer, `/dev/input/event*` và thứ tự layer JCI) vẫn cần thực hiện trực tiếp trên xe.**

---

## Mục lục

- [1. Cấu trúc kho mã](#1-cấu-trúc-kho-mã)
- [2. Các tối ưu kỹ thuật tầng thấp đã tích hợp](#2-các-tối-ưu-kỹ-thuật-tầng-thấp-đã-tích-hợp)
- [3. Yêu cầu môi trường](#3-yêu-cầu-môi-trường)
- [4. Kiểm thử & benchmark trên máy tính](#4-kiểm-thử--benchmark-trên-máy-tính)
- [5. Build & chạy trên Mazda Connect CMU150 (59.00.545 4A N)](#5-build--chạy-trên-mazda-connect-cmu150-5900545-4a-n)
- [6. Biến môi trường tinh chỉnh trực tiếp trên xe](#6-biến-môi-trường-tinh-chỉnh-trực-tiếp-trên-xe)
- [7. Tích hợp vào Android (open-headunit Kotlin)](#7-tích-hợp-vào-android-open-headunit-kotlin)
- [8. Hạn chế & việc bắt buộc kiểm chứng trên xe thật](#8-hạn-chế--việc-bắt-buộc-kiểm-chứng-trên-xe-thật)
- [9. Giấy phép & ghi công](#9-giấy-phép--ghi-công)

---

## 1. Cấu trúc kho mã

```text
├── README.md                          # Tài liệu tiếng Anh mặc định & phần About
├── docs/
│   ├── README.vi.md                   # Tiếng Việt (tệp này)
│   ├── README.zh-CN.md                # 简体中文
│   ├── README.ja.md                   # 日本語
│   ├── README.es.md                   # Español
│   └── README.pt-BR.md                # Português (Brasil)
├── .github/workflows/
│   └── build-mazda.yml                # GitHub Actions CI: test + cross-compile ARMv7 ELF
├── open-headunit-rs/                  # Cargo workspace Rust đầy đủ
│   ├── Cargo.toml                     # Cấu hình workspace & release profile (LTO + strip)
│   ├── build.sh                       # Script 1 lệnh: test / bench / android
│   ├── proto/aap_control.proto        # Lược đồ Protobuf AAP
│   ├── crates/
│   │   ├── ohu-proto/                 # Framing AAP zero-copy (bytes::Bytes) + prost
│   │   ├── ohu-crypto/                # TLS 1.2 non-blocking (OpenSSL vendored / rustls)
│   │   ├── ohu-transport/             # TCP 5277 (TCP_NODELAY + retry) & USB AOA 2.0 tùy chọn
│   │   ├── ohu-media/                 # AudioRing lock-free SPSC, SPS/PPS/IDR gate, HeadunitSession
│   │   ├── ohu-mazda/                 # Daemon Linux ARMv7 gốc cho Mazda Connect CMU150
│   │   │   └── src/
│   │   │       ├── main.rs            # Vòng lặp tokio::select! 1 luồng + dọn dẹp Ctrl+C
│   │   │       ├── handshake.rs       # Bắt tay AAP v1.6 (800×480@60, H.264)
│   │   │       ├── gst_sink.rs        # VPU cứng i.MX6 (imxvpudec/vpudec, pipe 256 KiB, IoSlice)
│   │   │       ├── alsa_sink.rs       # ALSA aplay 64/16/32 ms, tự restart có giới hạn
│   │   │       ├── jci_layer.rs       # Chẩn đoán fb0/fb1 + mxcfb alpha/colorkey RAII
│   │   │       └── input_evdev.rs     # Cảm ứng 800×480 & núm xoay Commander (32-bit evdev)
│   │   ├── ohu-jni/                   # Cầu nối JNI an toàn (catch_unwind, DirectByteBuffer)
│   │   └── ohu-cli/                   # Benchmark framing & xuất hex TouchEvent
│   ├── mazda/                         # Script build chéo, cài an toàn qua SSH & hướng dẫn
│   └── android/                       # Vỏ Kotlin, phục hồi VPU 3 tầng & tối ưu tablet mới
└── src/                               # Ứng dụng web phân tích, mô phỏng & xuất ZIP
```

---

## 2. Các tối ưu kỹ thuật tầng thấp đã tích hợp

- **Giải mã cứng VPU (`gst_sink.rs`):** tự dò `imxvpudec` + `imxv4l2sink` (GStreamer 1.0) hoặc `vpudec` + `mfw_v4lsink` (GStreamer 0.10) với `is-live=true`, `blocksize=16384`, `low-latency=true`, `framedrop=true`, `frame-plus=1`, mở rộng pipe Linux lên **256 KiB** (`F_SETPIPE_SZ`), tự bơm lại **SPS/PPS** khi restart sau camera lùi kèm rate-limit.
- **Giảm copy thừa khung hình H.264 (`video_sink.rs`, `session.rs`, `main.rs`):** duyệt NAL không cấp phát `Vec` (`for_each_annex_b_nal`), tắt hàng đợi `pending_video` trên `ohu-mazda` (không clone giữ khung hình trong RAM), tái sử dụng 1 `Vec<OutboundAction>`, chuyển `Vec → Bytes` không `copy_from_slice` và ghi scatter-gather bằng `write_vectored` (`IoSlice`).
- **Tinh chỉnh buffer âm thanh ALSA (`alsa_sink.rs`, `audio_ring.rs`):** mặc định **64 ms buffer / 16 ms period / 32 ms prefill** khớp nhịp 60fps, rút đều mỗi 16 ms bằng `pop_exact` (không chèn byte 0 giả), tự khởi động lại `aplay` khi gặp `BrokenPipe`.
- **Quản lý layer hiển thị JCI (`jci_layer.rs`):** chỉ đọc chẩn đoán `/dev/fb*` và tiến trình JCI/camera (không đụng `/jci`, không kill camera lùi), hỗ trợ `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY` qua `OHU_JCI_MODE` và luôn tự khôi phục trạng thái gốc trong `Drop` / khi bấm Ctrl+C.

---

## 3. Yêu cầu môi trường

- **Chạy ứng dụng web:** Node.js 18+ (`npm install && npm run dev` / `npm run build`).
- **Rust:** Rust **1.80+**, `cargo`, `protobuf-compiler` (`protoc`).
- **Mazda Connect CMU150 (ARMv7 Linux):** GitHub Actions (khuyên dùng) hoặc `cross` / `arm-linux-gnueabihf-gcc`.
- **Android:** Android NDK, `cargo-ndk`, và target `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`.

---

## 4. Kiểm thử & benchmark trên máy tính

```bash
cd open-headunit-rs
chmod +x build.sh
./build.sh test       # Chạy toàn bộ unit test (framing, ghép mảnh, SPS/PPS gate, AudioRing)
./build.sh bench      # Đo tốc độ xử lý 50.000 keyframe H.264 40 KB
cargo run --release -p ohu-cli -- --touch 400 240
```

---

## 5. Build & chạy trên Mazda Connect CMU150 (59.00.545 4A N)

> **Lưu ý phần cứng:** `OS Version 59.00.545 4A N` là **Mazda Connect CMU150** chạy **Embedded Linux (NXP i.MX6 ARMv7, RAM ~1 GB, màn 800×480)** — **không phải Android** và không cài được file `.apk`. Firmware `59.00.545` đã khóa autorun USB nên cần mở **Serial UART (USB-to-TTL)** trước khi SSH/chạy binary tùy biến. Nếu ưu tiên ổn định tuyệt đối dùng hằng ngày, nâng cấp **Hub USB CarPlay/Android Auto chính hãng Mazda** vẫn là lựa chọn an toàn nhất.

### Bước 1 — Tải file thực thi ARMv7 ELF từ GitHub Actions
1. Push repo lên GitHub → mở tab **Actions**.
2. Chờ workflow **Build Mazda Connect ELF (ARMv7)** chạy xanh.
3. Tải **`ohu-mazda-armv7-elf.zip`** ở mục **Artifacts**.
4. **Giải nén file `.zip` trước**, rồi chọn đúng file **`ohu-mazda`** (không có đuôi file — đây mới là ELF thật, không chọn file `.zip` hay `.sha256`).

### Bước 2 — Chép an toàn (không ghi đè `/jci`) & chạy chẩn đoán
```bash
ssh root@<IP_CMU> "mkdir -p /tmp/mnt/data_persist/dev/bin"
scp ohu-mazda root@<IP_CMU>:/tmp/mnt/data_persist/dev/bin/ohu-mazda
ssh root@<IP_CMU> "chmod +x /tmp/mnt/data_persist/dev/bin/ohu-mazda && /tmp/mnt/data_persist/dev/bin/ohu-mazda --check"
```

### Bước 3 — Kết nối thử với Headunit Server trên điện thoại
```bash
/tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <IP_DIEN_THOAI>:5277
```

---

## 6. Biến môi trường tinh chỉnh trực tiếp trên xe

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `OHU_V4L_DEV` | Tự dò `/dev/video17` → `/dev/video16` | Thiết bị V4L2 overlay xuất hình |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | Ghi đè binary GStreamer |
| `OHU_GST_PIPELINE` | Tự chọn theo plugin VPU | Ghi đè pipeline thử nghiệm không cần build lại |
| `OHU_ALSA_DEVICE` | `default` | Thiết bị ALSA cho `aplay` |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | Tổng bộ đệm ALSA |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | Chu kỳ nạp PCM khớp nhịp 60fps |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | Prefill giảm tiếng pop khi bắt đầu phát |
| `OHU_ALSA_DISABLE` | `0` | Đặt `1` để tắt ALSA khi test riêng hình ảnh |
| `OHU_JCI_MODE` | `overlay` | `overlay` (an toàn), `alpha`, `colorkey`, hoặc `none` |
| `OHU_JCI_FB_DEV` | Tự dò `/dev/fb1` → `/dev/fb0` | Framebuffer mục tiêu cho `mxcfb` ioctl |
| `OHU_JCI_ALPHA` | `0` | Global alpha (0–255) khi `OHU_JCI_MODE=alpha` |
| `OHU_JCI_COLORKEY` | `0x000000` | Mã màu RGB hex trong suốt khi `OHU_JCI_MODE=colorkey` |

---

## 7. Tích hợp vào Android (open-headunit Kotlin)

1. Build thư viện native:
   ```bash
   cd open-headunit-rs
   ./build.sh android /duong/dan/open-headunit/app/src/main/jniLibs
   ```
2. Chép `open-headunit-rs/android/*.kt` vào package `com.andrerinas.headunitrevived.rust`.
3. Dán task trong `android/build.gradle.kts.snippet` vào `app/build.gradle.kts`.
4. Khởi tạo `OpenHeadunitHost(surfaceView, width, height, sendWireBytes)` để kích hoạt **phục hồi màn hình đen VPU 3 tầng** và **ModernTabletOptimizer** (`setFrameRate(60f)`, `PERFORMANCE_MODE_LOW_LATENCY`, gom cảm ứng, theo dõi nhiệt).

---

## 8. Hạn chế & việc bắt buộc kiểm chứng trên xe thật

1. **Chứng chỉ TLS:** Bản mẫu dùng `SslVerifyMode::NONE`; một số phiên bản Android Auto mới có thể cần nạp chứng chỉ client/key hợp lệ trong `ohu-crypto`.
2. **Menu & input Mazda:** Cần kiểm tra thực tế đường dẫn `/dev/input/event*` cho cảm ứng và núm xoay Commander Knob (`input_evdev.rs`).
3. **Thứ tự layer hiển thị (Z-order):** Chạy `--check` trước để kiểm tra `mfw_v4lsink` / `imxv4l2sink` và `/dev/fb*` trên đúng xe của bạn.
4. **Phiên bản Android:** Toolchain Rust hiện đại hướng tới Android API 21+ (khác API 16 của nhánh gốc).
5. **Apple CarPlay:** Yêu cầu chip xác thực phần cứng **MFi** của Apple.

---

## 9. Giấy phép & ghi công

- Tham chiếu kiến trúc: [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) (kế thừa từ `mikereidis/headunit`).
- Giấy phép: **GPL-3.0-or-later**.
