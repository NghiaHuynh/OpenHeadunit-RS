export type MigrationDecision = 'rust' | 'hybrid' | 'keep';

export interface SubsystemRow {
  id: string;
  name: string;
  currentStack: string;
  recommended: string;
  decision: MigrationDecision;
  decisionLabel: string;
  gainLevel: 'Cao' | 'Trung bình' | 'Thấp';
  effort: 'Thấp' | 'Trung bình' | 'Cao';
  reason: string;
  caveat: string;
}

export const SUBSYSTEM_MATRIX: SubsystemRow[] = [
  {
    id: 'framing',
    name: 'AAP Framing & Channel Mux',
    currentStack: 'Kotlin / ByteArray allocations',
    recommended: 'Rust (bytes + custom codec)',
    decision: 'rust',
    decisionLabel: 'Chuyển Rust',
    gainLevel: 'Cao',
    effort: 'Thấp',
    reason:
      'Loại bỏ cấp phát mảng byte liên tục ở vòng đọc 60 FPS, giảm áp lực Garbage Collector (GC) trên CPU lõi yếu và ghép mảnh frame không sao chép (zero-copy slice).',
    caveat: 'Cần giữ nguyên cờ FIRST/LAST/ENCRYPTED/CONTROL đúng chuẩn Android Auto.',
  },
  {
    id: 'crypto',
    name: 'TLS / SSL Encryption Layer',
    currentStack: 'Java SSLEngine / Native OpenSSL (JNI)',
    recommended: 'Rust + openssl-sys (hoặc rustls)',
    decision: 'rust',
    decisionLabel: 'Chuyển Rust',
    gainLevel: 'Cao',
    effort: 'Trung bình',
    reason:
      'Bản gốc phải thêm native OpenSSL qua JNI để hết giật tiếng trên Rockchip/MediaTek. Đưa toàn bộ phiên TLS + Framing vào Rust giúp cắt bỏ lượt sao chép bộ nhớ qua lại biên giới JNI.',
    caveat:
      'rustls hiện đại hơn nhưng bắt buộc kiểm tra tương thích TLS 1.2 + chứng chỉ client cũ của Android Auto; thực tế nên ưu tiên openssl-sys trước.',
  },
  {
    id: 'protobuf',
    name: 'Protobuf Control & Sensors',
    currentStack: 'Java protobuf-lite',
    recommended: 'Rust (prost + build.rs)',
    decision: 'rust',
    decisionLabel: 'Chuyển Rust',
    gainLevel: 'Trung bình',
    effort: 'Thấp',
    reason:
      'Tốc độ giải mã thông điệp cảm ứng, cảm biến, service discovery nhanh hơn và tốn ít RAM hơn; đồng thời giữ kiểu dữ liệu an toàn ở biên dịch.',
    caveat: 'Cần đồng bộ đúng bộ file .proto từ nhánh mới nhất của dự án.',
  },
  {
    id: 'usb',
    name: 'USB AOA 2.0 Transport',
    currentStack: 'Android UsbManager / C libusb (JNI)',
    recommended: 'Rust (rusb + file descriptor)',
    decision: 'rust',
    decisionLabel: 'Chuyển Rust',
    gainLevel: 'Cao',
    effort: 'Trung bình',
    reason:
      'Nhận raw fd từ Android UsbDeviceConnection để không cần quyền root, chạy vòng đọc bulk USB bằng Rust và tách biệt logic whitelist/tái kết nối gọn gàng hơn C thuần.',
    caveat:
      'Trên Android vẫn bắt buộc xin quyền USB từ Kotlin/Android framework trước khi chuyển fd sang Rust.',
  },
  {
    id: 'audio',
    name: 'Audio Jitter Buffer & Routing',
    currentStack: 'Kotlin + AudioTrack (PCM)',
    recommended: 'Rust ringbuf + NDK AAudio / AudioTrack',
    decision: 'hybrid',
    decisionLabel: 'Lai (Hybrid)',
    gainLevel: 'Cao',
    effort: 'Trung bình',
    reason:
      'Bộ đệm vòng lock-free SPSC trong Rust triệt tiêu khựng/vỡ tiếng khi GC dừng luồng Java; phần phát âm thanh nên gọi thẳng AAudio (API 27+) và fallback AudioTrack cho máy cũ.',
    caveat: 'Android 4.1–8.0 (SDK 16–26) không có AAudio, vẫn cần nhánh AudioTrack/OpenSL ES.',
  },
  {
    id: 'video',
    name: 'Video H.264 / HEVC Decode',
    currentStack: 'Android MediaCodec (Java)',
    recommended: 'NDK AMediaCodec (Rust FFI) hoặc giữ Java',
    decision: 'hybrid',
    decisionLabel: 'Lai (Hybrid)',
    gainLevel: 'Thấp',
    effort: 'Cao',
    reason:
      'Tốc độ giải mã thực tế nằm 95% ở driver phần cứng SoC (VPU). Rust chỉ giúp gom NAL unit (SPS/PPS/IDR) sạch hơn và tránh copy buffer trước khi đẩy vào Surface.',
    caveat: 'Viết lại bằng software decoder (ffmpeg/openh264) sẽ nóng máy và tụt FPS nghiêm trọng.',
  },
  {
    id: 'render',
    name: 'Hiển thị TextureView / GLES20',
    currentStack: 'TextureView / SurfaceView / GLES20',
    recommended: 'Giữ Kotlin + SurfaceView / GLES20',
    decision: 'keep',
    decisionLabel: 'Giữ Kotlin/NDK',
    gainLevel: 'Thấp',
    effort: 'Cao',
    reason:
      'Đây là tầng hệ thống cửa sổ Android; viết lại bằng Rust (wgpu/android-activity) làm mất khả năng tương thích với các bản Android head unit cũ và tăng độ phức tạp sửa lỗi màn hình đen.',
    caveat: 'Trên Linux/Raspberry Pi mới nên dùng DRM/KMS + VA-API/V4L2.',
  },
  {
    id: 'android-shell',
    name: 'Cài đặt, Bluetooth & Điều hướng',
    currentStack: 'Kotlin / Android SDK 16+',
    recommended: 'Giữ Kotlin + Jetpack/ViewBinding',
    decision: 'keep',
    decisionLabel: 'Giữ Kotlin/NDK',
    gainLevel: 'Thấp',
    effort: 'Cao',
    reason:
      'Android Auto/CarPlay auto-start qua Bluetooth, quyền hệ thống, Wi-Fi Direct/P2P, notification provider (BMW iDrive) và đa ngôn ngữ vốn là thế mạnh tự nhiên của Kotlin.',
    caveat: 'Chỉ cần cầu nối JNI/UniFFI mỏng gọi xuống lõi Rust.',
  },
  {
    id: 'carplay',
    name: 'Apple CarPlay (Thử nghiệm)',
    currentStack: 'Kotlin / Dongle bridge',
    recommended: 'Tách crate riêng (ohu-carplay)',
    decision: 'hybrid',
    decisionLabel: 'Lai (Hybrid)',
    gainLevel: 'Trung bình',
    effort: 'Cao',
    reason:
      'Tách tầng đóng gói dongle/AirPlay sang Rust giúp tái dùng khung video/audio chung với Android Auto và giảm lỗi rò rỉ bộ nhớ.',
    caveat: 'CarPlay gốc yêu cầu chip xác thực MFi; mã nguồn mở chủ yếu hoạt động qua dongle USB hoặc chế độ thử nghiệm.',
  },
];

