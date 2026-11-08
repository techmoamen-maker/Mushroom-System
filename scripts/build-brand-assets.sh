#!/usr/bin/env bash
# Build every brand asset from the ONE untouched original photo.
# The artwork is never redrawn, recolored or re-illustrated: the original
# JPEG is only cropped to the badge, masked to its circular boundary and
# rescaled. Regenerates derived files in public/.
set -euo pipefail
cd "$(dirname "$0")/.."

ORIG="public/brand/mushroom-logo-original.jpg"  # untouched original bits
IVORY="#FDF7E7"   # sampled from the photo's own ivory backdrop
FOREST="#0F2E1C"  # brand-800 — dark theme background
GOLD="#C9A227"    # gold-500
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 1) Crop the photo to the badge (tight crop box 596x582 @ +81+34).
magick "$ORIG" -crop 596x582+81+34 +repage "$TMP/badge_rgb.png"

# 2) Circular alpha mask (soft 0.5px edge) — keeps the badge, drops corners.
#    NOTE: -alpha off before CopyOpacity; -alpha on was the known-bad way.
magick -size 596x582 xc:black -fill white \
  -draw "ellipse 298,291 293,289 0,360" -blur 0x0.5 "$TMP/mask.png"
magick "$TMP/badge_rgb.png" "$TMP/mask.png" -alpha off \
  -compose CopyOpacity -composite "$TMP/badge.png"

# 3) Transparent square canvases at the derived sizes.
for size in 512 192 64 48; do
  magick "$TMP/badge.png" -resize "${size}x${size}" -background none \
    -gravity center -extent "${size}x${size}" "public/mushroom-badge-${size}.png"
done
# The canonical brand channel the task refers to as /mushroom-logo.png.
magick public/mushroom-badge-512.png public/mushroom-logo.png

# 4) favicons: ICO bundle with 48/32/16 internal images.
magick "$TMP/badge.png" -define icon:auto-resize=48,32,16 public/favicon.ico

# 5) apple-touch-icon (iOS needs OPAQUE square): ivory backdrop, badge centered.
magick -size 180x180 "xc:${IVORY}" \
  \( "$TMP/badge.png" -resize 164x164 \) \
  -gravity center -compose over -composite public/apple-touch-icon.png

# 6) maskable icons: badge at 76% on the dark forest tile (safe area honored).
for size in 512 192; do
  inner=$(( size * 76 / 100 ))
  magick -size "${size}x${size}" "xc:${FOREST}" \
    \( "$TMP/badge.png" -resize "${inner}x${inner}" \) \
    -gravity center -compose over -composite "public/mushroom-badge-maskable-${size}.png"
done

# 7) og:image / share card 1200x630: badge on forest, gold wordmark below.
magick -size 1200x630 "xc:${FOREST}" \
  \( "$TMP/badge.png" -resize 420x420 \) \
  -gravity north -geometry +0+72 -compose over -composite \
  -font public/fonts/Cairo-Variable.ttf -pointsize 60 -fill "${GOLD}" \
  -gravity south -annotate +0+55 "MUSHROOM SYSTEM" \
  public/og-image.png

# 8) splash tile (benches the PWA about/splash look on large screens).
magick -size 1080x1920 "xc:${FOREST}" \
  \( "$TMP/badge.png" -resize 480x480 \) \
  -gravity center -compose over -composite public/mushroom-splash.png

# 9) WebP copies (alpha kept) for hero usage.
magick public/mushroom-badge-512.png -quality 92 public/mushroom-badge-512.webp
magick public/mushroom-badge-192.png -quality 92 public/mushroom-badge-192.webp

echo "brand assets written:"
ls -la public | grep -E "badge|favicon|apple|og-image|splash|mushroom-logo"
