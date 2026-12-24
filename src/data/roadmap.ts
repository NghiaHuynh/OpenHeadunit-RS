export interface RoadmapPhase {
  id: string;
  phaseNumber: string;
  title: string;
  duration: string;
  risk: 'Thấp' | 'Trung bình' | 'Cao';
  summary: string;
  tasks: { id: string; text: string }[];
  exitCriteria: string;
}

export const ROADMAP_PHASES: RoadmapPhase[] = [
  {
    id: 'p1',
    phaseNumber: '01',
    title: 'Dựng lõi Framing & Protobuf',
    duration: '1–2 tuần',
    risk: 'Thấp',
    summary:
      'Tách bộ đọc/ghi header AAP và schema .proto sang ohu-proto. Kiểm thử toàn bộ bằng gói bắt thực tế (pcap) ngay trên máy tính.',
    tasks: [
      { id: 'p1-1', text: 'Xuất bộ file .proto từ open-headunit và biên dịch bằng prost-build' },
      { id: 'p1-2', text: 'Viết unit test ghép mảnh frame FIRST/LAST/ENCRYPTED với dữ liệu lớn' },
      { id: 'p1-3', text: 'Tích hợp thư viện .so đầu tiên bằng cargo-ndk (arm64-v8a & armeabi-v7a)' },
    ],
    exitCriteria: 'cargo test xanh 100% và JNI xác thực frame không làm rò rỉ bộ nhớ.',
  },
  {
    id: 'p2',
    phaseNumber: '02',
    title: 'Chuyển lớp TLS & Điều khiển',
    duration: '2–3 tuần',
    risk: 'Trung bình',
    summary:
      'Đưa toàn bộ phiên mã hóa TLS 1.2 + trao đổi chứng chỉ vào ohu-crypto để cắt bỏ vòng lặp JNI nặng khi truyền video bitrate cao.',
    tasks: [
      { id: 'p2-1', text: 'Kiểm chứng bắt tay TLS với điện thoại Android Auto 14+ / 17.4+' },
      { id: 'p2-2', text: 'So sánh tốc độ giải mã openssl-sys vendored so với Java SSLEngine cũ' },
      { id: 'p2-3', text: 'Xử lý gọn các mã ngắt kết nối đột ngột khi tắt khóa điện xe' },
    ],
    exitCriteria: 'Kết nối ổn định qua 2 giờ chạy thử không lỗi handshake hay tụt kênh điều khiển.',
  },
  {
    id: 'p3',
    phaseNumber: '03',
    title: 'Âm thanh Lock-Free Ring Buffer',
    duration: '1–2 tuần',
    risk: 'Trung bình',
    summary:
      'Đây là nâng cấp người dùng cảm nhận rõ nhất: tách luồng đọc nhạc/dẫn đường khỏi GC của Android bằng ringbuf + AAudio.',
    tasks: [
      { id: 'p3-1', text: 'Dựng AudioRing SPSC riêng cho kênh Media, Navigation Guidance và Call' },
      { id: 'p3-2', text: 'Nối nhánh AAudio cho Android 8.1+ và giữ AudioTrack fallback cho máy cũ' },
      { id: 'p3-3', text: 'Xử lý audio ducking khi giọng nói Google Maps chen vào nhạc đang phát' },
    ],
    exitCriteria: 'Không còn hiện tượng nổ/khựng tiếng trên head unit RAM 2GB khi mở bản đồ nặng.',
  },
  {
    id: 'p4',
    phaseNumber: '04',
    title: 'Tầng USB AOA 2.0 & Wireless',
    duration: '2–3 tuần',
    risk: 'Cao',
    summary:
      'Thay code C libusb cũ bằng ohu-transport (rusb nhận raw fd từ Kotlin UsbManager) và quản lý tự động kết nối lại.',
    tasks: [
      { id: 'p4-1', text: 'Chuyển tiếp file descriptor an toàn sau khi người dùng cấp quyền USB' },
      { id: 'p4-2', text: 'Bổ sung whitelist bỏ qua iPhone / ổ flash USB khi dùng cáp có dây' },
      { id: 'p4-3', text: 'Chạy thử chế độ TCP 5277 song song với Wireless Helper / Wi-Fi Direct' },
    ],
    exitCriteria: 'Cắm/rút cáp 50 lần liên tiếp tự phục hồi phiên chiếu mà không treo ứng dụng.',
  },
  {
    id: 'p5',
    phaseNumber: '05',
    title: 'Mở rộng bản Linux / Raspberry Pi',
    duration: '3–4 tuần',
    risk: 'Trung bình',
    summary:
      'Tận dụng toàn bộ lõi Rust vừa viết để dựng binary gốc không cần Android runtime, hướng tới Pi 4/5 hoặc head unit Linux nhúng.',
    tasks: [
      { id: 'p5-1', text: 'Nối ohu-media::video_sink vào GStreamer / V4L2 stateful hardware decoder' },
      { id: 'p5-2', text: 'Đưa AudioRing ra PipeWire hoặc ALSA trực tiếp' },
      { id: 'p5-3', text: 'Ánh xạ sự kiện cảm ứng từ libinput về kênh input Android Auto' },
    ],
    exitCriteria: 'Chạy 1080p 60 FPS trực tiếp trên Raspberry Pi 5 với mức RAM cực thấp.',
  },
];

export const QUICK_TUNING_TIPS = [
  {
    id: 'tip-render',
    title: 'Thử chuyển chế độ hiển thị sang GLES20 hoặc SurfaceView',
    detail: 'Trong Settings > Graphic, GLES20 thường giảm rõ độ trễ vẽ trên nhiều đầu Android 5.0–8.1 so với TextureView mặc định.',
  },
  {
    id: 'tip-openssl',
    title: 'Bật native OpenSSL có sẵn trong bản gốc',
    detail: 'Giảm nghẽn giải mã trên CPU Rockchip/MediaTek yếu và hạn chế giật tiếng mà chưa cần viết lại cả ứng dụng.',
  },
  {
    id: 'tip-wifi',
    title: 'Chuyển hotspot/P2P lên băng tần 5GHz',
    detail: 'Wi-Fi 2.4GHz là nguyên nhân hàng đầu gây rớt khung hình và trễ cảm ứng khi dùng không dây.',
  },
  {
    id: 'tip-libusb',
    title: 'Kích hoạt driver libusb + USB whitelist',
    detail: 'Hạn chế rớt kết nối cáp USB trên đầu Android tùy biến và bỏ qua các thiết bị USB không phải Android Auto.',
  },
  {
    id: 'tip-codec',
    title: 'Tránh fallback sang software video decoding',
    detail: 'Ép giải mã bằng CPU làm nóng máy nhanh và tụt FPS; hãy hạ độ phân giải xuống 720p nếu VPU cũ quá tải.',
  },
];
