import type { WorkspaceOptions } from '../rustWorkspace';

export function buildCompleteReadme(opts: WorkspaceOptions): string {
  const tlsNote =
    opts.tlsBackend === 'openssl'
      ? 'OpenSSL (`openssl-sys` vendored, tương thích tốt nhất với TLS 1.2 của Android Auto)'
      : 'rustls (thuần Rust, cần kiểm thử bộ cipher TLS 1.2 với điện thoại thực tế)';

  return `# OpenHeadunit RS

## About

Bản viết lại lõi giao thức **Android Auto (AAP)** bằng **Rust** lấy cảm hứng từ [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit), tối ưu cho hai mục tiêu phần cứng khác nhau:

1. **Mazda Connect CMU150 (Linux nhúng, firmware \`59.00.545 4A N\`):** Chạy binary Rust thuần **ARMv7** (\`armv7-unknown-linux-gnueabihf\`), không JVM/Android, RAM ~1 GB, màn hình **800×480@60**, giải mã phần cứng H.264 qua **GStreamer i.MX6 VPU**, xuất âm thanh **ALSA** (64/16/32 ms) và quản lý an toàn **layer hiển thị JCI**.
2. **Đầu / Tablet Android:** Kiến trúc lai **Rust Core (\`libohu_jni.so\`) + vỏ Kotlin mỏng**, giữ giao diện, quyền hệ thống và **MediaCodec** phần cứng, bổ sung cơ chế **tự phục hồi màn hình đen VPU 3 tầng** và bộ tối ưu **Zero-Copy / 60Hz lock** cho tablet Android 11–15.

> **Trạng thái thực tế:** Toàn bộ Cargo workspace, Protobuf, framing AAP zero-copy, cổng SPS/PPS + IDR không alloc, vòng đệm âm thanh lock-free, cầu nối JNI/Kotlin và daemon \`ohu-mazda\` đã sẵn sàng để biên dịch (kèm GitHub Actions). Việc kiểm chứng trên xe thật Mazda Connect \`59.00.545 4A N\` vẫn cần thực hiện trực tiếp bằng \`--check\`.

---

## Mục lục

- [1. Cấu trúc Cargo Workspace](#1-cấu-trúc-cargo-workspace)
- [2. Yêu cầu môi trường](#2-yêu-cầu-môi-trường)
- [3. Kiểm thử & benchmark trên máy tính](#3-kiểm-thử--benchmark-trên-máy-tính)
- [4. Triển khai cho Mazda Connect CMU150 (59.00.545 4A N)](#4-triển-khai-cho-mazda-connect-cmu150-5900545-4a-n)
- [5. Tích hợp vào Android (open-headunit Kotlin)](#5-tích-hợp-vào-android-open-headunit-kotlin)
- [6. Xử lý lỗi màn hình đen VPU](#6-xử-lý-lỗi-màn-hình-đen-vpu)
- [7. Tối ưu cho Tablet Android đời mới (90Hz / 120Hz)](#7-tối-ưu-cho-tablet-android-đời-mới-90hz--120hz)
- [8. Hạn chế & việc bắt buộc kiểm chứng trên xe thật](#8-hạn-chế--việc-bắt-buộc-kiểm-chứng-trên-xe-thật)
- [9. Giấy phép & ghi công](#9-giấy-phép--ghi-công)

---

## 1. Cấu trúc Cargo Workspace

\`\`\`text
open-headunit-rs/
├── Cargo.toml                         # Cấu hình workspace, profile release (LTO + strip)
├── build.sh                           # Script 1 lệnh: test / bench / android
├── proto/
│   └── aap_control.proto              # Lược đồ Protobuf AAP (ServiceDiscovery, Video/Audio, Ping, Touch)
├── crates/
│   ├── ohu-proto/                     # Framing AAP zero-copy (bytes::Bytes), chia/ghép mảnh 16 KiB + prost
│   ├── ohu-crypto/                    # Backend TLS: ${tlsNote}
│   ├── ohu-transport/                 # ${opts.useRusb ? 'USB AOA 2.0 (rusb + raw fd Android)' : 'Tắt rusb'} & TCP 5277 (TCP_NODELAY + retry)
│   ├── ohu-media/                     # ${opts.useAudioRing ? 'AudioRing lock-free SPSC (ringbuf)' : 'VecDeque cơ bản'}, SPS/PPS/IDR gate, HeadunitSession${opts.includeMazdaCmu ? `
│   ├── ohu-mazda/                     # Binary Linux ARMv7 cho Mazda Connect CMU150
│   │   ├── src/main.rs                # Vòng lặp tokio::select! 1 luồng + dọn dẹp Ctrl+C
│   │   ├── src/handshake.rs           # Version -> TLS -> Auth -> ServiceDiscovery (800×480@60)
│   │   ├── src/gst_sink.rs            # imxvpudec/vpudec, pipe 256 KiB, IoSlice SPS/PPS, rate-limit
│   │   ├── src/alsa_sink.rs           # ALSA aplay 64ms/16ms/32ms prefill + auto-restart
│   │   ├── src/jci_layer.rs           # Chẩn đoán fb0/fb1 + mxcfb alpha/colorkey RAII guard
│   │   └── src/input_evdev.rs         # Cảm ứng 800×480 & núm xoay Commander Knob` : ''}${opts.includeJni ? `
│   ├── ohu-jni/                       # Cầu nối JNI an toàn (catch_unwind, DirectByteBuffer)` : ''}${opts.includeLinuxCli ? `
│   └── ohu-cli/                       # Benchmark tốc độ framing & xuất hex TouchEvent` : ''}
${opts.includeMazdaCmu ? `├── mazda/
│   ├── build-mazda-cmu.sh             # Cross-compile armv7 Cortex-A9 + NEON
│   ├── install-cmu.sh                 # Sao chép an toàn qua SSH vào /tmp/mnt/data_persist/dev/bin
│   └── CMU_59_00_545_GUIDE.md         # Lưu ý an toàn & đánh giá 3 phương án cho 59.00.545 4A N
` : ''}${opts.includeJni ? `├── android/
│   ├── NativeCore.kt                  # Vỏ Kotlin gọi libohu_jni.so
│   ├── ResilientVideoDecoder.kt       # Tự phục hồi màn hình đen VPU 3 tầng
│   ├── OpenHeadunitHost.kt            # Ghép nối SurfaceView + Rust Core + PCM Audio
│   ├── ModernTabletOptimizer.kt       # Khóa 60Hz, low-latency AudioTrack, gom cảm ứng 240Hz
│   └── build.gradle.kts.snippet       # Task Gradle tự chạy cargo-ndk khi build APK
` : ''}└── README.md
\`\`\`

---

## 2. Yêu cầu môi trường

- **Chung:** Rust **1.80+** (\`rustup\`), \`cargo\`, \`protoc\` (tùy chọn nếu dùng bản hệ thống).
- **Cho Mazda Connect CMU150 (Linux ARMv7):** \`cross\` (\`cargo install cross\`) hoặc toolchain \`arm-linux-gnueabihf-gcc\`, cùng quyền SSH vào đầu xe.
- **Cho Android:** Android NDK, \`cargo-ndk\` (\`cargo install cargo-ndk\`) và target Rust:
  \`\`\`bash
  rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
  \`\`\`

---

## 3. Kiểm thử & benchmark trên máy tính

\`\`\`bash
chmod +x build.sh
./build.sh test       # Chạy toàn bộ unit test (framing, ghép mảnh, SPS/PPS gate, AudioRing)
./build.sh bench      # Đo tốc độ giải mã 50.000 keyframe H.264 40 KB
\`\`\`

Hoặc tạo thử gói cảm ứng AAP dạng hex bằng CLI:

\`\`\`bash
cargo run --release -p ohu-cli -- --touch 400 240
\`\`\`

---

## 4. Triển khai cho Mazda Connect CMU150 (59.00.545 4A N)

> **Lưu ý phần cứng quan trọng:** Màn hình \`OS Version 59.00.545 4A N\` là **Mazda Connect CMU150** chạy **Embedded Linux (NXP i.MX6 ARMv7, RAM ~1 GB, màn 800×480)**. Hệ thống này **không phải Android** và **không thể cài file \`.apk\`**.

### Bước A — Mở quyền truy cập trên firmware \`59.00.545 4A N\`
Firmware \`59.00.545\` đã **khóa thực thi script USB tự động**. Muốn cài binary tùy biến hoặc SSH cần mở kết nối **Serial UART (USB-to-TTL)** trên bo CMU để bật lại autorun/SSH. Luôn sao lưu trước khi chỉnh sửa bất kỳ tập tin nào.

> Nếu mục tiêu của bạn là **ổn định 100%, cắm vào chạy ngay và không can thiệp bo mạch**, phương án tốt nhất vẫn là nâng cấp cụm **Hub USB CarPlay/Android Auto chính hãng Mazda** kèm cập nhật firmware v70/v74.

### Bước B — Biên dịch chéo binary Rust ARMv7 (chọn 1 trong 2 cách)

- **Cách 1 — Tự động qua GitHub Actions (khuyên dùng, không cần cài toolchain):**
  1. Đẩy thư mục \`open-headunit-rs\` đã giải nén lên 1 repository GitHub.
  2. Vào tab **Actions** → chạy workflow **Build Mazda Connect ELF (ARMv7)** (\`.github/workflows/build-mazda.yml\`).
  3. Tải artifact **\`ohu-mazda-armv7-elf.zip\`**, **giải nén ra** và lấy đúng tệp không đuôi **\`ohu-mazda\`** (ELF ARMv7 thật kèm \`sha256sum\`).
- **Cách 2 — Biên dịch cục bộ trên Linux/WSL2:**

\`\`\`bash
chmod +x mazda/build-mazda-cmu.sh mazda/install-cmu.sh
./mazda/build-mazda-cmu.sh
\`\`\`

Script tự động bật cờ \`-C target-cpu=cortex-a9 -C target-feature=+neon -C link-arg=-s\` để tối ưu kích thước và tận dụng NEON trên i.MX6.

### Bước C — Cài đặt an toàn & kiểm tra phần cứng

\`\`\`bash
./mazda/install-cmu.sh 192.168.53.1 root
\`\`\`

Binary được chép vào \`/tmp/mnt/data_persist/dev/bin/ohu-mazda\` (không ghi đè \`/jci\`) và chạy \`--check\` để in lượng RAM trống cùng các plugin GStreamer VPU có sẵn trên đầu xe.

### Bước D — Chạy thử phiên kết nối TCP

\`\`\`bash
/tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <IP_DIEN_THOAI>:5277
\`\`\`

---

## 5. Tích hợp vào Android (open-headunit Kotlin)

1. Biên dịch thư viện native:
   \`\`\`bash
   ./build.sh android /duong/dan/toi/open-headunit/app/src/main/jniLibs
   \`\`\`
2. Chép 4 file Kotlin trong thư mục \`android/\` vào package \`com.andrerinas.headunitrevived.rust\`.
3. Dán đoạn task trong \`android/build.gradle.kts.snippet\` vào \`app/build.gradle.kts\` để tự build lại \`.so\` trước mỗi lần đóng gói APK.
4. Trong Activity/Service chiếu màn hình, khởi tạo \`OpenHeadunitHost(surfaceView, width, height, sendWireBytes)\`.

---

## 6. Xử lý lỗi màn hình đen VPU

Cả hai nhánh đều áp dụng cùng một chiến lược phòng ngừa và tự phục hồi:

- **Tầng Rust (\`ohu-media/src/video_sink.rs\`):** Chuẩn hóa Annex-B start code, tách riêng **SPS (\`csd-0\`)** và **PPS (\`csd-1\`)**, và chặn toàn bộ P-frame lẻ cho tới khi có đủ \`SPS + PPS + IDR\`.
- **Thoát camera lùi / mất Surface:** Gọi \`onSurfaceRecreated()\` để xóa hàng đợi frame cũ, bật lại cổng chặn IDR và gửi \`VideoFocusNotification(PROJECTED)\` buộc điện thoại phát keyframe mới ngay.
- **Tầng Android (\`ResilientVideoDecoder.kt\`):** Watchdog 3 tầng tự động chuyển từ **HW Low-Latency → HW Safe Sync (tắt \`KEY_LOW_LATENCY\`) → SW Rescue (\`c2.android.avc\` / \`OMX.google\`)** nếu sau 2,5 giây không xuất được khung hình nào.
- **Mẹo chỉnh nhanh trên APK gốc (chưa sửa code):** Chọn **H.264**, đổi **View Mode** sang \`GLES20\` hoặc \`TextureView\`, hạ xuống \`720p\`/\`480p\`, và bật **Force Legacy Decoder**.

---

## 7. Tối ưu cho Tablet Android đời mới (90Hz / 120Hz)

- **Zero-copy 1080p60/2K60:** Dùng \`popVideoFrameIntoDirect\` ghi thẳng vào \`DirectByteBuffer\` cấp phát sẵn, bỏ 60 lần cấp phát \`ByteArray\`/giây trên JVM heap.
- **Khóa 60Hz trên \`SurfaceView\`:** Gọi \`ModernTabletOptimizer.lockDisplayTo60Hz(surface)\` (\`setFrameRate(60f)\`) để tránh giật khung lệch nhịp và giảm tải GPU.
- **Âm thanh trễ thấp:** Bật \`AudioTrack.PERFORMANCE_MODE_LOW_LATENCY\` với chunk 10 ms kéo từ \`AudioRing\` không khóa.
- **Wi-Fi 5/6 & nhiệt táp-lô:** Nới đệm TCP lên 512 KiB (\`tcp.rs\`), gom sự kiện cảm ứng \`ACTION_MOVE\` từ màn 120/240Hz, và kiểm tra \`getThermalHeadroom(10)\` để chủ động hạ về 720p khi quá nóng.

---

## 8. Hạn chế & việc bắt buộc kiểm chứng trên xe thật

1. **Chứng chỉ TLS Android Auto:** Bản mẫu dùng ngữ cảnh OpenSSL client \`SslVerifyMode::NONE\`; một số phiên bản Android Auto mới có thể yêu cầu nạp chứng chỉ client/key hợp lệ trong \`ohu-crypto\`.
2. **Mazda \`59.00.545 4A N\`:** Chưa tự động tích hợp nút bấm / icon ứng dụng trong menu JCI và cần xác nhận đúng đường dẫn \`/dev/input/event*\` cho cảm ứng và nút xoay Commander Knob.
3. **Thứ tự lớp hiển thị (Z-order) trên i.MX6:** Cần kiểm tra thực tế trên xe để bảo đảm \`mfw_v4lsink\` / \`imxv4l2sink\` không bị giao diện JCI gốc đè lên.
4. **Hỗ trợ thiết bị quá cũ:** Rust toolchain hiện đại mặc định hướng tới Android API 21+ (khác nhánh tương thích Android 4.1 API 16 của bản gốc).
5. **Apple CarPlay:** CarPlay gốc yêu cầu chip xác thực phần cứng **MFi** của Apple.

---

## 9. Giấy phép & ghi công

- Dự án tham chiếu kiến trúc: [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) (kế thừa từ \`mikereidis/headunit\`).
- Giấy phép đề xuất cho workspace: **GPL-3.0-or-later** (đồng bộ với hệ sinh thái mã nguồn mở headunit).
`;
}