export type HardwareProfileId = 'budget-headunit' | 'mid-tablet' | 'linux-sbc';
export type TransportModeId = 'usb-aoa' | 'wifi-5ghz' | 'wifi-24ghz';

export interface HardwareProfile {
  id: HardwareProfileId;
  label: string;
  chipExample: string;
  gcRisk: string;
  summary: string;
}

export interface TransportMode {
  id: TransportModeId;
  label: string;
  bandwidthNote: string;
}

export interface PipelineStageAssessment {
  id: string;
  stage: string;
  bottleneckWeight: number; // 0..100 visual bar representing relative impact on lag/stutter
  limitedBy: 'Rust giải quyết tốt' | 'Giới hạn phần cứng' | 'Giới hạn mạng';
  note: string;
}

export const HARDWARE_PROFILES: HardwareProfile[] = [
  {
    id: 'budget-headunit',
    label: 'Head unit Android giá rẻ',
    chipExample: 'Rockchip RK3328 / MTK 4 lõi, RAM 2GB',
    gcRisk: 'Rất cao',
    summary:
      'Rust tạo khác biệt rõ rệt nhất ở âm thanh, TLS và đọc USB vì triệt tiêu GC pause; nhưng lỗi màn hình đen hay tụt khung hình nặng vẫn phụ thuộc vào driver MediaCodec của hãng.',
  },
  {
    id: 'mid-tablet',
    label: 'Tablet / Điện thoại tầm trung',
    chipExample: 'Snapdragon 6–8 series, Android 11+',
    gcRisk: 'Thấp',
    summary:
      'Trên máy khỏe, Kotlin hiện tại đã đủ mượt cho phần lớn tác vụ. Chuyển lõi sang Rust giúp giảm mức tiêu thụ CPU/nhiệt khi chạy đường dài và chuẩn bị sẵn mã nguồn chạy đa nền tảng.',
  },
  {
    id: 'linux-sbc',
    label: 'Linux / Raspberry Pi 4–5',
    chipExample: 'ARM64 Linux, không có Android runtime',
    gcRisk: 'Không áp dụng',
    summary:
      'Đây là kịch bản Rust tỏa sáng tuyệt đối: bỏ hẳn JVM/Android SDK, ghép lõi ohu-proto + ohu-crypto + ohu-transport với V4L2/DRM và PipeWire để thành head unit siêu nhẹ.',
  },
];

