//! Ánh xạ sự kiện cảm ứng (800x480) và nút xoay Commander Knob từ Linux /dev/input/event*.
//! Định dạng chuẩn Linux struct input_event (32-bit ARMv7 = 16 bytes: sec, usec, type, code, value).

use std::fs::File;
use std::io::Read;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MazdaInputEvent {
    TouchDown { x: i32, y: i32 },
    TouchMove { x: i32, y: i32 },
    TouchUp { x: i32, y: i32 },
    CommanderKey(i32), // Ánh xạ sang mã phím Android KEYCODE_*
}

const EV_KEY: u16 = 0x01;
const EV_REL: u16 = 0x02;
const EV_ABS: u16 = 0x03;

const ABS_MT_POSITION_X: u16 = 0x35;
const ABS_MT_POSITION_Y: u16 = 0x36;
const BTN_TOUCH: u16 = 0x14A;
const REL_WHEEL: u16 = 0x08;

/// Đọc 1 struct input_event 16 byte trên kiến trúc ARMv7 32-bit (little-endian).
#[cfg(target_pointer_width = "32")]
pub fn read_raw_event(file: &mut File) -> std::io::Result<Option<(u16, u16, i32)>> {
    let mut buf = [0u8; 16];
    let n = file.read(&mut buf)?;
    if n < 16 {
        return Ok(None);
    }
    let ev_type = u16::from_le_bytes([buf[8], buf[9]]);
    let ev_code = u16::from_le_bytes([buf[10], buf[11]]);
    let ev_val = i32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]);
    Ok(Some((ev_type, ev_code, ev_val)))
}

#[cfg(target_pointer_width = "64")]
pub fn read_raw_event(file: &mut File) -> std::io::Result<Option<(u16, u16, i32)>> {
    let mut buf = [0u8; 24];
    let n = file.read(&mut buf)?;
    if n < 24 {
        return Ok(None);
    }
    let ev_type = u16::from_le_bytes([buf[16], buf[17]]);
    let ev_code = u16::from_le_bytes([buf[18], buf[19]]);
    let ev_val = i32::from_le_bytes([buf[20], buf[21], buf[22], buf[23]]);
    Ok(Some((ev_type, ev_code, ev_val)))
}

#[derive(Default)]
pub struct TouchMapper {
    pub last_x: i32,
    pub last_y: i32,
}

impl TouchMapper {
    /// Chuẩn hóa tọa độ thô từ panel cảm ứng sang đúng 800x480 và map phím Commander Knob.
    pub fn decode(&mut self, ev_type: u16, ev_code: u16, ev_val: i32) -> Option<MazdaInputEvent> {
        match ev_type {
            EV_ABS => {
                if ev_code == ABS_MT_POSITION_X {
                    self.last_x = ev_val.clamp(0, 800);
                } else if ev_code == ABS_MT_POSITION_Y {
                    self.last_y = ev_val.clamp(0, 480);
                }
                Some(MazdaInputEvent::TouchMove { x: self.last_x, y: self.last_y })
            }
            EV_KEY if ev_code == BTN_TOUCH => {
                if ev_val > 0 {
                    Some(MazdaInputEvent::TouchDown { x: self.last_x, y: self.last_y })
                } else {
                    Some(MazdaInputEvent::TouchUp { x: self.last_x, y: self.last_y })
                }
            }
            EV_REL if ev_code == REL_WHEEL => {
                // Xoay núm Commander -> DPAD_RIGHT (22) / DPAD_LEFT (21)
                Some(MazdaInputEvent::CommanderKey(if ev_val > 0 { 22 } else { 21 }))
            }
            EV_KEY if ev_val == 1 => {
                // Enter (28) -> DPAD_CENTER (23), Esc/Back (1) -> BACK (4), Home (102) -> HOME (3)
                let mapped = match ev_code {
                    28 => 23,
                    1 => 4,
                    102 => 3,
                    _ => return None,
                };
                Some(MazdaInputEvent::CommanderKey(mapped))
            }
            _ => None,
        }
    }
}
