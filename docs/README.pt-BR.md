# OpenHeadunit RS

**Idiomas:** [English](../README.md) | [Tiếng Việt](README.vi.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [Español](README.es.md) | **Português (BR)**

---

## Sobre (About)

O **OpenHeadunit RS** é uma reescrita em **Rust** do núcleo do protocolo **Android Auto (AAP)**, inspirada no [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit), focada em dois alvos de hardware:

1. **Mazda Connect CMU150 (Linux embarcado, firmware `59.00.545 4A N`):** Daemon puro **ARMv7 Linux** (`armv7-unknown-linux-gnueabihf`), sem JVM/Android, otimizado para ~1 GB de RAM compartilhada e tela **800×480@60**, usando decodificação por hardware **i.MX6 VPU (GStreamer)**, áudio **ALSA** ajustado e controle seguro da **camada JCI**.
2. **Centrais Android e tablets modernos (Android 11–15):** Arquitetura híbrida **núcleo Rust (`libohu_jni.so`) + casca fina em Kotlin**, mantendo permissões e `MediaCodec`, com **recuperação de tela preta VPU em 3 níveis**, **`DirectByteBuffer` zero-copy** e **trava de 60 Hz** em telas de 90/120 Hz.

> **Status atual:** O repositório traz o aplicativo web de análise/simulação (`src/`), o workspace Cargo (`open-headunit-rs/`) e o workflow de compilação cruzada no GitHub Actions (`.github/workflows/build-mazda.yml`). **A validação real em um Mazda Connect `59.00.545 4A N` (certificados TLS, plugins GStreamer, `/dev/input/event*` e ordem das camadas JCI) ainda precisa ser feita no veículo.**

---

## Principais otimizações de baixo nível

- **VPU por hardware i.MX6 (`gst_sink.rs`):** Detecta `imxvpudec`/`imxv4l2sink` ou `vpudec`/`mfw_v4lsink` com `low-latency=true`, `framedrop=true` e `frame-plus=1`, amplia o pipe do Linux para **256 KiB** (`F_SETPIPE_SZ`), reenvia **SPS/PPS** via `write_vectored` (`IoSlice`) após reiniciar na câmera de ré e limita reinícios.
- **Menos cópias de H.264 (`video_sink.rs`, `session.rs`, `main.rs`):** Varredura NAL sem alocações (`for_each_annex_b_nal`), fila `pending_video` desligada no `ohu-mazda`, reuso de `Vec<OutboundAction>` e transferência direta `Vec -> Bytes`.
- **Buffer ALSA ajustado (`alsa_sink.rs`, `audio_ring.rs`):** Padrão **64 ms buffer / 16 ms período / 32 ms prefill** (alinhado a 60 fps), drenagem a cada 16 ms via `tokio::select!` com `pop_exact` (sem zeros artificiais) e reinício automático do `aplay`.
- **Camada de vídeo JCI (`jci_layer.rs`):** Apenas diagnostica `/dev/fb*` e processos JCI (sem alterar `/jci` nem encerrar a câmera de ré). Suporta `MXCFB_SET_GBL_ALPHA` / `MXCFB_SET_CLR_KEY` via `OHU_JCI_MODE` e restaura sempre o estado original em `Drop` / `Ctrl+C`.

---

## Uso rápido no Mazda Connect CMU150

> `OS Version 59.00.545 4A N` roda **Embedded Linux (ARMv7 i.MX6)**, **não Android** (não instala `.apk`). Esse firmware bloqueia autorun por USB; é necessário habilitar SSH via **Serial UART (USB-to-TTL)**. Para uso diário sem risco, o **hub USB oficial CarPlay/Android Auto da Mazda** continua sendo a solução mais confiável.

1. Envie o repositório para o GitHub → aba **Actions** → execute **Build Mazda Connect ELF (ARMv7)**.
2. Baixe **`ohu-mazda-armv7-elf.zip`** em **Artifacts**.
3. **Extraia o ZIP** e use o arquivo sem extensão **`ohu-mazda`** (o ELF ARMv7 real, não o `.zip` nem o `.sha256`).
4. Copie para a partição persistente (nunca sobrescreva `/jci`) e execute o diagnóstico:
   ```bash
   ssh root@<CMU_IP> "mkdir -p /tmp/mnt/data_persist/dev/bin"
   scp ohu-mazda root@<CMU_IP>:/tmp/mnt/data_persist/dev/bin/ohu-mazda
   ssh root@<CMU_IP> "chmod +x /tmp/mnt/data_persist/dev/bin/ohu-mazda && /tmp/mnt/data_persist/dev/bin/ohu-mazda --check"
   ```
5. Teste a conexão com o **Headunit Server** do celular:
   ```bash
   /tmp/mnt/data_persist/dev/bin/ohu-mazda --addr <PHONE_IP>:5277
   ```

## Variáveis de ambiente para ajuste

| Variável | Padrão | Finalidade |
| --- | --- | --- |
| `OHU_V4L_DEV` | Auto `/dev/video17` → `/dev/video16` | Dispositivo overlay V4L2 |
| `OHU_GST_BIN` | `gst-launch-1.0` / `gst-launch` | Binário GStreamer |
| `OHU_GST_PIPELINE` | Autodetectado | Substitui o pipeline sem recompilar |
| `OHU_ALSA_DEVICE` | `default` | Dispositivo ALSA para `aplay` |
| `OHU_ALSA_BUFFER_US` | `64000` (64 ms) | Tamanho total do buffer ALSA |
| `OHU_ALSA_PERIOD_US` | `16000` (16 ms) | Período PCM alinhado a 60 fps |
| `OHU_ALSA_START_DELAY_US` | `32000` (32 ms) | Prefill inicial contra estalos |
| `OHU_ALSA_DISABLE` | `0` | `1` desativa ALSA para testar só vídeo |
| `OHU_JCI_MODE` | `overlay` | `overlay` (seguro), `alpha`, `colorkey` ou `none` |
| `OHU_JCI_FB_DEV` | Auto `/dev/fb1` → `/dev/fb0` | Framebuffer alvo do `mxcfb` ioctl |
| `OHU_JCI_ALPHA` | `0` | Alpha global (0–255) no modo `alpha` |
| `OHU_JCI_COLORKEY` | `0x000000` | Chave RGB hex no modo `colorkey` |

## Licença e créditos

- Referência de arquitetura: [andreknieriem/open-headunit](https://github.com/andreknieriem/open-headunit) (baseado em `mikereidis/headunit`).
- Licença: **GPL-3.0-or-later**.