export const TRANSPORT_MODES: TransportMode[] = [
  {
    id: 'usb-aoa',
    label: 'USB Có dây (AOA 2.0)',
    bandwidthNote: 'Ổn định nhất · Độ trễ thấp',
  },
  {
    id: 'wifi-5ghz',
    label: 'Wi-Fi 5GHz / P2P',
    bandwidthNote: 'Băng thông cao · Nhạy jitter',
  },
  {
    id: 'wifi-24ghz',
    label: 'Wi-Fi 2.4GHz',
    bandwidthNote: 'Dễ nhiễu · Mất gói thường xuyên',
  },
];

export function computePipelineAssessment(
  hw: HardwareProfileId,
  transport: TransportModeId
): PipelineStageAssessment[] {
  const isBudget = hw === 'budget-headunit';
  const isLinux = hw === 'linux-sbc';
  const is24 = transport === 'wifi-24ghz';
  const is5 = transport === 'wifi-5ghz';

  return [
    {
      id: 'io',
      stage: transport === 'usb-aoa' ? 'USB Bulk I/O & Tái kết nối' : 'Wi-Fi Socket & Jitter',
      bottleneckWeight: is24 ? 92 : is5 ? 52 : isBudget ? 44 : 26,
      limitedBy: is24 ? 'Giới hạn mạng' : is5 ? 'Giới hạn mạng' : 'Rust giải quyết tốt',
      note: is24
        ? 'Nhiễu sóng 2.4GHz gây rớt gói và độ trễ đỉnh cao. Viết lại bằng Rust không thể sửa vật lý sóng — hãy chuyển lên 5GHz hoặc USB.'
        : is5
          ? 'Rust tokio + bufpool giảm overhead socket, nhưng chất lượng hotspot của head unit vẫn quyết định độ ổn định.'
          : 'Vòng đọc rusb trực tiếp trên fd loại bỏ tình trạng ngắt kết nối lặt vặt của Java UsbManager trên head unit rẻ.',
    },
    {
      id: 'tls',
      stage: 'Giải mã TLS / SSL & Framing',
      bottleneckWeight: isBudget ? 72 : isLinux ? 38 : 30,
      limitedBy: 'Rust giải quyết tốt',
      note: isBudget
        ? 'Trên CPU 4 lõi yếu, chuyển sang OpenSSL trong Rust và cắt bớt bản sao ByteArray qua JNI giảm tải rõ rệt và hết nghẽn tiếng.'
        : 'Chênh lệch CPU nhỏ hơn trên chip mới nhưng giảm nhiệt và mức cấp phát heap trong phiên chạy nhiều giờ.',
    },
    {
      id: 'proto',
      stage: 'Giải mã Protobuf & Điều khiển',
      bottleneckWeight: isBudget ? 46 : isLinux ? 28 : 20,
      limitedBy: 'Rust giải quyết tốt',
      note: 'prost không dùng reflection, sinh struct tĩnh gọn nhẹ và giữ độ trễ cảm ứng nhất quán.',
    },
    {
      id: 'audio',
      stage: 'Bộ đệm âm thanh PCM 48kHz',
      bottleneckWeight: isBudget ? 78 : isLinux ? 32 : 34,
      limitedBy: 'Rust giải quyết tốt',
      note: isBudget
        ? 'Đây là lợi ích dễ nghe thấy nhất: ring buffer lock-free không bị GC tạm dừng gây lách tách/khựng âm thanh.'
        : 'Giữ độ trễ audio ổn định kể cả khi bản đồ 3D đổi khung hình nặng.',
    },
    {
      id: 'video',
      stage: 'Giải mã video H.264 / HEVC',
      bottleneckWeight: isBudget ? 88 : isLinux ? 58 : 38,
      limitedBy: 'Giới hạn phần cứng',
      note: isBudget
        ? 'Driver VPU MediaCodec của nhà sản xuất là nút thắt lớn nhất. Rust không tăng tốc được bộ giải mã phần cứng đã có lỗi sẵn.'
        : isLinux
          ? 'Trên Linux cần nối thẳng vào V4L2 stateful decoder hoặc VA-API để giữ CPU thấp.'
          : 'MediaCodec phần cứng đã rất nhanh; chỉ cần tối ưu luồng gửi NAL unit tránh copy.',
    },
    {
      id: 'render',
      stage: 'Hiển thị khung hình (Surface / DRM)',
      bottleneckWeight: isBudget ? 66 : isLinux ? 40 : 24,
      limitedBy: isLinux ? 'Rust giải quyết tốt' : 'Giới hạn phần cứng',
      note: isLinux
        ? 'Không qua JVM compositor: dùng DRM/KMS direct scanout giúp mượt hơn và khởi động nhanh hơn hẳn.'
        : 'Chế độ SurfaceView hoặc GLES20 trên Android quyết định tốc độ xuất hình hơn là ngôn ngữ viết UI.',
    },
  ];
}

