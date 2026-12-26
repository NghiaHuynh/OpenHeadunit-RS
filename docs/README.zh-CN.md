# OpenHeadunit RS

**语言:** [English](../README.md) | [Tiếng Việt](README.vi.md) | **简体中文** | [日本語](README.ja.md) | [Español](README.es.md) | [Português (BR)](README.pt-BR.md)

---

## 关于 (About)

**OpenHeadunit RS** 是受 [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) 启发、使用 **Rust** 重写的 **Android Auto 协议 (AAP)** 核心，针对两类硬件平台进行了优化：

1. **Mazda Connect CMU150（嵌入式 Linux，固件 `59.00.545 4A N`）：** 纯 **ARMv7 Linux** 守护进程（`armv7-unknown-linux-gnueabihf`），无需 JVM/Android，面向 ~1 GB 共享内存和 **800×480@60** 屏幕，使用 **i.MX6 硬件 VPU 解码（GStreamer）**、低延迟 **ALSA** 音频以及安全的 **JCI 帧缓冲图层** 管理。
2. **Android 车机与现代平板（Android 11–15）：** **Rust 核心（`libohu_jni.so`）+ 轻量 Kotlin 外壳**，保留系统权限与硬件 `MediaCodec`，增加 **三级 VPU 黑屏自恢复**、**零拷贝 `DirectByteBuffer`** 以及 90/120 Hz 屏幕下的 **60 Hz 锁定**。

> **当前状态：** 仓库同时包含 Web 分析/模拟工具（`src/`）与完整 Rust Cargo 工作区（`open-headunit-rs/`），并已配置 GitHub Actions 自动交叉编译（`.github/workflows/build-mazda.yml`）。**实车环境（Mazda `59.00.545 4A N` 的 TLS 证书兼容、GStreamer 插件、`/dev/input/event*` 与 JCI 图层层级）仍需真车验证。**

---

## 核心底层优化

- **i.MX6 VPU 硬解（`gst_sink.rs`）：** 自动探测 `imxvpudec` / `imxv4l2sink`（GStreamer 1.0）或 `vpudec` / `mfw_v4lsink`（0.10），启用 `low-latency=true`、`framedrop=true`、`frame-plus=1`，将 Linux 管道缓冲扩大到 **256 KiB**（`F_SETPIPE_SZ`），在倒车影像重启后使用 `write_vectored`（`IoSlice`）重新注入 **SPS/PPS**，并限制重启频率。
- **减少 H.264 拷贝（`video_sink.rs`、`session.rs`、`main.rs`）：** 零堆分配 NAL 扫描（`for_each_annex_b_nal`），在 `ohu-mazda` 中关闭 `pending_video` 队列与克隆，复用单一 `Vec<OutboundAction>`，并将 `Vec -> Bytes` 直接移动避免 `copy_from_slice`。
- **ALSA 缓冲调优（`alsa_sink.rs`、`audio_ring.rs`）：** 默认 **64 ms 缓冲 / 16 ms 周期 / 32 ms 预填充**，通过 16 ms `tokio::select!` 定时器和 `pop_exact` 平滑输出（不写入填充零字节），断流时限速自动重启 `aplay`。
- **JCI 显示层保护（`jci_layer.rs`）：** 仅探测 `/dev/fb*` 与 JCI/倒车进程（不修改 `/jci`，不终止倒车影像），按需通过 `OHU_JCI_MODE` 调用 `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY`，并在 `Drop` 与 `Ctrl+C` 时自动恢复原始显示状态。

---

## 快速使用（Mazda Connect CMU150）

> `OS Version 59.00.545 4A N` 运行的是 **Embedded Linux (ARMv7 i.MX6)**，**不是 Android**，无法安装 `.apk`。该固件已封堵 USB 自动运行漏洞，需先通过 **Serial UART (USB-to-TTL)** 开启 SSH。若追求零风险日常使用，升级**原厂 Mazda CarPlay/Android Auto USB Hub** 仍然最稳妥。

1. 推送本仓库到 GitHub → 打开 **Actions** → 运行 **Build Mazda Connect ELF (ARMv7)**。
2. 在 **Artifacts** 下载 **`ohu-mazda-armv7-elf.zip`**。
3. **先解压 ZIP**，取出无后缀的 **`ohu-mazda`**（这才是真正的 ARMv7 ELF 文件，不要直接上传 `.zip` 或 `.sha256`）。
4. 仅复制到持久分区并执行硬件自检（切勿覆盖 `/jci`）：
   ```bash
   ssh root@<CMU_IP> "mkdir -p /tmp/mnt/data_persist/dev/bin"
   scp ohu-mazda root@<CMU_IP>:/tmp/mnt/data_persist/dev/bin/ohu-mazda
   ssh root@<CMU_IP> "chmod +x /tmp/mnt/data_persist/dev/bin/ohu-mazda && /tmp/mnt/data_persist/dev/bin/ohu-mazda --check"
   ```
5. 连接手机端 Android Auto Headunit Server：
   ```bash
   /tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <PHONE_IP>:5277
   ```

## 运行时环境变量调优

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OHU_V4L_DEV` | 自动 `/dev/video17` → `/dev/video16` | V4L2 视频叠加设备 |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | 自定义 GStreamer 可执行文件 |
| `OHU_GST_PIPELINE` | 自动探测 | 无需重新编译即可覆盖管线 |
| `OHU_ALSA_DEVICE` | `default` | `aplay` 使用的 ALSA 设备 |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | ALSA 总缓冲时间 |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | ALSA 周期时间（对齐 60fps） |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | 启动预填充时间 |
| `OHU_ALSA_DISABLE` | `0` | 设为 `1` 时仅测试视频 |
| `OHU_JCI_MODE` | `overlay` | `overlay`（安全）、`alpha`、`colorkey` 或 `none` |
| `OHU_JCI_FB_DEV` | 自动 `/dev/fb1` → `/dev/fb0` | `mxcfb` ioctl 目标帧缓冲 |
| `OHU_JCI_ALPHA` | `0` | `alpha` 模式下的透明度（0–255） |
| `OHU_JCI_COLORKEY` | `0x000000` | `colorkey` 模式下的透明 RGB 色键 |

## 许可证与致谢

- 架构参考：[andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit)（源于 `mikereidis/headunit`）。
- 协议：**GPL-3.0-or-later**。
