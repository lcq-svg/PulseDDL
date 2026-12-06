#!/bin/bash
set -e

echo "正在彻底卸载 PulseDDL 及其所有本地缓存与配置..."

# 1. 退出正在运行的 PulseDDL
osascript -e 'quit app "PulseDDL"' 2>/dev/null || true
pkill -f "PulseDDL" 2>/dev/null || true
sleep 1

# 2. 删除应用程序本体
rm -rf "/Applications/PulseDDL.app"
rm -rf "$HOME/Applications/PulseDDL.app"

# 3. 删除所有 macOS 配置、缓存、日志与更新残留
rm -rf "$HOME/Library/Application Support/PulseDDL"
rm -rf "$HOME/Library/Application Support/pulseddl"
rm -rf "$HOME/Library/Caches/com.pulseddl.app"
rm -rf "$HOME/Library/Caches/com.pulseddl.app.ShipIt"
rm -rf "$HOME/Library/Caches/pulseddl-updater"
rm -rf "$HOME/Library/Preferences/com.pulseddl.app.plist"
rm -rf "$HOME/Library/Saved Application State/com.pulseddl.app.savedState"
rm -rf "$HOME/Library/Logs/PulseDDL"

echo "✅ PulseDDL 已彻底清理干净，无任何残留文件。"
