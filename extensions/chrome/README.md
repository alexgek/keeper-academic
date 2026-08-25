# Keeper Chrome Extension

This extension allows you to save articles directly to your Keeper library from any webpage.

## Features

- One-click save from toolbar button
- Add tags while saving
- Popup interface for quick access
- Configurable server URL
- Works with self-hosted Keeper instances

## Installation

### For Development/Testing

1. Open Chrome (or any Chromium-based browser like Edge, Brave, etc.)
2. Navigate to `chrome://extensions/`
3. Enable "Developer mode" in the top right
4. Click "Load unpacked"
5. Select this folder

The extension will be loaded and will remain until you remove it.

### Creating PNG Icons

The extension needs PNG icons. You can create them from the SVG:

**Using ImageMagick (if installed):**
```bash
convert -background none icon.svg -resize 48x48 icon.png
convert -background none icon.svg -resize 96x96 icon@2x.png
```

**Or use any online SVG to PNG converter:**
- Go to https://cloudconvert.com/svg-to-png
- Upload `icon.svg`
- Convert to 48x48 (save as `icon.png`)
- Convert to 96x96 (save as `icon@2x.png`)

**Or use a simple placeholder:**
Create a 48x48 red square PNG as a placeholder icon.

## Usage

### Quick Save
1. Click the Keeper icon in the toolbar
2. Optionally add tags (comma-separated)
3. Click "Save Article"

### Configure Server URL
1. Click the Keeper icon
2. Click "Settings" at the bottom
3. Enter your Keeper server URL (e.g. https://keeper.your-subdomain.workers.dev) and your access token
4. Click "Save Settings"

## Requirements

- Chrome 88 or higher (Manifest V3)
- Works with Edge, Brave, and other Chromium-based browsers
- A running Keeper instance (deployed to Cloudflare Workers, or `npx wrangler dev` at http://localhost:8787)

## Permissions

The extension requires:
- `activeTab`: To access the current page URL
- `storage`: To save server URL preferences

## Troubleshooting

**"Failed to save" error:**
- Make sure Keeper server is running
- Check the server URL in settings
- Verify the server is accessible from your browser

**"Article already exists" message:**
- The URL is already in your Keeper library
- This is normal and not an error

**Extension not working:**
- Check browser console for errors (F12)
- Verify manifest.json is valid
- Make sure all files are in the correct location
- Try reloading the extension

## Differences from Firefox Version

This Chrome extension uses Manifest V3, which has some differences:
- Uses `chrome` API instead of `browser` API
- `action` instead of `browser_action`

Neither version ships a background script. Saving happens entirely in the popup
(`popup.js`); the old `background.js` listened for `action.onClicked`, which
never fires while a `default_popup` is set, so it was unreachable code.
