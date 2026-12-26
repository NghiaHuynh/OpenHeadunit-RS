# OpenHeadunit RS

**Languages:** **English** | [Tiếng Việt](docs/README.vi.md) | [简体中文](docs/README.zh-CN.md) | [日本語](docs/README.ja.md) | [Español](docs/README.es.md) | [Português (BR)](docs/README.pt-BR.md)

---

## About

**OpenHeadunit RS** is a Rust rewrite of the **Android Auto Protocol (AAP)** core, inspired by [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit), engineered for two distinct hardware targets:

1. **Mazda Connect CMU150 (Embedded Linux, firmware `59.00.545 4A N`):** Pure **ARMv7 Linux** daemon (`armv7-unknown-linux-gnueabihf`), no JVM/Android required, built for ~1 GB shared RAM and **800×480@60** displays using **i.MX6 hardware VPU decoding (GStreamer)**, tuned **ALSA** audio, and safe **JCI framebuffer layer** handling.
2. **Android Head Units & Modern Tablets (Android 11–15):** Hybrid **Rust Core (`libohu_jni.so`) + thin Kotlin shell** keeping Android permissions and hardware `MediaCodec`, adding **3-tier VPU black-screen recovery**, **zero-copy `DirectByteBuffer` streaming**, and **60 Hz display locking** on 90/120 Hz tablets.

> **Suggested GitHub "About" sidebar settings**
> - **Description:** `Rust Android Auto (AAP) core for Mazda Connect CMU150 (ARMv7 Linux / i.MX6 VPU) & Android tablets with low-latency ALSA, zero-copy H.264, and VPU black-screen recovery.`
> - **Topics:** `rust` `android-auto` `aap` `mazda-connect` `cmu150` `imx6` `armv7` `gstreamer` `alsa` `embedded-linux` `android` `jni`

> **Current status:** This repository includes both the interactive web workspace/analyzer (`src/`) and the materialized Cargo workspace (`open-headunit-rs/`) with GitHub Actions cross-compilation (`.github/workflows/build-mazda.yml`). The ARMv7 ELF binary is built in CI via GitHub Actions; **on-car runtime verification on Mazda Connect `59.00.545 4A N` (TLS cert compatibility, GStreamer plugins, `/dev/input/event*`, and JCI overlay order) is still required.**

---

## Table of Contents

