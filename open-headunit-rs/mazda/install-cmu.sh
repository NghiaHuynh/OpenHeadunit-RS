#!/usr/bin/env bash
set -euo pipefail

# Cài đặt an toàn binary ohu-mazda vào phân vùng dữ liệu bền vững trên Mazda Connect CMU150.
# KHÔNG ghi đè thư mục hệ thống /jci để giữ an toàn tuyệt đối cho firmware 59.00.545 4A N.

CMU_IP="${1:-192.168.53.1}"
CMU_USER="${2:-root}"
BIN_PATH="target/armv7-unknown-linux-gnueabihf/release/ohu-mazda"
REMOTE_DIR="/tmp/mnt/data_persist/dev/bin"

if [[ ! -f "$BIN_PATH" ]]; then
  echo "Chưa có binary $BIN_PATH — hãy chạy ./mazda/build-mazda-cmu.sh trước."
  exit 1
fi

ssh "$CMU_USER@$CMU_IP" "mkdir -p $REMOTE_DIR"
scp "$BIN_PATH" "$CMU_USER@$CMU_IP:$REMOTE_DIR/ohu-mazda"
ssh "$CMU_USER@$CMU_IP" "chmod +x $REMOTE_DIR/ohu-mazda && $REMOTE_DIR/ohu-mazda --check"
echo "Đã cài và chạy kiểm tra phần cứng thành công."
