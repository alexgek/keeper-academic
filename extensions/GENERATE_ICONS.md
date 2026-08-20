# Generating Extension Icons

Both browser extensions need PNG icons. You have several options to create them from the included SVG file.

## Option 1: Using ImageMagick (Command Line)

If you have ImageMagick installed:

```bash
# For Firefox
cd extensions/firefox
convert -background none icon.svg -resize 48x48 icon.png
convert -background none icon.svg -resize 96x96 icon@2x.png

# For Chrome
cd ../chrome
convert -background none icon.svg -resize 48x48 icon.png
convert -background none icon.svg -resize 96x96 icon@2x.png
```

### Install ImageMagick:
- **Mac**: `brew install imagemagick`
- **Ubuntu/Debian**: `sudo apt-get install imagemagick`
- **Windows**: Download from https://imagemagick.org/

## Option 2: Online Converter

1. Visit https://cloudconvert.com/svg-to-png
2. Upload `icon.svg`
3. Set output size to 48x48 pixels
4. Download and rename to `icon.png`
5. Repeat with 96x96 for `icon@2x.png`

Other good converters:
- https://convertio.co/svg-png/
- https://image.online-convert.com/convert-to-png

## Option 3: Using Inkscape (GUI)

If you have Inkscape installed:

1. Open `icon.svg` in Inkscape
2. File → Export PNG Image
3. Set width to 48px (height will auto-adjust)
4. Export as `icon.png`
5. Repeat with 96px for `icon@2x.png`

## Option 4: Simple Placeholder (Quick & Easy)

Create a simple colored square as a temporary icon:

### Using macOS Preview:
1. Open Preview
2. File → New from Clipboard
3. Tools → Adjust Size → 48x48
4. Fill with red color
5. Save as PNG

### Using GIMP:
1. File → New → 48x48
2. Fill with color (#e8453c)
3. Export as PNG

### Using Python:
```python
from PIL import Image

# Create 48x48 icon
img = Image.new('RGB', (48, 48), color='#e8453c')
img.save('icon.png')

# Create 96x96 icon
img = Image.new('RGB', (96, 96), color='#e8453c')
img.save('icon@2x.png')
```

## Quick Script (macOS/Linux)

Save this as `generate-icons.sh`:

```bash
#!/bin/bash

# Check if ImageMagick is installed
if ! command -v convert &> /dev/null; then
    echo "ImageMagick not found. Install with: brew install imagemagick"
    exit 1
fi

# Generate Firefox icons
cd firefox
convert -background none icon.svg -resize 48x48 icon.png
convert -background none icon.svg -resize 96x96 icon@2x.png
echo "Firefox icons created"

# Generate Chrome icons
cd ../chrome
convert -background none icon.svg -resize 48x48 icon.png
convert -background none icon.svg -resize 96x96 icon@2x.png
echo "Chrome icons created"

cd ..
echo "All icons generated successfully!"
```

Make it executable and run:
```bash
chmod +x generate-icons.sh
./generate-icons.sh
```

## Verifying Icons

After generating, verify:

1. **Check file exists**:
   ```bash
   ls -lh extensions/firefox/icon*.png
   ls -lh extensions/chrome/icon*.png
   ```

2. **Check dimensions**:
   ```bash
   file extensions/firefox/icon.png    # Should show 48x48
   file extensions/firefox/icon@2x.png # Should show 96x96
   ```

3. **View the icons**: Open in Preview/Image Viewer to confirm they look correct

## Icon Design

The current SVG icon features:
- Red background (#e8453c - Keeper's brand color)
- White document/list icon
- Simple, recognizable design
- Scales well at small sizes

Feel free to modify `icon.svg` with any SVG editor if you want to customize the design!

## Once Icons Are Created

The extensions will work immediately after generating the icons. Just reload the extension:

- **Firefox**: `about:debugging` → Reload
- **Chrome**: `chrome://extensions/` → Reload button

No code changes needed - the extensions are already configured to use these icon files.
