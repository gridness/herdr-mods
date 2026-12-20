# Terminal background

Choose a local image or play a muted video playlist behind the terminal text in your current Herdr layout. The picker and styling come from [Vercel for Herdr](https://github.com/gridness/herdr-vercel).

![A background image behind two terminal panes in Herdr](preview.png)

## Install

On macOS, copy the whole `mods/terminal-background/` directory into `~/.config/herdr-app/mods/`, or into the `mods/` directory of your custom Herdr home. The directory includes the executable `video-player`. Video playback requires macOS 13 or later. The bundled helper runs on Apple silicon and Intel.

Open a custom layout and choose **Terminal background** from the command palette. Duplicate a built-in layout first. The layout needs a block with `content.tab` set to `active`.

## Images

On the **Image** tab, **Choose image…** accepts a readable PNG, JPEG, or WebP up to 48 MiB and 36 megapixels. On standard layouts, the mod sets the pane background to the file with cover fit and sets terminal opacity to `0.68`; **Remove** restores the theme background and opacity `1`. On translucent glass layouts (where `colors.background` has `00` alpha, such as Herdr Glass), it sets the root window `background` instead so translucent rounded panes stay clipped cleanly on all four corners with `terminal_opacity: 0`, and **Remove** restores the previous wallpaper. Keep the file at the selected path. Layouts that frame panes only when split show pane images after the first split.

To keep a library, put images in `~/.herdr-terminal-backgrounds/images/`. **Browse library images…** lists the files there by name. Click one to use it.

## Videos

On the **Video** tab, **Choose videos…** accepts one or more local MP4, MOV, and M4V files with a video track that macOS can play. Use Command-click or Shift-click to select several. Playback follows the order returned by the file picker, then repeats the whole list. Every clip stays muted. Cancelling or choosing an unreadable clip keeps the current background. Video playback is disabled on translucent glass layouts because the pane mask overlaps translucent glass cards.

**Play videos folder** reads `~/.herdr-terminal-backgrounds/videos/` and plays its videos in filename order, with `2.mov` before `10.mov`. Add numeric prefixes to set the order. The mod reads the folder each time you start playback and skips hidden files, subdirectories, and other formats. Both library buttons create their folder on first use.

The player follows the Herdr window and shows the current clip across the terminal areas. The sidebar and tabs keep their layout. macOS hides the player in Mission Control. It keeps its full window size so the video already covers the terminals when you return. Herdr’s window blur softens the video, and programs that paint their own cells can cover it. Playback uses your files in place.

Herdr remembers the video selection for each custom layout. Playback starts from the beginning when you reopen Herdr or return to that layout. A file playlist keeps the selected order, and a folder playlist reads the folder again.

Open **Terminal background** again and choose **Stop video** to forget the selection and restore the previous image, colors, and opacity. If the helper was forcibly killed, reopening the dialog restores the layout's paint settings and lets you clear the saved selection.

## How playback works

The mod passes the selected files or folder to the bundled macOS helper. The helper plays the videos with AVFoundation in a click-through window immediately behind Herdr. It uses Herdr’s own window capture to find the translucent pane areas when the layout changes. It discards the captured frame after reading its alpha channel. Playback uses stock Herdr and leaves the desktop wallpaper alone.

The helper records the selection in a hidden floating block in the layout. That block starts playback when Herdr loads the layout. The helper saves the layout's paint settings under `data/terminal-background/video/` before changing them and restores them when the player exits. If someone edited the layout during playback, it restores the settings that still match and keeps their other edits.

## Build and verify

The [Swift source and build script](native/) are included. To rebuild the universal helper on macOS with the Xcode command line tools and Python 3, run `python3 terminal-background/native/build.py` from the repository root.

Run `herdr-app check ~/.config/herdr-app/mods/terminal-background` to check the installed dialog. To verify playback, pick a short clip with sound, watch it cross the loop point, then stop it and check that the previous background returns.