- [1. Repository Structure](#1-repository-structure)
- [2. Key Low-Level Optimizations](#2-key-low-level-optimizations)
- [3. Requirements](#3-requirements)
- [4. Test & Benchmark on Desktop](#4-test--benchmark-on-desktop)
- [5. Build & Run on Mazda Connect CMU150 (59.00.545 4A N)](#5-build--run-on-mazda-connect-cmu150-5900545-4a-n)
- [6. Runtime Tuning Environment Variables (CMU150)](#6-runtime-tuning-environment-variables-cmu150)
- [7. Android Integration (open-headunit Kotlin)](#7-android-integration-open-headunit-kotlin)
- [8. Limitations & Real-Car Verification Checklist](#8-limitations--real-car-verification-checklist)
- [9. License & Credits](#9-license--credits)

---

## 1. Repository Structure

```text
├── README.md                          # English overview & About (this file)
├── docs/
│   ├── README.vi.md                   # Tiếng Việt
│   ├── README.zh-CN.md                # 简体中文
│   ├── README.ja.md                   # 日本語
│   ├── README.es.md                   # Español
│   └── README.pt-BR.md                # Português (Brasil)
├── .github/workflows/
│   └── build-mazda.yml                # GitHub Actions CI: unit tests + ARMv7 ELF build
├── open-headunit-rs/                  # Materialized Rust Cargo workspace
│   ├── Cargo.toml                     # Workspace deps & release profile (LTO + strip)
│   ├── build.sh                       # One-command test / bench / android script
│   ├── proto/aap_control.proto        # AAP Protobuf schema
│   ├── crates/
│   │   ├── ohu-proto/                 # Zero-copy AAP framing (bytes::Bytes) + prost
│   │   ├── ohu-crypto/                # Non-blocking TLS 1.2 (OpenSSL vendored / rustls)
│   │   ├── ohu-transport/             # TCP 5277 (TCP_NODELAY + retry) & optional USB AOA 2.0
│   │   ├── ohu-media/                 # Lock-free SPSC AudioRing, SPS/PPS/IDR gate, HeadunitSession
│   │   ├── ohu-mazda/                 # Native ARMv7 daemon for Mazda Connect CMU150
│   │   │   └── src/
│   │   │       ├── main.rs            # Single-thread tokio::select! loop + Ctrl+C cleanup
│   │   │       ├── handshake.rs       # AAP v1.6 handshake (800×480@60, H.264)
│   │   │       ├── gst_sink.rs        # i.MX6 VPU sink (imxvpudec/vpudec, 256 KiB pipe, IoSlice)
│   │   │       ├── alsa_sink.rs       # Tuned ALSA aplay sink (64/16/32 ms, auto-restart)
│   │   │       ├── jci_layer.rs       # Framebuffer probe + mxcfb alpha/colorkey RAII guard
│   │   │       └── input_evdev.rs     # 32-bit evdev touch (800×480) & Commander Knob mapper
│   │   ├── ohu-jni/                   # Safe Android JNI bridge (catch_unwind, DirectByteBuffer)
│   │   └── ohu-cli/                   # Desktop framing benchmark & hex TouchEvent generator
│   ├── mazda/                         # Cross-compile, safe SSH install & firmware guide
│   └── android/                       # Kotlin shell, 3-tier VPU recovery & tablet optimizer
└── src/                               # Web analyzer, simulator & ZIP workspace exporter
```

---

## 2. Key Low-Level Optimizations

- **Hardware VPU decoding (`gst_sink.rs`):** Auto-detects `imxvpudec` + `imxv4l2sink` (GStreamer 1.0) or `vpudec` + `mfw_v4lsink` (GStreamer 0.10) with `is-live=true`, `blocksize=16384`, `low-latency=true`, `framedrop=true`, and `frame-plus=1`, enlarges the Linux kernel pipe to **256 KiB** (`F_SETPIPE_SZ`), re-injects cached **SPS/PPS** before the next IDR after reverse-camera restarts, and rate-limits restarts.
- **Zero-copy / reduced H.264 copies (`video_sink.rs`, `session.rs`, `main.rs`):** Allocation-free NAL scanning (`for_each_annex_b_nal`), disables `pending_video` queueing/cloning in `ohu-mazda`, reuses a single `Vec<OutboundAction>`, moves `Vec -> Bytes` without `copy_from_slice`, and writes `SPS + PPS + frame` via `write_vectored` (`IoSlice`).
- **ALSA audio tuning (`alsa_sink.rs`, `audio_ring.rs`):** Defaults to **64 ms buffer / 16 ms period / 32 ms start-delay** (aligned with 60 fps frame pacing), drains exact periods on a 16 ms `tokio::select!` tick using `pop_exact` (no synthetic zero-fill clicks), and auto-restarts `aplay` on `BrokenPipe`.
- **Safe JCI display layer (`jci_layer.rs`):** Probes `/dev/fb*` and running JCI/camera processes without touching `/jci` or killing reverse camera processes. Supports `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY` ioctls when opted in via `OHU_JCI_MODE`, and always restores the original layer state in `Drop` / on `Ctrl+C`.

---

## 3. Requirements

- **Web app:** Node.js 18+ (`npm install && npm run dev` / `npm run build`).
- **Rust core:** Rust **1.80+**, `cargo`, `protobuf-compiler` (`protoc`).
- **Mazda Connect ARMv7 cross-compile:** GitHub Actions (recommended, preconfigured) or local `cross` / `arm-linux-gnueabihf-gcc`.
- **Android APK integration:** Android NDK, `cargo-ndk`, and Rust Android targets (`aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`).

---

## 4. Test & Benchmark on Desktop

```bash
cd open-headunit-rs
chmod +x build.sh
./build.sh test       # Run unit tests (framing, fragmentation, SPS/PPS gate, AudioRing)
./build.sh bench      # Benchmark 50,000 H.264 40 KB keyframes
cargo run --release -p ohu-cli -- --touch 400 240
```

---

## 5. Build & Run on Mazda Connect CMU150 (59.00.545 4A N)

> **Important hardware notice:** `OS Version 59.00.545 4A N` is **Mazda Connect CMU150** running **Embedded Linux (NXP i.MX6 ARMv7, ~1 GB RAM, 800×480)** — **not Android**. It cannot install `.apk` files. Firmware `59.00.545` patched USB autorun exploits, so custom binaries/SSH require unlocking via **Serial UART (USB-to-TTL)** first. For a zero-risk daily setup, the **official Mazda CarPlay/Android Auto USB hub retrofit** remains the most reliable option.

### Step 1 — Get the real ARMv7 ELF binary from GitHub Actions
1. Push this repo to GitHub and open the **Actions** tab.
2. Run/wait for **Build Mazda Connect ELF (ARMv7)** (`.github/workflows/build-mazda.yml`).
3. Download **`ohu-mazda-armv7-elf.zip`** from **Artifacts**.
4. **Extract the ZIP first** — select the extensionless **`ohu-mazda`** file (the real ARMv7 ELF binary), **not** `.zip` or `.sha256`.

### Step 2 — Deploy safely (never overwrite `/jci`) & run diagnostics
```bash
ssh root@<CMU_IP> "mkdir -p /tmp/mnt/data_persist/dev/bin"
scp ohu-mazda root@<CMU_IP>:/tmp/mnt/data_persist/dev/bin/ohu-mazda
ssh root@<CMU_IP> "chmod +x /tmp/mnt/data_persist/dev/bin/ohu-mazda && /tmp/mnt/data_persist/dev/bin/ohu-mazda --check"
```

### Step 3 — Test TCP connection with phone Headunit Server
```bash
/tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <PHONE_IP>:5277
```

---

## 6. Runtime Tuning Environment Variables (CMU150)

| Variable | Default | Purpose |
| --- | --- | --- |
| `OHU_V4L_DEV` | Auto (`/dev/video17` → `/dev/video16`) | V4L2 overlay device for `imxv4l2sink` / `mfw_v4lsink` |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | Override GStreamer launcher binary |
| `OHU_GST_PIPELINE` | Auto-selected by plugin probe | Override full GStreamer pipeline without recompiling |
| `OHU_ALSA_DEVICE` | `default` | ALSA device passed to `aplay` |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | Total ALSA ring buffer size |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | PCM period size aligned to 60 fps |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | Prefill before playback to avoid startup pops |
| `OHU_ALSA_DISABLE` | `0` | Set to `1` to disable ALSA during video-only tests |
| `OHU_JCI_MODE` | `overlay` | `overlay` (safe default), `alpha`, `colorkey`, or `none` |
| `OHU_JCI_FB_DEV` | Auto (`/dev/fb1` → `/dev/fb0`) | Target framebuffer for `mxcfb` ioctl |
| `OHU_JCI_ALPHA` | `0` | Global alpha (0–255) when `OHU_JCI_MODE=alpha` |
| `OHU_JCI_COLORKEY` | `0x000000` | Transparent RGB hex key when `OHU_JCI_MODE=colorkey` |

---

## 7. Android Integration (open-headunit Kotlin)

1. Build native `.so` libraries:
   ```bash
   cd open-headunit-rs
   ./build.sh android /path/to/open-headunit/app/src/main/jniLibs
   ```
2. Copy `open-headunit-rs/android/*.kt` into package `com.andrerinas.headunitrevived.rust`.
3. Add the Gradle task from `android/build.gradle.kts.snippet` into `app/build.gradle.kts`.
4. Instantiate `OpenHeadunitHost(surfaceView, width, height, sendWireBytes)` — combines **3-tier VPU black-screen recovery** (`HW Low-Latency → HW Safe Sync → SW Rescue`) and `ModernTabletOptimizer` (`setFrameRate(60f)`, `PERFORMANCE_MODE_LOW_LATENCY`, coalesced touch, thermal headroom check).

---

## 8. Limitations & Real-Car Verification Checklist

1. **TLS certificates:** The template client uses `SslVerifyMode::NONE`; newer Android Auto versions may require valid client certificate/key material in `ohu-crypto`.
2. **Mazda menu & input:** JCI launcher integration and exact `/dev/input/event*` mapping for touch + Commander Knob (`input_evdev.rs`) still need on-car confirmation.
3. **Overlay Z-order:** Verify `mfw_v4lsink` / `imxv4l2sink` visibility vs. JCI UI layers on your specific CMU using `--check` first.
4. **Android API floor:** Modern Rust Android builds target API 21+ (newer than legacy API 16).
5. **Apple CarPlay:** Native CarPlay requires Apple's hardware **MFi** authentication chip.

---

## 9. License & Credits

- Architecture reference: [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) (descended from `mikereidis/headunit`).
- License: **GPL-3.0-or-later**.
