//! Quản lý an toàn layer hiển thị JCI/framebuffer trên Mazda Connect CMU150 (NXP i.MX6).
//! Nguyên tắc an toàn:
//!   - KHÔNG bao giờ ghi đè thư mục hệ thống /jci hoặc kill tiến trình camera lùi.
//!   - Chỉ thay đổi alpha/color-key của i.MX6 framebuffer khi bật tường minh qua OHU_JCI_MODE.
//!   - Luôn tự khôi phục trạng thái hiển thị gốc trong Drop (khi thoát, rớt kết nối, Ctrl+C).
//!
//! Biến môi trường hỗ trợ:
//!   - OHU_JCI_MODE=overlay|alpha|colorkey|none  (mặc định: overlay — chỉ chẩn đoán & giữ nguyên fb)
//!   - OHU_JCI_FB_DEV=/dev/fb0                   (hoặc /dev/fb1 tùy cấu hình màn xe thực tế)
//!   - OHU_JCI_ALPHA=0..255                      (dùng khi mode=alpha; 0 = trong suốt hoàn toàn để lộ VPU)
//!   - OHU_JCI_COLORKEY=0x000000                 (dùng khi mode=colorkey; mã RGB hex)

use std::fs::{self, File, OpenOptions};
use std::path::Path;

#[derive(Debug, Clone)]
pub struct FbInfo {
    pub dev: String,
    pub name: String,
    pub virtual_size: String,
    pub bpp: String,
}

#[derive(Debug, Clone)]
pub struct JciDisplayProbe {
    pub framebuffers: Vec<FbInfo>,
    pub jci_processes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JciLayerMode {
    None,
    Overlay,
    GlobalAlpha { alpha: u8 },
    ColorKey { rgb: u32 },
}

impl JciLayerMode {
    pub fn from_env() -> Self {
        let mode = std::env::var("OHU_JCI_MODE")
            .unwrap_or_else(|_| "overlay".into())
            .trim()
            .to_ascii_lowercase();

        match mode.as_str() {
            "none" => Self::None,
            "alpha" => {
                let alpha = std::env::var("OHU_JCI_ALPHA")
                    .ok()
                    .and_then(|s| s.trim().parse::<u8>().ok())
                    .unwrap_or(0);
                Self::GlobalAlpha { alpha }
            }
            "colorkey" => {
                let raw = std::env::var("OHU_JCI_COLORKEY").unwrap_or_else(|_| "0x000000".into());
                let cleaned = raw.trim().trim_start_matches("0x").trim_start_matches("0X");
                let rgb = u32::from_str_radix(cleaned, 16).unwrap_or(0x000000);
                Self::ColorKey { rgb }
            }
            _ => Self::Overlay,
        }
    }

    pub fn label(&self) -> String {
        match *self {
            Self::None => "none (giữ nguyên framebuffer)".into(),
            Self::Overlay => "overlay (an toàn — để V4L2/VPU tự xuất layer)".into(),
            Self::GlobalAlpha { alpha } => format!("alpha (MXCFB_SET_GBL_ALPHA alpha={alpha})"),
            Self::ColorKey { rgb } => format!("colorkey (MXCFB_SET_CLR_KEY rgb=0x{rgb:06X})"),
        }
    }
}

pub fn probe_jci_display() -> JciDisplayProbe {
    let mut framebuffers = Vec::new();
    for idx in 0..=2 {
        let dev = format!("/dev/fb{idx}");
        let sys = format!("/sys/class/graphics/fb{idx}");
        if !Path::new(&dev).exists() && !Path::new(&sys).exists() {
            continue;
        }
        let read_attr = |attr: &str| -> String {
            fs::read_to_string(format!("{sys}/{attr}"))
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| "?".into())
        };
        framebuffers.push(FbInfo {
            dev,
            name: read_attr("name"),
            virtual_size: read_attr("virtual_size"),
            bpp: read_attr("bits_per_pixel"),
        });
    }

    let mut jci_processes = Vec::new();
    if let Ok(entries) = fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let pid = name.to_string_lossy();
            if !pid.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let comm_path = entry.path().join("comm");
            if let Ok(comm) = fs::read_to_string(comm_path) {
                let c = comm.trim();
                let lower = c.to_ascii_lowercase();
                if lower.contains("jci")
                    || lower.contains("opera")
                    || lower.contains("rvc")
                    || lower.contains("camera")
                {
                    jci_processes.push(format!("{c}({pid})"));
                }
            }
        }
    }
    jci_processes.sort();
    jci_processes.truncate(10);

    JciDisplayProbe {
        framebuffers,
        jci_processes,
    }
}

#[cfg(target_os = "linux")]
mod mxcfb {
    use std::fs::File;
    use std::io;
    use std::os::unix::io::AsRawFd;

    // Định nghĩa chuẩn từ <linux/mxcfb.h> trên kernel NXP i.MX6:
    //   _IOW('F', 0x21, struct mxcfb_gbl_alpha)  -> 0x40084621
    //   _IOW('F', 0x22, struct mxcfb_color_key)  -> 0x40084622
    const MXCFB_SET_GBL_ALPHA: usize = 0x4008_4621;
    const MXCFB_SET_CLR_KEY: usize = 0x4008_4622;

    #[repr(C)]
    struct MxcFbGblAlpha {
        enable: i32,
        alpha: i32,
    }

