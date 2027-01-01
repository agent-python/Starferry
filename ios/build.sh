#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
out="$(mktemp -d)"
app="$out/Payload/Starferry.app"
mkdir -p "$app"
{
  echo 'import Foundation'
  sed -n '/^struct Destination:/,/^}/p' Starferry.swift
  sed -n '/^enum ProfileExpiry {/,/^}/p' Starferry.swift
  cat checks.swift
} > "$out/check.swift"
xcrun swift "$out/check.swift"
sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
xcrun --sdk iphoneos swiftc -swift-version 5 -sdk "$sdk" -target arm64-apple-ios16.0 -O -parse-as-library Starferry.swift -o "$app/Starferry"
cp Info.plist Icon.png first-use.html "$app/"
test -s "$app/first-use.html"
plutil -lint "$app/Info.plist"
xcrun lipo "$app/Starferry" -verify_arch arm64
mkdir -p ../build/ios
dest="$(cd ../build/ios && pwd)/Starferry-unsigned.ipa"
(cd "$out" && /usr/bin/zip -qr Starferry-unsigned.ipa Payload)
cp "$out/Starferry-unsigned.ipa" "$dest"
unzip -t "$dest"
shasum -a 256 "$dest"