export interface ArchNodeDetail {
  id: string;
  label: string;
  sublabel: string;
  layer: 'rust' | 'ffi' | 'host';
  kotlinOld: string;
  rustNew: string;
  memoryModel: string;
  threadModel: string;
  summary: string;
}

export const ARCH_NODES: ArchNodeDetail[] = [
  {
    id: 'transport',
    label: 'Transport',
    sublabel: 'USB fd / TCP 5277',
    layer: 'rust',
    kotlinOld: 'UsbDeviceConnection / Socket Kotlin + C libusb JNI riêng lẻ',
    rustNew: 'crate ohu-transport (rusb + tokio TcpStream)',
    memoryModel: 'Vòng đệm BytesMut tái sử dụng, không cấp phát heap mới theo gói',
    threadModel: 'Một task async tokio chuyên I/O, cô lập lỗi mất kết nối',
    summary:
      'Trên Android, Kotlin xin quyền USB một lần rồi chuyển raw file descriptor xuống Rust. Toàn bộ bắt tay AOA 2.0, whitelist thiết bị và tự động kết nối lại nằm trọn trong Rust.',
  },
  {
    id: 'crypto',
    label: 'TLS Channel',
    sublabel: 'AES / OpenSSL',
    layer: 'rust',
    kotlinOld: 'Java SSLEngine chậm hoặc bản vá OpenSSL qua JNI nhiều lớp',
    rustNew: 'crate ohu-crypto (openssl-sys hoặc rustls tùy cấu hình)',
    memoryModel: 'Giải mã tại chỗ (in-place) trên cùng buffer trước khi bóc frame',
    threadModel: 'Chạy nối tiếp ngay trong luồng pipeline để giữ thứ tự byte',
    summary:
      'Xử lý bắt tay TLS Android Auto và đóng/mở khung đã mã hóa trước khi phân tách kênh video, audio và điều khiển.',
  },
  {
    id: 'framing',
    label: 'AAP Framing',
    sublabel: 'Mux / Demux 0..N',
    layer: 'rust',
    kotlinOld: 'Đọc/ghi header bằng DataInputStream & mảng ByteArray tạm',
    rustNew: 'crate ohu-proto (zero-copy header parser + unit tests)',
    memoryModel: 'bytes::Bytes tham chiếu đếm (Arc), tách slice O(1) không sao chép',
    threadModel: 'Không khóa (lock-free), gửi sang các kênh bằng bounded channel',
    summary:
      'Lắp ráp các mảnh frame cờ FIRST/LAST/ENCRYPTED/CONTROL và phân phối thẳng về đúng kênh (Control, Video, Audio Media/Guidance/System, Input, Sensor).',
  },
  {
    id: 'audio-ring',
    label: 'Audio RingBuf',
    sublabel: 'PCM 48kHz SPSC',
    layer: 'rust',
    kotlinOld: 'Ghi trực tiếp vào AudioTrack từ luồng Java (dễ khựng khi GC)',
    rustNew: 'crate ohu-media::audio_ring (ringbuf lock-free + AAudio)',
    memoryModel: 'Bộ đệm vòng cấp phát tĩnh 1 lần lúc khởi tạo phiên',
    threadModel: 'Luồng phát âm thanh ưu tiên real-time tách biệt hoàn toàn với I/O',
    summary:
      'Điểm nâng cấp đáng giá nhất trên head unit RAM thấp: ngay cả khi hệ điều hành bận, âm thanh dẫn đường và nhạc vẫn phát mượt mà không bị lách tách.',
  },
  {
    id: 'video-sink',
    label: 'Video Demux',
    sublabel: 'H.264 / HEVC NAL',
    layer: 'ffi',
    kotlinOld: 'Đưa từng mảng byte qua JNI sang MediaCodec.queueInputBuffer',
    rustNew: 'crate ohu-media::video_sink → NDK AMediaCodec / Direct ByteBuffer',
    memoryModel: 'Gom trọn SPS/PPS/IDR trước khi đẩy 1 lần vào decoder Surface',
    threadModel: 'Hàng đợi có giới hạn; ưu tiên giữ độ trễ thấp hơn là dồn frame',
    summary:
      'Trình giải mã video thực tế vẫn chạy trên silicon phần cứng (VPU). Rust chỉ bảo đảm luồng dữ liệu sạch, không rò rỉ bộ nhớ và hạn chế tối đa chuyển đổi JNI.',
  },
  {
    id: 'host-shell',
    label: 'Host Shell',
    sublabel: 'Kotlin UI / Linux DRM',
    layer: 'host',
    kotlinOld: 'Monolith Activity chứa cả giao diện lẫn logic kết nối',
    rustNew: 'Lớp vỏ mỏng Kotlin (Android) hoặc CLI/DRM (Linux Pi)',
    memoryModel: 'Chỉ nhận sự kiện UI gọn (trạng thái, metadata điều hướng, chạm)',
    threadModel: 'Main UI thread không bao giờ chạm trực tiếp vào socket/USB',
    summary:
      'Tách biệt sạch giúp giữ toàn bộ thế mạnh Android (cấp quyền, Bluetooth auto-start, BMW iDrive navigation provider) và đồng thời mở đường build cho Raspberry Pi.',
  },
];
