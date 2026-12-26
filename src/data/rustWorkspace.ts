import {
  ANDROID_GRADLE_SNIPPET,
  BUILD_SCRIPT_SH,
  CLI_MAIN_RS,
  JNI_LIB_RS,
  KOTLIN_HOST_GLUE,
  KOTLIN_MODERN_TABLET_OPTIMIZER,
  KOTLIN_NATIVE_CORE,
  KOTLIN_RESILIENT_DECODER,
} from './rust/androidCli';
import {
  GITHUB_WORKFLOW_MAZDA_YML,
  MAZDA_ALSA_SINK_RS,
  MAZDA_BUILD_SCRIPT,
  MAZDA_CARGO_TOML,
  MAZDA_GST_SINK_RS,
  MAZDA_GUIDE_MD,
  MAZDA_HANDSHAKE_RS,
  MAZDA_INPUT_EVDEV_RS,
  MAZDA_INSTALL_SCRIPT,
  MAZDA_JCI_LAYER_RS,
  MAZDA_MAIN_RS,
} from './rust/mazdaCmu';
import { buildCompleteReadme } from './rust/readme';
import {
  CRYPTO_TLS_OPENSSL_RS,
  CRYPTO_TLS_RUSTLS_RS,
  TRANSPORT_AOA_RS,
  TRANSPORT_TCP_RS,
} from './rust/cryptoTransport';
import {
  MEDIA_AUDIO_RING_RS,
  MEDIA_SESSION_RS,
  MEDIA_VIDEO_SINK_RS,
} from './rust/mediaSession';
import {
  PROTO_BUILD_RS,
  PROTO_FRAME_RS,
  PROTO_LIB_RS,
  PROTO_MESSAGE_RS,
  PROTO_SCHEMA,
} from './rust/proto';

export interface WorkspaceOptions {
  useRusb: boolean;
  tlsBackend: 'openssl' | 'rustls';
  useAudioRing: boolean;
  includeMazdaCmu: boolean;
  includeJni: boolean;
  includeLinuxCli: boolean;
}

export type FileLanguage = 'toml' | 'rust' | 'markdown' | 'kotlin' | 'proto' | 'bash' | 'yaml';

export interface GeneratedFile {
  path: string;
  label: string;
  group: 'mazda' | 'workspace' | 'core' | 'android' | 'cli';
  language: FileLanguage;
  summary: string;
  replaces: string;
  content: string;
}

