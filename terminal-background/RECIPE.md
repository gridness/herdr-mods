# Terminal background

Choose a local image to show behind the text in every terminal pane in the current layout. The picker and styling come from [Vercel for Herdr](https://github.com/gridness/herdr-vercel).

![A background image behind two terminal panes in Herdr](preview.png)

## What you see

**Terminal background** opens a 410 × 156 dialog using your layout's colors. The dialog shows the current image name, a button to choose an image, and a remove button when an image is set.

## How it behaves

- **Choose image** opens the system file picker. A valid image fills each terminal pane with cover fit and the terminal opacity changes to `0.68`.
- **Remove image** restores the theme's solid `background` color and opacity `1`. Cancelling the picker keeps the current image.

## Built from

On macOS, copy `mods/terminal-background/` to `~/.config/herdr-app/mods/`. Switch to a custom layout, then choose **Terminal background** from the command palette. For a built-in layout, duplicate it first.

The mod uses `pickFiles()` and validates the selected file locally with `/usr/bin/stat` and `/usr/bin/sips`. It updates the active terminal tab block's `content.pane.background` and the current layout's root `terminal_opacity` with `writeTextFile()`. It uses the image in place.

## Watch out

- Use a readable PNG, JPEG, or WebP up to 48 MiB and 36 megapixels. Keep it at the selected path. Terminal programs that paint their own background can cover the image.
- The active layout needs a block with `content.tab: "active"`. Layouts that frame split panes only show the image after you split the tab. The mod changes the active layout file only.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/terminal-background` passes.
- Choosing a valid image shows it in split terminal panes. Removing restores the solid background. Unsupported files and cancelled picks leave the layout as it was.
