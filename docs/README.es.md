# OpenHeadunit RS

**Idiomas:** [English](../README.md) | [Tiếng Việt](README.vi.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | **Español** | [Português (BR)](README.pt-BR.md)

---

## Acerca de (About)

**OpenHeadunit RS** es una reescritura en **Rust** del núcleo del protocolo **Android Auto (AAP)**, inspirada en [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit), diseñada para dos objetivos de hardware:

1. **Mazda Connect CMU150 (Linux embebido, firmware `59.00.545 4A N`):** Demonio puro **ARMv7 Linux** (`armv7-unknown-linux-gnueabihf`), sin JVM/Android, pensado para ~1 GB de RAM compartida y pantalla **800×480@60**, con decodificación por hardware **i.MX6 VPU (GStreamer)**, audio **ALSA** ajustado y gestión segura de la **capa JCI**.
2. **Unidades Android y tablets modernas (Android 11–15):** Arquitectura híbrida **núcleo Rust (`libohu_jni.so`) + capa fina en Kotlin**, manteniendo permisos y `MediaCodec`, añadiendo **recuperación de pantalla negra VPU en 3 niveles**, **`DirectByteBuffer` zero-copy** y **bloqueo a 60 Hz** en pantallas de 90/120 Hz.

> **Estado actual:** El repositorio incluye la app web de análisis/simulación (`src/`), el workspace Cargo (`open-headunit-rs/`) y la compilación cruzada automática en GitHub Actions (`.github/workflows/build-mazda.yml`). **Las pruebas reales en un Mazda Connect `59.00.545 4A N` (certificados TLS, plugins GStreamer, `/dev/input/event*` y orden de capas JCI) siguen siendo necesarias.**

---

## Optimizaciones clave de bajo nivel

- **VPU por hardware i.MX6 (`gst_sink.rs`):** Detecta `imxvpudec`/`imxv4l2sink` o `vpudec`/`mfw_v4lsink` con `low-latency=true`, `framedrop=true` y `frame-plus=1`; amplía el pipe de Linux a **256 KiB** (`F_SETPIPE_SZ`), reinyecta **SPS/PPS** con `write_vectored` (`IoSlice`) tras reiniciar por cámara de reversa y limita reintentos.
- **Menos copias de H.264 (`video_sink.rs`, `session.rs`, `main.rs`):** Escaneo NAL sin asignaciones (`for_each_annex_b_nal`), cola `pending_video` desactivada en `ohu-mazda`, reutilización de `Vec<OutboundAction>` y movimiento directo `Vec -> Bytes`.
- **Buffer ALSA afinado (`alsa_sink.rs`, `audio_ring.rs`):** Por defecto **64 ms buffer / 16 ms periodo / 32 ms prefill** (alineado a 60 fps), drenado con `tokio::select!` cada 16 ms mediante `pop_exact` (sin ceros artificiales) y reinicio automático de `aplay`.
- **Capa de pantalla JCI (`jci_layer.rs`):** Solo inspecciona `/dev/fb*` y procesos JCI (sin tocar `/jci` ni detener la cámara de reversa). Soporta `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY` mediante `OHU_JCI_MODE` y restaura siempre el estado original en `Drop` / `Ctrl+C`.

---

## Uso rápido en Mazda Connect CMU150

> `OS Version 59.00.545 4A N` ejecuta **Embedded Linux (ARMv7 i.MX6)**, **no Android** (no acepta `.apk`). Este firmware bloquea el autorun por USB, por lo que requiere acceso SSH vía **Serial UART (USB-to-TTL)**. Para uso diario sin riesgo, el **kit oficial USB CarPlay/Android Auto de Mazda** sigue siendo la opción más fiable.

1. Sube este repositorio a GitHub → pestaña **Actions** → ejecuta **Build Mazda Connect ELF (ARMv7)**.
2. Descarga **`ohu-mazda-armv7-elf.zip`** desde **Artifacts**.
3. **Descomprime el ZIP** y usa el archivo sin extensión **`ohu-mazda`** (el ELF ARMv7 real, no el `.zip` ni el `.sha256`).
4. Copia en la partición persistente (nunca sobrescribas `/jci`) y ejecuta diagnóstico:
   ```bash
   ssh root@<CMU_IP> "mkdir -p /tmp/mnt/data_persist/dev/bin"
   scp ohu-mazda root@<CMU_IP>:/tmp/mnt/data_persist/dev/bin/ohu-mazda
   ssh root@<CMU_IP> "chmod +x /tmp/mnt/data_persist/dev/bin/ohu-mazda && /tmp/mnt/data_persist/dev/bin/ohu-mazda --check"
   ```
5. Prueba la conexión con el **Headunit Server** del teléfono:
   ```bash
   /tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <PHONE_IP>:5277
   ```

## Variables de entorno de ajuste

| Variable | Valor por defecto | Descripción |
| --- | --- | --- |
| `OHU_V4L_DEV` | Auto `/dev/video17` → `/dev/video16` | Dispositivo overlay V4L2 |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | Binario de GStreamer |
| `OHU_GST_PIPELINE` | Autodetectado | Reemplaza el pipeline sin recompilar |
| `OHU_ALSA_DEVICE` | `default` | Dispositivo ALSA para `aplay` |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | Tamaño total del buffer ALSA |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | Periodo PCM alineado a 60 fps |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | Prefill inicial para evitar chasquidos |
| `OHU_ALSA_DISABLE` | `0` | `1` para desactivar ALSA en pruebas de vídeo |
| `OHU_JCI_MODE` | `overlay` | `overlay` (seguro), `alpha`, `colorkey` o `none` |
| `OHU_JCI_FB_DEV` | Auto `/dev/fb1` → `/dev/fb0` | Framebuffer para `mxcfb` ioctl |
| `OHU_JCI_ALPHA` | `0` | Alfa global (0–255) en modo `alpha` |
| `OHU_JCI_COLORKEY` | `0x000000` | Clave RGB hex en modo `colorkey` |

## Licencia y créditos

- Referencia de arquitectura: [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) (derivado de `mikereidis/headunit`).
- Licencia: **GPL-3.0-or-later**.