export function buildRustWorkspaceFiles(opts: WorkspaceOptions): GeneratedFile[] {
  const members = [
    '"crates/ohu-proto"',
    '"crates/ohu-crypto"',
    '"crates/ohu-transport"',
    '"crates/ohu-media"',
  ];
  if (opts.includeMazdaCmu) members.push('"crates/ohu-mazda"');
  if (opts.includeJni) members.push('"crates/ohu-jni"');
  if (opts.includeLinuxCli) members.push('"crates/ohu-cli"');

  const cargoToml = `[workspace]
resolver = "2"
members = [
    ${members.join(',\n    ')},
]

[workspace.package]
version = "0.1.0"
edition = "2021"
license = "GPL-3.0-or-later"
rust-version = "1.80"

[workspace.dependencies]
bytes = "1.7"
thiserror = "2.0"
tokio = { version = "1.40", features = ["rt-multi-thread", "net", "io-util", "sync", "time", "macros", "signal"] }
prost = "0.13"
prost-build = "0.13"
${
  opts.tlsBackend === 'openssl'
    ? 'openssl = { version = "0.10", features = ["vendored"] }'
    : 'rustls = "0.23"\ntokio-rustls = "0.26"'
}
${opts.useRusb ? 'rusb = "0.9"' : '# rusb disabled (TCP/wireless only build)'}
${opts.useAudioRing ? 'ringbuf = "0.4"' : '# ringbuf disabled'}
${opts.includeJni ? 'jni = "0.21"' : '# jni disabled'}

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
panic = "abort"
strip = "symbols"
`;

  const mediaLibRs = `${opts.useAudioRing ? 'pub mod audio_ring;\n' : ''}pub mod session;\npub mod video_sink;\n`;
  const mediaAudioFallback = `//! Hàng đợi PCM cơ bản (đã tắt ringbuf).

use std::collections::VecDeque;

#[derive(Debug, Clone, Copy)]
pub struct AudioFormat {
    pub sample_rate: u32,
    pub channels: u16,
    pub bytes_per_sample: u16,
}

impl AudioFormat {
    pub const MEDIA_48K_STEREO: Self = Self { sample_rate: 48_000, channels: 2, bytes_per_sample: 2 };
    pub const GUIDANCE_16K_MONO: Self = Self { sample_rate: 16_000, channels: 1, bytes_per_sample: 2 };
}

pub struct AudioRing {
    buf: VecDeque<u8>,
}

impl AudioRing {
    pub fn for_format(_fmt: AudioFormat, buffer_ms: usize, _prebuffer_ms: usize) -> Self {
        Self { buf: VecDeque::with_capacity(buffer_ms * 192) }
    }
    pub fn push_pcm(&mut self, pcm: &[u8]) -> usize {
        self.buf.extend(pcm);
        pcm.len()
    }
    pub fn pop_pcm(&mut self, out: &mut [u8]) -> usize {
        let n = out.len().min(self.buf.len());
        for slot in out.iter_mut().take(n) {
            *slot = self.buf.pop_front().unwrap_or(0);
        }
        if n < out.len() { out[n..].fill(0); }
        n
    }
    pub fn occupied_len(&self) -> usize { self.buf.len() }
    pub fn is_primed(&self) -> bool { !self.buf.is_empty() }
    pub fn pop_exact(&mut self, out: &mut [u8]) -> usize {
        if self.buf.len() < out.len() { return 0; }
        for slot in out.iter_mut() {
            *slot = self.buf.pop_front().unwrap_or(0);
        }
        out.len()
    }
    pub fn clear(&mut self) { self.buf.clear(); }
}
`;

  const transportLibRs = `${opts.useRusb ? '#[cfg(feature = "usb")]\npub mod aoa;\n' : ''}pub mod tcp;\n`;

  const readme = buildCompleteReadme(opts);

  const files: GeneratedFile[] = [];

  if (opts.includeMazdaCmu) {
    files.push(
      {
        path: 'crates/ohu-mazda/Cargo.toml',
        label: 'ohu-mazda/Cargo.toml',
        group: 'mazda',
        language: 'toml',
        summary: 'Crate binary Linux ARMv7 gốc cho Mazda Connect CMU150 (không phụ thuộc Android SDK/JVM).',
        replaces: 'Không thể chạy APK Android trên Mazda Connect',
        content: MAZDA_CARGO_TOML,
      },
      {
        path: 'crates/ohu-mazda/src/main.rs',
        label: 'ohu-mazda/src/main.rs',
        group: 'mazda',
        language: 'rust',
        summary: 'Vòng lặp tokio::select! 1 luồng nối TCP zero-clone H.264, VPU pipe, tick ALSA 16ms và RAII JCI layer.',
        replaces: 'Toàn bộ lớp Kotlin/JNI/MediaCodec không tương thích CMU',
        content: MAZDA_MAIN_RS,
      },
      {
        path: 'crates/ohu-mazda/src/handshake.rs',
        label: 'ohu-mazda/src/handshake.rs',
        group: 'mazda',
        language: 'rust',
        summary: 'Bắt tay AAP v1.6 đầy đủ (Version, TLS, AuthComplete, ServiceDiscovery 800×480@60, VideoFocus).',
        replaces: 'Chưa có máy trạng thái bắt tay hoàn chỉnh cho CMU',
        content: MAZDA_HANDSHAKE_RS,
      },
      {
        path: 'crates/ohu-mazda/src/gst_sink.rs',
        label: 'ohu-mazda/src/gst_sink.rs',
        group: 'mazda',
        language: 'rust',
        summary: 'VPU cứng i.MX6 (imxvpudec/vpudec): pipe 256 KiB, bơm lại SPS/PPS bằng IoSlice, tự restart có giới hạn.',
        replaces: 'Giải mã MediaCodec Android',
        content: MAZDA_GST_SINK_RS,
      },
      {
        path: 'crates/ohu-mazda/src/alsa_sink.rs',
        label: 'ohu-mazda/src/alsa_sink.rs',
        group: 'mazda',
        language: 'rust',
        summary: 'ALSA aplay tinh chỉnh 64ms/16ms/32ms prefill khớp nhịp 60fps, tự restart có cooldown và tùy biến env.',
        replaces: 'AudioTrack / AAudio Android',
        content: MAZDA_ALSA_SINK_RS,
      },
      {
        path: 'crates/ohu-mazda/src/jci_layer.rs',
        label: 'ohu-mazda/src/jci_layer.rs',
        group: 'mazda',
        language: 'rust',
        summary: 'Chẩn đoán fb0/fb1 + tiến trình JCI, điều khiển alpha/colorkey i.MX6 (mxcfb) và tự khôi phục trong Drop.',
        replaces: 'Xử lý SurfaceView/Window layer trên Android',
        content: MAZDA_JCI_LAYER_RS,
      },
      {
        path: 'crates/ohu-mazda/src/input_evdev.rs',
        label: 'ohu-mazda/src/input_evdev.rs',
        group: 'mazda',
        language: 'rust',
        summary: 'Đọc /dev/input/event* trên ARMv7 32-bit, ánh xạ cảm ứng 800×480 và nút xoay Commander Knob.',
        replaces: 'Android MotionEvent / KeyEvent',
        content: MAZDA_INPUT_EVDEV_RS,
      },
      {
        path: 'mazda/build-mazda-cmu.sh',
        label: 'mazda/build-mazda-cmu.sh',
        group: 'mazda',
        language: 'bash',
        summary: 'Script biên dịch chéo armv7-unknown-linux-gnueabihf tối ưu Cortex-A9 + NEON + strip.',
        replaces: 'Build thủ công armv7 Linux',
        content: MAZDA_BUILD_SCRIPT,
      },
      {
        path: 'mazda/install-cmu.sh',
        label: 'mazda/install-cmu.sh',
        group: 'mazda',
        language: 'bash',
        summary: 'Cài đặt an toàn qua SSH vào /tmp/mnt/data_persist/dev/bin (không ghi đè /jci).',
        replaces: 'Copy thủ công dễ gây lỗi khởi động',
        content: MAZDA_INSTALL_SCRIPT,
      },
      {
        path: 'mazda/CMU_59_00_545_GUIDE.md',
        label: 'CMU_59_00_545_GUIDE.md',
        group: 'mazda',
        language: 'markdown',
        summary: 'Hướng dẫn riêng cho firmware 59.00.545 4A N: so sánh phương án hub chính hãng và UART/SSH + Rust.',
        replaces: 'Hướng dẫn Android không áp dụng cho Mazda Connect',
        content: MAZDA_GUIDE_MD,
      },
      {
        path: '.github/workflows/build-mazda.yml',
        label: 'build-mazda.yml (CI)',
        group: 'mazda',
        language: 'yaml',
        summary: 'GitHub Actions tự động biên dịch chéo & kiểm tra định dạng ARMv7 ELF, xuất artifact ohu-mazda-armv7-elf.',
        replaces: 'Phải tự cài toolchain arm-linux-gnueabihf-gcc trên máy cá nhân',
        content: GITHUB_WORKFLOW_MAZDA_YML,
      }
    );
  }

  files.push(
    {
      path: 'Cargo.toml',
      label: 'Cargo.toml',
      group: 'workspace',
      language: 'toml',
      summary: 'Cấu hình Cargo workspace, phụ thuộc chung và profile release tối ưu tốc độ & kích thước .so.',
      replaces: 'build.gradle + CMakeLists.txt rời rạc',
      content: cargoToml,
    },
    {
      path: 'build.sh',
      label: 'build.sh',
      group: 'workspace',
      language: 'bash',
      summary: 'Script 1 lệnh chạy test, benchmark desktop hoặc xuất jniLibs Android qua cargo-ndk.',
      replaces: 'Thao tác biên dịch NDK thủ công',
      content: BUILD_SCRIPT_SH,
    },
    {
      path: 'proto/aap_control.proto',
      label: 'proto/aap_control.proto',
      group: 'core',
      language: 'proto',
      summary: 'Lược đồ Protobuf Android Auto cho ServiceDiscovery, Video/AudioConfig, Ping và TouchEvent.',
      replaces: 'Schema Java protobuf-lite rời',
      content: PROTO_SCHEMA,
    },
    {
      path: 'crates/ohu-proto/Cargo.toml',
      label: 'ohu-proto/Cargo.toml',
      group: 'core',
      language: 'toml',
      summary: 'Khai báo phụ thuộc prost, prost-build, bytes và thiserror.',
      replaces: 'Dependency protobuf Java',
      content: `[package]\nname = "ohu-proto"\nversion.workspace = true\nedition.workspace = true\nlicense.workspace = true\n\n[dependencies]\nbytes.workspace = true\nprost.workspace = true\nthiserror.workspace = true\n\n[build-dependencies]\nprost-build.workspace = true\n`,
    },
    {
      path: 'crates/ohu-proto/build.rs',
      label: 'ohu-proto/build.rs',
      group: 'core',
      language: 'rust',
      summary: 'Tự động biên dịch proto/aap_control.proto thành struct Rust an toàn kiểu lúc build.',
      replaces: 'Plugin Gradle protobuf-gradle-plugin',
      content: PROTO_BUILD_RS,
    },
    {
      path: 'crates/ohu-proto/src/lib.rs',
      label: 'ohu-proto/src/lib.rs',
      group: 'core',
      language: 'rust',
      summary: 'Xuất module frame, message, pb và bảng hằng số channel ID chuẩn Android Auto.',
      replaces: 'Constants rải rác trong CommManager.kt',
      content: PROTO_LIB_RS,
    },
    {
      path: 'crates/ohu-proto/src/frame.rs',
      label: 'ohu-proto/src/frame.rs',
      group: 'core',
      language: 'rust',
      summary: 'Encoder/decoder zero-copy, tự động chia mảnh 16 KiB, FrameAssembler đa kênh và unit tests.',
      replaces: 'Vòng đọc ByteArray cấp phát liên tục trong Kotlin',
      content: PROTO_FRAME_RS,
    },
    {
      path: 'crates/ohu-proto/src/message.rs',
      label: 'ohu-proto/src/message.rs',
      group: 'core',
      language: 'rust',
      summary: 'Enum mã thông điệp Control/Media và hàm đóng/mở gói Protobuf kèm timestamp.',
      replaces: 'Switch-case số magic trong mã nguồn cũ',
      content: PROTO_MESSAGE_RS,
    },
    {
      path: 'crates/ohu-crypto/Cargo.toml',
      label: 'ohu-crypto/Cargo.toml',
      group: 'core',
      language: 'toml',
      summary: 'Phụ thuộc TLS backend đã chọn (openssl-sys vendored hoặc rustls).',
      replaces: 'Cấu hình build OpenSSL C thủ công',
      content: `[package]\nname = "ohu-crypto"\nversion.workspace = true\nedition.workspace = true\nlicense.workspace = true\n\n[dependencies]\nthiserror.workspace = true\n${opts.tlsBackend === 'openssl' ? 'openssl.workspace = true' : 'rustls.workspace = true\ntokio-rustls.workspace = true'}\n`,
    },
    {
      path: 'crates/ohu-crypto/src/lib.rs',
      label: 'ohu-crypto/src/lib.rs',
      group: 'core',
      language: 'rust',
      summary: 'Điểm xuất module tls.',
      replaces: 'Package crypto Java',
      content: 'pub mod tls;\n',
    },
    {
      path: 'crates/ohu-crypto/src/tls.rs',
      label: 'ohu-crypto/src/tls.rs',
      group: 'core',
      language: 'rust',
      summary:
        opts.tlsBackend === 'openssl'
          ? 'OpenSslCipher dùng cặp MemBio non-blocking để chạy TLS 1.2 không chiếm socket.'
          : 'Trait ChannelCipher thuần Rust kèm LoopbackCipher phục vụ test framing cục bộ.',
      replaces: 'Java SSLEngine / JNI OpenSSL cũ nhiều lần copy',
      content: opts.tlsBackend === 'openssl' ? CRYPTO_TLS_OPENSSL_RS : CRYPTO_TLS_RUSTLS_RS,
    },
    {
      path: 'crates/ohu-transport/Cargo.toml',
      label: 'ohu-transport/Cargo.toml',
      group: 'core',
      language: 'toml',
      summary: 'Phụ thuộc async TCP (tokio) và feature usb (rusb tùy chọn để không vướng libusb khi cross-compile ARMv7).',
      replaces: 'Liên kết libusb C',
      content: `[package]\nname = "ohu-transport"\nversion.workspace = true\nedition.workspace = true\nlicense.workspace = true\n\n[features]\ndefault = []\n${opts.useRusb ? 'usb = ["dep:rusb"]\n' : ''}\n[dependencies]\nbytes.workspace = true\nthiserror.workspace = true\ntokio.workspace = true\n${opts.useRusb ? 'rusb = { workspace = true, optional = true }\n' : ''}`,
    },
    {
      path: 'crates/ohu-transport/src/lib.rs',
      label: 'ohu-transport/src/lib.rs',
      group: 'core',
      language: 'rust',
      summary: 'Điểm xuất module transport.',
      replaces: 'Package transport Java',
      content: transportLibRs,
    }
  );

  if (opts.useRusb) {
    files.push({
      path: 'crates/ohu-transport/src/aoa.rs',
      label: 'ohu-transport/src/aoa.rs',
      group: 'core',
      language: 'rust',
      summary: 'Đầy đủ bắt tay AOA 2.0, whitelist bỏ qua iPhone/USB nhớ, tìm bulk endpoint và mở raw fd.',
      replaces: 'Java UsbManager + C libusb JNI rời rạc',
      content: TRANSPORT_AOA_RS,
    });
  }

  files.push(
    {
      path: 'crates/ohu-transport/src/tcp.rs',
      label: 'ohu-transport/src/tcp.rs',
      group: 'core',
      language: 'rust',
      summary: 'Kết nối TCP 5277 bật TCP_NODELAY kèm timeout và exponential retry backoff.',
      replaces: 'Socket blocking Kotlin trong luồng không dây',
      content: TRANSPORT_TCP_RS,
    },
    {
      path: 'crates/ohu-media/Cargo.toml',
      label: 'ohu-media/Cargo.toml',
      group: 'core',
      language: 'toml',
      summary: 'Kết nối ohu-proto, bytes, prost và ringbuf.',
      replaces: 'Module media Android cũ',
      content: `[package]\nname = "ohu-media"\nversion.workspace = true\nedition.workspace = true\nlicense.workspace = true\n\n[dependencies]\nbytes.workspace = true\nohu-proto = { path = "../ohu-proto" }\nprost.workspace = true\n${opts.useAudioRing ? 'ringbuf.workspace = true\n' : ''}`,
    },
    {
      path: 'crates/ohu-media/src/lib.rs',
      label: 'ohu-media/src/lib.rs',
      group: 'core',
      language: 'rust',
      summary: 'Xuất audio_ring, video_sink và HeadunitSession.',
      replaces: 'Package media Java',
      content: mediaLibRs,
    },
    {
      path: 'crates/ohu-media/src/audio_ring.rs',
      label: 'ohu-media/src/audio_ring.rs',
      group: 'core',
      language: 'rust',
      summary: opts.useAudioRing
        ? 'Bộ đệm vòng SPSC có prebuffer chống nổ tiếng, thống kê underrun/drop và unit test.'
        : 'Bản fallback VecDeque khi tắt ringbuf.',
      replaces: 'Ghi AudioTrack trực tiếp chịu ảnh hưởng GC',
      content: opts.useAudioRing ? MEDIA_AUDIO_RING_RS : mediaAudioFallback,
    },
    {
      path: 'crates/ohu-media/src/video_sink.rs',
      label: 'ohu-media/src/video_sink.rs',
      group: 'core',
      language: 'rust',
      summary: 'Nhận diện H.264 & HEVC Annex-B (VPS/SPS/PPS/IDR) và lưu cache khôi phục decoder.',
      replaces: 'Phân tích NAL rời rạc trong Java',
      content: MEDIA_VIDEO_SINK_RS,
    },
    {
      path: 'crates/ohu-media/src/session.rs',
      label: 'ohu-media/src/session.rs',
      group: 'core',
      language: 'rust',
      summary: 'Máy trạng thái HeadunitSession hợp nhất Control Ping/Pong, Video, Audio và TouchEvent.',
      replaces: 'Lớp CommManager nguyên khối khó kiểm thử',
      content: MEDIA_SESSION_RS,
    }
  );

  if (opts.includeJni) {
    files.push(
      {
        path: 'crates/ohu-jni/Cargo.toml',
        label: 'ohu-jni/Cargo.toml',
        group: 'android',
        language: 'toml',
        summary: 'Xuất thư viện động libohu_jni.so (cdylib) cho APK Android.',
        replaces: 'Cấu hình CMakeLists.txt NDK cũ',
        content: `[package]\nname = "ohu-jni"\nversion.workspace = true\nedition.workspace = true\nlicense.workspace = true\n\n[lib]\ncrate-type = ["cdylib"]\n\n[dependencies]\nbytes.workspace = true\njni.workspace = true\nohu-media = { path = "../ohu-media" }\nohu-proto = { path = "../ohu-proto" }\n`,
      },
      {
        path: 'crates/ohu-jni/src/lib.rs',
        label: 'ohu-jni/src/lib.rs',
        group: 'android',
        language: 'rust',
        summary: 'Handle-based JNI bridge có catch_unwind, DirectByteBuffer, Audio PCM reader và Touch builder.',
        replaces: 'Các hàm JNI C++ thiếu an toàn bộ nhớ',
        content: JNI_LIB_RS,
      },
      {
        path: 'android/NativeCore.kt',
        label: 'android/NativeCore.kt',
        group: 'android',
        language: 'kotlin',
        summary: 'Lớp vỏ Kotlin thả thẳng vào andreknieriem/open-headunit kèm cấu hình MediaCodec low-latency.',
        replaces: 'Kết nối thẳng từ Activity xuống CommManager cũ',
        content: KOTLIN_NATIVE_CORE,
      },
      {
        path: 'android/ResilientVideoDecoder.kt',
        label: 'ResilientVideoDecoder.kt',
        group: 'android',
        language: 'kotlin',
        summary: 'Tự sửa màn hình đen VPU 3 tầng: csd-0/csd-1 tách riêng, chặn KEY_LOW_LATENCY trên Rockchip/MTK và watchdog tự hạ SW decoder.',
        replaces: 'Luồng MediaCodec đơn lẻ dễ treo hoặc đen màn hình',
        content: KOTLIN_RESILIENT_DECODER,
      },
      {
        path: 'android/OpenHeadunitHost.kt',
        label: 'OpenHeadunitHost.kt',
        group: 'android',
        language: 'kotlin',
        summary: 'Lớp ghép nối trọn gói: SurfaceView + ResilientVideoDecoder + NativeCore + luồng phát PCM 48kHz.',
        replaces: 'Code ghép thủ công trong Activity/Service gốc',
        content: KOTLIN_HOST_GLUE,
      },
      {
        path: 'android/ModernTabletOptimizer.kt',
        label: 'ModernTabletOptimizer.kt',
        group: 'android',
        language: 'kotlin',
        summary: 'Khóa Surface 60Hz trên màn 90/120Hz, AudioTrack low-latency, gom cảm ứng 240Hz và theo dõi nhiệt táp-lô.',
        replaces: 'Chưa có tối ưu chuyên biệt cho tablet Android 11–15',
        content: KOTLIN_MODERN_TABLET_OPTIMIZER,
      },
      {
        path: 'android/build.gradle.kts.snippet',
        label: 'build.gradle.kts.snippet',
        group: 'android',
        language: 'kotlin',
        summary: 'Task Gradle tự động chạy cargo-ndk trước mỗi lần build APK Android.',
        replaces: 'Tích hợp CMake NDK cũ',
        content: ANDROID_GRADLE_SNIPPET,
      }
    );
  }

  if (opts.includeLinuxCli) {
    files.push(
      {
        path: 'crates/ohu-cli/Cargo.toml',
        label: 'ohu-cli/Cargo.toml',
        group: 'cli',
        language: 'toml',
        summary: 'Binary độc lập cho desktop & Raspberry Pi.',
        replaces: 'Chưa có sẵn ở kho gốc',
        content: `[package]\nname = "ohu-cli"\nversion.workspace = true\nedition.workspace = true\nlicense.workspace = true\n\n[dependencies]\nbytes.workspace = true\nohu-media = { path = "../ohu-media" }\nohu-proto = { path = "../ohu-proto" }\n`,
      },
      {
        path: 'crates/ohu-cli/src/main.rs',
        label: 'ohu-cli/src/main.rs',
        group: 'cli',
        language: 'rust',
        summary: 'Benchmark tốc độ ghép mảnh 50.000 keyframe H.264 40KB và xuất hex gói cảm ứng AAP.',
        replaces: 'Chưa có công cụ đo lõi tách khỏi Android',
        content: CLI_MAIN_RS,
      }
    );
  }

  files.push({
    path: 'README.md',
    label: 'README.md',
    group: 'workspace',
    language: 'markdown',
    summary: 'Hướng dẫn tích hợp và biên dịch chéo sang Android & Linux.',
    replaces: 'Tài liệu dựng môi trường',
    content: readme,
  });

  return files;
}
