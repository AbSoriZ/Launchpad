#!/bin/sh
# Builds launcher/mac/LaunchpadWindow from Window.swift for Apple and Intel chips. Needs Apple's command line tools
# (xcode-select --install). Run it on a Mac after changing Window.swift and commit the result with the change.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$arch-apple-macos11" -o "$tmp/$arch" "$here/Window.swift"
done
lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$tmp/LaunchpadWindow"
strip -x "$tmp/LaunchpadWindow"
codesign --force -s - "$tmp/LaunchpadWindow"
cp "$tmp/LaunchpadWindow" "$here/LaunchpadWindow"
chmod +x "$here/LaunchpadWindow"
lipo -archs "$here/LaunchpadWindow"
