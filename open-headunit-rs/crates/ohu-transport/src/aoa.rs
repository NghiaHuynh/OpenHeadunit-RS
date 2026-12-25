//! Giao thức Android Open Accessory (AOA 2.0) chạy qua rusb.
//! Hỗ trợ: (1) Whitelist bỏ qua iPhone/USB nhớ, (2) Chuyển điện thoại sang mode 0x2D00/2D01,
//! và (3) Mở từ raw file descriptor do Android UsbManager cấp mà không cần quyền root.

use bytes::BytesMut;
use std::time::Duration;
use thiserror::Error;

pub const GOOGLE_VENDOR_ID: u16 = 0x18D1;
pub const APPLE_VENDOR_ID: u16 = 0x05AC;
pub const AOA_PRODUCT_IDS: &[u16] = &[0x2D00, 0x2D01, 0x2D04, 0x2D05];

pub const AOA_GET_PROTOCOL: u8 = 51;
pub const AOA_SEND_STRING: u8 = 52;
pub const AOA_START: u8 = 53;

#[derive(Debug, Clone)]
pub struct AccessoryIdentity {
    pub manufacturer: &'static str,
    pub model: &'static str,
    pub description: &'static str,
    pub version: &'static str,
    pub uri: &'static str,
    pub serial: &'static str,
}

impl Default for AccessoryIdentity {
    fn default() -> Self {
        Self {
            manufacturer: "Android",
            model: "Android Auto",
            description: "Android Auto",
            version: "2.0.1",
            uri: "https://github.com/andreknieriem/open-headunit",
            serial: "OHU-RS-0001",
        }
    }
}

#[derive(Debug, Error)]
pub enum TransportError {
    #[error("Lỗi USB: {0}")]
    Usb(#[from] rusb::Error),
    #[error("Thiết bị không phải Android Auto / không hỗ trợ AOA")]
    AoaUnsupported,
    #[error("Thiết bị đã bị ngắt kết nối")]
    Disconnected,
}

pub fn is_accessory_mode(vendor_id: u16, product_id: u16) -> bool {
    vendor_id == GOOGLE_VENDOR_ID && AOA_PRODUCT_IDS.contains(&product_id)
}

/// Bỏ qua các thiết bị không liên quan (ví dụ ổ flash USB hoặc iPhone đang cắm sạc).
pub fn should_ignore_device(vendor_id: u16, class_code: u8) -> bool {
    vendor_id == APPLE_VENDOR_ID || class_code == 0x08 /* Mass Storage */ || class_code == 0x09 /* Hub */
}

/// Tìm endpoint Bulk IN / OUT đầu tiên trên interface dữ liệu AOA.
pub fn find_bulk_endpoints(device: &rusb::Device<rusb::Context>) -> Result<(u8, u8, u8), TransportError> {
    let config = device.active_config_descriptor()?;
    for interface in config.interfaces() {
        for desc in interface.descriptors() {
            let mut ep_in = None;
            let mut ep_out = None;
            for ep in desc.endpoint_descriptors() {
                if ep.transfer_type() == rusb::TransferType::Bulk {
                    match ep.direction() {
                        rusb::Direction::In if ep_in.is_none() => ep_in = Some(ep.address()),
                        rusb::Direction::Out if ep_out.is_none() => ep_out = Some(ep.address()),
                        _ => {}
                    }
                }
            }
            if let (Some(i), Some(o)) = (ep_in, ep_out) {
                return Ok((desc.interface_number(), i, o));
            }
        }
    }
    Err(TransportError::AoaUnsupported)
}

/// Gửi chuỗi nhận diện AOA 2.0 để điện thoại re-enumerate sang chế độ Android Auto.
pub fn request_aoa_switch<T: rusb::UsbContext>(
    handle: &rusb::DeviceHandle<T>,
    identity: &AccessoryIdentity,
    timeout: Duration,
) -> Result<u16, TransportError> {
    let mut proto = [0u8; 2];
    handle.read_control(0xC0, AOA_GET_PROTOCOL, 0, 0, &mut proto, timeout)?;
    let version = u16::from_le_bytes(proto);
    if version < 1 {
        return Err(TransportError::AoaUnsupported);
    }

    let fields = [
        identity.manufacturer,
        identity.model,
        identity.description,
        identity.version,
        identity.uri,
        identity.serial,
    ];
    for (idx, value) in fields.iter().enumerate() {
        let mut buf = value.as_bytes().to_vec();
        buf.push(0);
        handle.write_control(0x40, AOA_SEND_STRING, 0, idx as u16, &buf, timeout)?;
    }
    handle.write_control(0x40, AOA_START, 0, 0, &[], timeout)?;
    Ok(version)
}

/// Vòng đọc bulk USB an toàn, không lỗi khi hết timeout định kỳ.
pub fn read_bulk_into<T: rusb::UsbContext>(
    handle: &rusb::DeviceHandle<T>,
    ep_in: u8,
    dst: &mut BytesMut,
    chunk_size: usize,
    timeout: Duration,
) -> Result<usize, TransportError> {
    let mut tmp = vec![0u8; chunk_size];
    match handle.read_bulk(ep_in, &mut tmp, timeout) {
        Ok(n) => {
            dst.extend_from_slice(&tmp[..n]);
            Ok(n)
        }
        Err(rusb::Error::Timeout) => Ok(0),
        Err(rusb::Error::NoDevice) => Err(TransportError::Disconnected),
        Err(e) => Err(TransportError::Usb(e)),
    }
}

/// Mở thiết bị trên Android không root bằng raw fd từ UsbDeviceConnection.getFileDescriptor().
#[cfg(target_os = "android")]
pub fn open_from_raw_fd(ctx: &rusb::Context, fd: std::os::unix::io::RawFd) -> Result<rusb::DeviceHandle<rusb::Context>, TransportError> {
    let handle = unsafe { ctx.open_device_with_fd(fd)? };
    Ok(handle)
}