    #[repr(C)]
    struct MxcFbColorKey {
        enable: i32,
        color_key: u32,
    }

    extern "C" {
        fn ioctl(fd: i32, request: usize, ...) -> i32;
    }

    pub fn set_global_alpha(file: &File, enable: bool, alpha: u8) -> io::Result<()> {
        let param = MxcFbGblAlpha {
            enable: i32::from(enable),
            alpha: i32::from(alpha),
        };
        let rc = unsafe {
            ioctl(
                file.as_raw_fd(),
                MXCFB_SET_GBL_ALPHA,
                &param as *const MxcFbGblAlpha,
            )
        };
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub fn set_color_key(file: &File, enable: bool, rgb: u32) -> io::Result<()> {
        let param = MxcFbColorKey {
            enable: i32::from(enable),
            color_key: rgb & 0x00FF_FFFF,
        };
        let rc = unsafe {
            ioctl(
                file.as_raw_fd(),
                MXCFB_SET_CLR_KEY,
                &param as *const MxcFbColorKey,
            )
        };
        if rc < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod mxcfb {
    use std::fs::File;
    use std::io;

    pub fn set_global_alpha(_file: &File, _enable: bool, _alpha: u8) -> io::Result<()> {
        Err(io::Error::other("mxcfb chỉ hỗ trợ trên Linux i.MX6"))
    }

    pub fn set_color_key(_file: &File, _enable: bool, _rgb: u32) -> io::Result<()> {
        Err(io::Error::other("mxcfb chỉ hỗ trợ trên Linux i.MX6"))
    }
}

/// Guard RAII đảm bảo mọi thay đổi alpha / color-key trên framebuffer JCI
/// đều tự động trả về nguyên trạng khi `ohu-mazda` kết thúc.
pub struct JciLayerGuard {
    pub mode: JciLayerMode,
    pub fb_dev: String,
    fb_file: Option<File>,
    applied: bool,
}

impl JciLayerGuard {
    pub fn acquire_from_env() -> Self {
        let mode = JciLayerMode::from_env();
        let fb_dev = std::env::var("OHU_JCI_FB_DEV")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                // Ưu tiên /dev/fb1 (overlay layer) nếu tồn tại trên i.MX6, ngược lại /dev/fb0.
                if Path::new("/dev/fb1").exists() {
                    "/dev/fb1".into()
                } else {
                    "/dev/fb0".into()
                }
            });

        let mut guard = Self {
            mode,
            fb_dev,
            fb_file: None,
            applied: false,
        };
        guard.apply();
        guard
    }

    fn apply(&mut self) {
        match self.mode {
            JciLayerMode::None | JciLayerMode::Overlay => {}
            JciLayerMode::GlobalAlpha { alpha } => {
                match OpenOptions::new().read(true).write(true).open(&self.fb_dev) {
                    Ok(file) => {
                        match mxcfb::set_global_alpha(&file, true, alpha) {
                            Ok(()) => {
                                println!(
                                    "[OHU-JCI] Đã bật global alpha={alpha} trên {} (sẽ tự khôi phục khi thoát).",
                                    self.fb_dev
                                );
                                self.fb_file = Some(file);
                                self.applied = true;
                            }
                            Err(e) => {
                                eprintln!(
                                    "[OHU-JCI] Không đặt được global alpha trên {}: {e}. Tiếp tục ở chế độ overlay thường.",
                                    self.fb_dev
                                );
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!(
                            "[OHU-JCI] Không mở được {}: {e}. Tiếp tục ở chế độ overlay thường.",
                            self.fb_dev
                        );
                    }
                }
            }
            JciLayerMode::ColorKey { rgb } => {
                match OpenOptions::new().read(true).write(true).open(&self.fb_dev) {
                    Ok(file) => {
                        match mxcfb::set_color_key(&file, true, rgb) {
                            Ok(()) => {
                                println!(
                                    "[OHU-JCI] Đã bật color-key=0x{rgb:06X} trên {} (sẽ tự khôi phục khi thoát).",
                                    self.fb_dev
                                );
                                self.fb_file = Some(file);
                                self.applied = true;
                            }
                            Err(e) => {
                                eprintln!(
                                    "[OHU-JCI] Không đặt được color-key trên {}: {e}. Tiếp tục ở chế độ overlay thường.",
                                    self.fb_dev
                                );
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!(
                            "[OHU-JCI] Không mở được {}: {e}. Tiếp tục ở chế độ overlay thường.",
                            self.fb_dev
                        );
                    }
                }
            }
        }
    }

    pub fn restore(&mut self) {
        if !self.applied {
            return;
        }
        if let Some(ref file) = self.fb_file {
            let res = match self.mode {
                JciLayerMode::GlobalAlpha { .. } => mxcfb::set_global_alpha(file, false, 255),
                JciLayerMode::ColorKey { .. } => mxcfb::set_color_key(file, false, 0),
                JciLayerMode::None | JciLayerMode::Overlay => Ok(()),
            };
            if let Err(e) = res {
                eprintln!("[OHU-JCI] Lỗi khi khôi phục {}: {e}", self.fb_dev);
            } else {
                println!("[OHU-JCI] Đã khôi phục layer gốc trên {}.", self.fb_dev);
            }
        }
        self.applied = false;
        self.fb_file = None;
    }
}

impl Drop for JciLayerGuard {
    fn drop(&mut self) {
        self.restore();
    }
}
