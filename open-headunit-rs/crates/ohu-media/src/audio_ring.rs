//! Bộ đệm vòng lock-free SPSC cho PCM âm thanh (Media 48kHz stereo / Guidance 16kHz mono).
//! Tách luồng đọc I/O khỏi luồng phát real-time AAudio/AudioTrack để triệt tiêu khựng do GC.

use ringbuf::{
    traits::{Consumer, Observer, Producer, Split},
    HeapRb,
};

#[derive(Debug, Clone, Copy)]
pub struct AudioFormat {
    pub sample_rate: u32,
    pub channels: u16,
    pub bytes_per_sample: u16,
}

impl AudioFormat {
    pub const MEDIA_48K_STEREO: Self = Self {
        sample_rate: 48_000,
        channels: 2,
        bytes_per_sample: 2,
    };

    pub const GUIDANCE_16K_MONO: Self = Self {
        sample_rate: 16_000,
        channels: 1,
        bytes_per_sample: 2,
    };

    pub const fn bytes_per_ms(self) -> usize {
        (self.sample_rate as usize * self.channels as usize * self.bytes_per_sample as usize) / 1000
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct AudioStats {
    pub pushed_bytes: u64,
    pub dropped_bytes: u64,
    pub underrun_events: u64,
}

pub struct AudioRing {
    producer: ringbuf::HeapProd<u8>,
    consumer: ringbuf::HeapCons<u8>,
    capacity: usize,
    prebuffer_bytes: usize,
    primed: bool,
    pub stats: AudioStats,
}

impl AudioRing {
    /// Gợi ý: buffer_ms = 120ms, prebuffer_ms = 30ms giúp êm tiếng ngay cả trên Wi-Fi.
    pub fn for_format(fmt: AudioFormat, buffer_ms: usize, prebuffer_ms: usize) -> Self {
        let capacity = (fmt.bytes_per_ms() * buffer_ms).max(4096);
        let prebuffer_bytes = (fmt.bytes_per_ms() * prebuffer_ms).min(capacity / 2);
        let rb = HeapRb::<u8>::new(capacity);
        let (producer, consumer) = rb.split();
        Self {
            producer,
            consumer,
            capacity,
            prebuffer_bytes,
            primed: false,
            stats: AudioStats::default(),
        }
    }

    pub fn push_pcm(&mut self, pcm: &[u8]) -> usize {
        let written = self.producer.push_slice(pcm);
        self.stats.pushed_bytes += written as u64;
        if written < pcm.len() {
            self.stats.dropped_bytes += (pcm.len() - written) as u64;
        }
        if !self.primed && self.consumer.occupied_len() >= self.prebuffer_bytes {
            self.primed = true;
        }
        written
    }

    pub fn pop_pcm(&mut self, out: &mut [u8]) -> usize {
        if !self.primed {
            out.fill(0);
            return 0;
        }
        let read = self.consumer.pop_slice(out);
        if read < out.len() {
            out[read..].fill(0);
            self.stats.underrun_events += 1;
            if read == 0 {
                self.primed = false;
            }
        }
        read
    }

    pub fn occupied_len(&self) -> usize {
        self.consumer.occupied_len()
    }

    pub fn is_primed(&self) -> bool {
        self.primed
    }

    /// Đọc đúng đủ 1 period PCM (không chèn byte 0 giả khi chưa đủ mẫu),
    /// giúp ALSA aplay nhận luồng nhịp đều và tránh tiếng click/lẹt xẹt.
    pub fn pop_exact(&mut self, out: &mut [u8]) -> usize {
        if !self.primed || self.consumer.occupied_len() < out.len() {
            return 0;
        }
        self.consumer.pop_slice(out)
    }

    pub fn fill_ratio(&self) -> f32 {
        if self.capacity == 0 {
            return 0.0;
        }
        self.consumer.occupied_len() as f32 / self.capacity as f32
    }

    pub fn clear(&mut self) {
        self.consumer.clear();
        self.primed = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_prebuffer_before_playing() {
        let mut ring = AudioRing::for_format(AudioFormat::MEDIA_48K_STEREO, 120, 20);
        let mut out = vec![1u8; 512];
        assert_eq!(ring.pop_pcm(&mut out), 0);
        assert!(out.iter().all(|&b| b == 0));

        let payload = vec![0x42u8; AudioFormat::MEDIA_48K_STEREO.bytes_per_ms() * 25];
        ring.push_pcm(&payload);
        assert_eq!(ring.pop_pcm(&mut out), 512);
        assert!(out.iter().all(|&b| b == 0x42));
    }
}
