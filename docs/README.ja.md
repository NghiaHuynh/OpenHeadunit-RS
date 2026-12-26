# OpenHeadunit RS

**言語:** [English](../README.md) | [Tiếng Việt](README.vi.md) | [简体中文](README.zh-CN.md) | **日本語** | [Español](README.es.md) | [Português (BR)](README.pt-BR.md)

---

## 概要 (About)

**OpenHeadunit RS** は、[andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) に着想を得た **Android Auto プロトコル (AAP)** コアの **Rust** 実装です。以下の 2 つのターゲットに向けて最適化されています。

1. **Mazda Connect CMU150（組込み Linux、ファームウェア `59.00.545 4A N`）：** JVM/Android 不要の純粋な **ARMv7 Linux** デーモン（`armv7-unknown-linux-gnueabihf`）。共有 RAM 約 1 GB・**800×480@60** 画面を想定し、**i.MX6 ハードウェア VPU デコード（GStreamer）**、低遅延 **ALSA**、安全な **JCI フレームバッファレイヤー** 制御を実装しています。
2. **Android ヘッドユニット / 最新タブレット（Android 11–15）：** **Rust コア（`libohu_jni.so`）+ 軽量 Kotlin シェル** のハイブリッド構成。**3 段階 VPU ブラックアウト復旧**、**ゼロコピー `DirectByteBuffer`**、90/120 Hz 画面での **60 Hz ロック** を備えています。

> **現在のステータス：** 本リポジトリには Web 解析・シミュレータ（`src/`）と Rust Cargo ワークスペース（`open-headunit-rs/`）、GitHub Actions クロスコンパイル定義（`.github/workflows/build-mazda.yml`）が含まれます。**Mazda Connect `59.00.545 4A N` 実車での動作確認（TLS 証明書、GStreamer プラグイン、`/dev/input/event*`、JCI レイヤー順序）は別途必要です。**

---

## 主な低レイヤー最適化

- **i.MX6 VPU ハードウェアデコード（`gst_sink.rs`）：** `imxvpudec`/`imxv4l2sink` または `vpudec`/`mfw_v4lsink` を自動検出し、`low-latency=true`・`framedrop=true`・`frame-plus=1` を適用。Linux パイプを **256 KiB**（`F_SETPIPE_SZ`）へ拡張し、リバースカメラ復帰後に `write_vectored`（`IoSlice`）で **SPS/PPS** を再送します。
- **H.264 コピー削減（`video_sink.rs` / `session.rs` / `main.rs`）：** アロケーション不要の NAL スキャン（`for_each_annex_b_nal`）、`ohu-mazda` での `pending_video` キュー/クローン無効化、`Vec<OutboundAction>` の再利用、`Vec -> Bytes` ムーブにより余分なコピーを抑えています。
- **ALSA バッファ最適化（`alsa_sink.rs` / `audio_ring.rs`）：** 既定 **64 ms バッファ / 16 ms 周期 / 32 ms プリフィル**（60 fps 同期）。16 ms ごとの `tokio::select!` ティックと `pop_exact` で無音パディングを避け、切断時はレート制限付きで `aplay` を再起動します。
- **JCI レイヤー保護（`jci_layer.rs`）：** `/jci` の書き換えやバックカメラの終了を一切行わず、`/dev/fb*` と JCI プロセスを診断。必要時のみ `OHU_JCI_MODE` で `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY` を適用し、`Drop` と `Ctrl+C` で必ず元に戻します。

---

## Mazda Connect CMU150 でのビルド・実行手順

> `OS Version 59.00.545 4A N` は **Embedded Linux (ARMv7 i.MX6)** であり、**Android ではないため `.apk` はインストールできません**。USB 自動実行は対策済みのため、SSH 有効化には **Serial UART (USB-to-TTL)** が必要です。リスクなく日常利用したい場合は、**マツダ純正 CarPlay/Android Auto USB ハブ換装** が最も確実です。

1. GitHub にプッシュし、**Actions** タブで **Build Mazda Connect ELF (ARMv7)** を実行します。
2. **Artifacts** から **`ohu-mazda-armv7-elf.zip`** をダウンロードします。
3. **ZIP を解凍** し、拡張子なしの **`ohu-mazda`**（ARMv7 ELF 本体）を取り出します（`.zip` や `.sha256` ではありません）。
4. `/jci` を触らず `/tmp/mnt/data_persist/dev/bin/` へ配置して診断します：
   ```bash
   ssh root@<CMU_IP> "mkdir -p /tmp/mnt/data_persist/dev/bin"
   scp ohu-mazda root@<CMU_IP>:/tmp/mnt/data_persist/dev/bin/ohu-mazda
   ssh root@<CMU_IP> "chmod +x /tmp/mnt/data_persist/dev/bin/ohu-mazda && /tmp/mnt/data_persist/dev/bin/ohu-mazda --check"
   ```
5. スマートフォン側の Headunit Server に接続テストします：
   ```bash
   /tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <PHONE_IP>:5277
   ```

## 環境変数チューニング

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `OHU_V4L_DEV` | 自動 `/dev/video17` → `/dev/video16` | V4L2 オーバーレイ出力デバイス |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | GStreamer バイナリの上書き |
| `OHU_GST_PIPELINE` | 自動選択 | 再ビルドなしでパイプラインを上書き |
| `OHU_ALSA_DEVICE` | `default` | `aplay` 出力デバイス |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | ALSA 総バッファ時間 |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | 周期（60 fps に同期） |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | 再生開始前プリフィル |
| `OHU_ALSA_DISABLE` | `0` | `1` で映像単体テスト |
| `OHU_JCI_MODE` | `overlay` | `overlay`（安全）、`alpha`、`colorkey`、`none` |
| `OHU_JCI_FB_DEV` | 自動 `/dev/fb1` → `/dev/fb0` | `mxcfb` ioctl 対象 FB |
| `OHU_JCI_ALPHA` | `0` | `alpha` モードの透明度（0–255） |
| `OHU_JCI_COLORKEY` | `0x000000` | `colorkey` モードの透過 RGB 値 |

## ライセンス・謝辞

- 参考実装：[andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit)（`mikereidis/headunit` 由来）
- ライセンス：**GPL-3.0-or-later**
