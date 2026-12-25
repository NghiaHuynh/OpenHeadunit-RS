#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-test}"

case "$MODE" in
  test)
    cargo test --workspace
    ;;
  bench)
    cargo run --release -p ohu-cli -- --bench
    ;;
  android)
    if ! command -v cargo-ndk >/dev/null 2>&1; then
      echo "Đang cài cargo-ndk..."
      cargo install cargo-ndk
    fi
    rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
    OUT_DIR="${2:-./android/jniLibs}"
    cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 -o "$OUT_DIR" build --release -p ohu-jni
    echo "Đã xuất thư viện native tại: $OUT_DIR"
    ;;
  *)
    echo "Dùng: ./build.sh [test|bench|android <out_dir>]"
    exit 1
    ;;
esac
