#!/usr/bin/env bash
set -euo pipefail

# Biên dịch chéo binary Rust siêu gọn cho Mazda Connect CMU150 (NXP i.MX6, ARMv7-A, NEON)
TARGET="armv7-unknown-linux-gnueabihf"
export RUSTFLAGS="-C target-cpu=cortex-a9 -C target-feature=+neon -C link-arg=-s"

if ! command -v cross >/dev/null 2>&1; then
  rustup target add "$TARGET"
  CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABIHF_LINKER=arm-linux-gnueabihf-gcc \
    cargo build --release --target "$TARGET" -p ohu-mazda
else
  cross build --release --target "$TARGET" -p ohu-mazda
fi

OUT="target/$TARGET/release/ohu-mazda"
ls -lh "$OUT"
echo "Hoàn tất! Binary Linux ARMv7 nằm tại: $OUT"
