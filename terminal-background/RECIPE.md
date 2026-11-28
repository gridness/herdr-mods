# Terminal background

Choose a local image or a muted, looping video to show behind the terminal text in your current Herdr layout. The picker and styling come from [Vercel for Herdr](https://github.com/gridness/herdr-vercel).

![A background image behind two terminal panes in Herdr](preview.png)

## Install

On macOS, copy the whole `mods/terminal-background/` directory into `~/.config/herdr-app/mods/`, or into the `mods/` directory of your custom Herdr home. The directory includes the executable `video-player`. Video playback requires macOS 13 or later. The bundled helper runs on Apple silicon and Intel.

Open a custom layout and choose **Terminal background** from the command palette. Duplicate a built-in layout first. The layout needs a block with `content.tab` set to `active`.

## Images

**Choose image** accepts a readable PNG, JPEG, or WebP up to 48 MiB and 36 megapixels. The mod sets the pane background to the file with cover fit and sets terminal opacity to `0.68`. Keep the file at the selected path. **Remove image** restores the theme background and opacity `1`. Layouts that frame panes only when split show the image after the first split.

## Videos

**Choose video** accepts local MP4, MOV, and M4V files with a video track that macOS can play. The clip loops from the beginning and stays muted, including files with an audio track. Cancelling the picker or choosing an unreadable clip keeps the current background.

The player follows the Herdr window and shows one video across the terminal areas. The sidebar and tabs keep their layout. Herdr’s window blur softens the video, and programs that paint their own cells can cover it. Playback uses the selected file in place.

Open **Terminal background** again and choose **Stop video** to restore the previous image, colors, and opacity. Switching layouts or quitting Herdr also ends playback. If the helper was forcibly killed, reopening the dialog recovers the saved layout.

## How playback works

The mod passes the file path directly to the bundled macOS helper. The helper plays it with AVFoundation in a click-through window immediately behind Herdr. It uses Herdr’s own window capture to find the translucent pane areas when the layout changes. It discards the captured frame after reading its alpha channel. Playback uses stock Herdr and leaves the desktop wallpaper alone.

The helper saves the original layout under `data/terminal-background/video/` before changing its paint settings. On stop it restores the original file. If someone edited the layout during playback, it restores the video settings that still match and keeps their other edits.

## Build and verify

The [Swift source and build script](native/) are included. To rebuild the universal helper on macOS with the Xcode command line tools and Python 3, run `python3 terminal-background/native/build.py` from the repository root.

Run `herdr-app check ~/.config/herdr-app/mods/terminal-background` to check the installed dialog. To verify playback, pick a short clip with sound, watch it cross the loop point, then stop it and check that the previous background returns.
