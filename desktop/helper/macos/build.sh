#!/usr/bin/env bash
# 编译 macOS 按键辅助程序。若本机工具链支持 x86_64，则生成通用二进制；否则生成当前架构（Apple Silicon）。
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
MIN_MACOS="12.0"

swiftc -O -target "arm64-apple-macosx${MIN_MACOS}" main.swift -o build/mukong-helper-arm64

if swiftc -O -target "x86_64-apple-macosx${MIN_MACOS}" main.swift -o build/mukong-helper-x64 >/dev/null 2>build/x64.log; then
  lipo -create build/mukong-helper-arm64 build/mukong-helper-x64 -output mukong-helper
else
  echo "提示：当前工具链无法交叉编译 x86_64（需要完整 Xcode），改为只生成 arm64 辅助程序。"
  cp build/mukong-helper-arm64 mukong-helper
fi

chmod +x mukong-helper
codesign --force --sign - mukong-helper >/dev/null 2>&1 || true
lipo -info mukong-helper
echo "Built helper/macos/mukong-helper"
