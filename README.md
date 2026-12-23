# Floating Toolbar for Supernote (test build 0.1)

A floating toolbar for NOTE with four round buttons inside one rounded outline:
Pen (top), Lasso (left), Eraser (right), Settings (bottom).

Built for the **Supernote Manta** (firmware Chauvet 3.30.45 or later). It should also run on the
Nomad, A5 X and A6 X with plugin-capable firmware, but only the Manta is being tested.

## Important: unofficial system calls

Supernote's plugin SDK cannot float a window over a note or switch NOTE's tools. This plugin
does both the way other community plugins do (Notipal, SnapMark):

- the toolbar is an Android overlay window drawn by the plugin's own native code;
- tool switching and "don't ink under the toolbar" go through an undocumented Supernote system
  service (NOTE takes rectangles only, so the toolbar sends one square per button, plus the drag
  tab and the top bubble, while the pen is over it);
- only the toolbar's outline catches the pen and fingers: the empty parts of its rectangular window
  pass touches through to the page (a hidden Android window setting; the Capture tab's "Toolbar
  touch area" line says whether it took effect).

A firmware update can break either. If that happens the toolbar may stop switching tools or
may let the pen write through it; nothing on your notes is changed by these calls.

## Install on the Manta

1. Copy `FloatingToolbar.snplg` into the **MyStyle** folder on the Manta (USB or the Partner app).
2. On the Manta: **Settings → Apps → Plugins → Choose Installation Package**, pick the file.
3. Open a note. The toolbar should appear on the right side.
   It is also listed in NOTE's sidebar as **Floating toolbar** (tap to show/hide).
4. The first time the toolbar shows in a note, Supernote asks to let the plugin **read** and
   **write** files and use the **internet**. Allow all three ("Always allow"). The internet is
   used only by Send to Claude (Test menu). (If an update adds a permission and no prompt
   appears, uninstall and install again.)

Built with `sn-plugin-lib` 0.1.65, which every plugin-capable firmware accepts.

## How it works

| Action | Result |
| --- | --- |
| Tap Pen / Lasso / Eraser (finger or pen) | Switches NOTE to that tool; its button gets a thick ring |
| Tap the tool that is already active | Opens its options beside the toolbar |
| Pen options | A top bar: Keep open (on: its ✥ drag half moves the panel anywhere, with no ink while dragging; it reopens there); Favorites (5 fixed slots: tap a saved pen to use it, its circled × empties the slot, an empty + slot saves the pen in use; favorites are never edited, and the one matching the pen in use is outlined), pen type, size, color (stays open while you adjust; the panel keeps one size) |
| Lasso options | Select All (everything on the page); Move off-page items onto the page (text boxes and pictures that run past the edge are moved back by NOTE's own lasso where it can, else changed directly; one bigger than the page can be shrunk, after asking; off-page writing is slid back with everything else when it all fits on the page) |
| Eraser options | Spot Eraser; Stroke Eraser; Region Eraser (all three are Supernote's own); a line; Erase All (undoable) (asks to confirm; through NOTE's lasso, so NOTE's undo brings it back; the selection box shows for a moment); Clear page (asks to confirm; everything at once, including hidden and off-page items, with no box; NOTE's undo can't bring it back, but Restore page in this panel can, until the plugin restarts). If the lasso is blocked by something hanging off the page, Select All and Erase All move it back (or ask to shrink it) and try again. The choice is remembered, and the eraser button shows a dashed loop in Region mode. |
| Pen stroke that starts on the toolbar or a panel | Leaves no ink (the area is blocked while the pen hovers over it) |
| Pen stroke that starts on the page | Keeps writing under the toolbar and panels |
| NOTE refreshes (e.g. after Settings closes) | The toolbar's chosen tool is kept; a tool picked on NOTE's own toolbar is followed |
| An action fails | Its panel reopens with the reason; Settings > Diagnostics shows the last results |
| Tap Settings | Opens the toolbar's settings; tap again to close them |
| Finger drag (or long press first, if chosen in Settings) | Moves the toolbar (the screen's fast mode keeps it quick); position is remembered; the pen never moves it |
| Toolbar near an edge or corner (Shape: Automatic) | Becomes a row (top/bottom), a column (left/right) or a corner elbow; the diamond elsewhere |
| Three- or four-finger double tap (each if turned on) | Turns the toolbar on / off |
| Finger held still on the toolbar for 2 s (if turned on) | Opens Settings |

Settings, in groups:
- **Toolbar**: Toolbar on, Toolbar size (S/M/L), Show toolbar at startup, Three-finger double tap,
  Four-finger double tap.
- **Shapes tab** (its own tab, a picture, name and Rotate button for each): Automatic, or a fixed
  shape: Diamond, Long diamond, Block, Line, Full corner, L, J, Tetris. Rotate turns a fixed shape
  a quarter turn (Full corner moves to the next corner, Pen staying on the top/bottom arm). Rules
  as the tools grow: Diamond goes triangle, diamond, diamond plus one below, then a tall diamond
  (rows of 1, 2, 2, 1), Long diamond a button at each end, Block rows of
  two, Full corner equal arms (odd = hard corner, even = soft/diagonal), L and J a hard corner
  with the extra button on the long arm (L: Pen at the long arm's end; J: at the short arm's),
  Tetris a bottom row of up to 4 with the rest centered above. Automatic (changes When released or
  While dragging, shown as "Morphing") has two rule sets, switched by tapping its tile (two small pictures show which is on): Normal (Diamond in the middle,
  row/column along an edge, Full corner in a corner) and Alternate (Long diamond, Tetris with its
  long row against the edge, and L or J with the long arm along the screen's longer edge). Its
  Rotate turns the middle shape (the preview shows every turn).
  Auto rotate (fixed shapes): near an edge the shape turns so its widest side lies against it, in
  a corner it fits the corner (L/J long arm along the longer edge); in the middle it keeps its Rotate turn.
  Pictures letter each button (P Pen, L Lasso, E Eraser, S Settings, 1, 2 and 3 custom) and follow
  your own buttons.
  User design: one arrangement for all 7 buttons, dragged with a finger or the pen in a box under
  the tiles. Buttons that aren't turned on show an X but can be placed too; the toolbar shows only
  the ones turned on, each at its own place. Magnet (sticky: a button clicks into one of 16 spots
  touching another once close, and moves freely when pulled away), Move all (drags the whole
  design), Reset (a Line: 1, P, L, E, S, 2, 3) and Center in the box, just above the box. Turning
  Magnet on joins buttons that nearly touch. Two saved layouts (cards in the box's bottom-right):
  Save, Load and ✕ (asks before replacing, emptying, or loading over unsaved changes).
  A preview under the tiles shows the chosen shape with 3-7 buttons (Automatic: its middle, edge
  and corner shapes). Pictures: generated by tools/make_shape_pictures.py (it copies ToolbarView's geometry).
- **Custom buttons** (three, each a pull-down: Off, or what it does): an eraser (spot/stroke/region), a favorite
  slot 1-5 (shows and selects whatever pen is saved there), previous/next/first/last page, Back (switches between this page and the
  page you were on before, also across notes, with an instant picture of the other note's page
  while it loads; page turns are checked about once a second while the toolbar shows),
  MagWrite (opens or closes the box), Insert (a picture, or a PDF or note page through a page
  chooser: swipe the preview, drag the scroll bar, or Go to page; each as a picture or as
  handwriting: a note page's own items, or for pictures and PDFs a scan-line fill of needle strokes
  in black, dark gray and light gray (Handwriting detail Coarse/Medium/Fine and Clean up first
  under the custom button); or a text file, from the top of the page and on new pages after it when
  it's longer; a picture always goes on the Main layer; Remove last insert in the eraser panel takes
  a handwriting insert off again while the page is unchanged), MV2 (opens or closes the two-box
  MagWrite), Text box (an empty text box with a thin border in the middle of the screen with NOTE's
  text settings, opened for typing by a double-tap the plugin sends (or double-tap it yourself);
  an empty one is deleted when the next is made), Insert page (saves the note, adds a page after this one with its template, reloads and turns to
  it), or rotate (turns a fixed shape; on Automatic: turns it in the middle, jumps to the opposite edge
  along an edge, and to the other corner on the same edge in a corner).
- **Button order** (every shape): Pen, Lasso and Eraser together in the center, Settings next to
  them, the custom buttons at the far ends. Along a line: custom 1, Pen, Lasso, Eraser, Settings,
  custom 2; with one custom button it goes at the far end after Settings. L has the Pen's arm
  long, J short. Tetris: Pen, Lasso, Eraser, Settings in the long row, custom buttons above.
- **Scrolling** the Settings page coasts only briefly after the finger lifts (fewer e-ink redraws).
- **Moving**: Moving the toolbar (Drag / Long press / Locked), Magnet (a release near an edge or
  corner snaps it flush against it).
- **Toolbar at the top of the screen**: Supernote opens its pull-down menu on swipes that start at
  the very top, so a quick drag on a toolbar touching the top edge can open it. Space at the top
  (off by default) keeps a 4 mm gap above the toolbar, which makes it less likely; a thin
  see-through bubble outline sits in the gap along the top edge (looks only: touches there do
  nothing). Pull tab at the
  top (on by default) hangs a small tab, one button wide, with a four-way arrow under the toolbar while it's at the
  top (under its middle along the top edge, under its lowest button in a top corner); drag the pull tab
  to move it. With both off, hold the toolbar a moment and drag slowly. Pull tab (always): the tab
  shows everywhere, placed by the shape: in the inside corner of a Full corner, L or J; beside the
  first button of a Diamond's tail; in the open spot where the next button would go (other
  Diamonds, odd Blocks, Tetris's shorter row); centered on the long side facing the middle (Line,
  even Block, a straight User design); the snuggest gap of a User design. It keeps away from
  screen edges.
- **Test menu** (third tab, for development): a pad that describes pen taps, drawing, finger taps
  and drags, hovering and stylus button changes in plain words (unknown events marked "?"), with
  what the screen-wide plugin listener sees too. Focus buttons filter the list; Record / Stop
  saves the raw events and the system log to a file in EXPORT. A recording keeps going while you
  write in a note, until you come back and tap Stop. Send to Claude (testing only): with your
  GitHub token (typed or pasted, or read from a .txt file you pick; saved on the tablet only), Send uploads a report (all diagnostics, settings
  without the token, the test lines) plus the recent system log, and the last recording if chosen,
  to the private test-logs repository.
- **MagWrite** (fifth tab, a test bed for a future separate plugin; src/magwrite.ts and
  MagWriteWindow.java): a box that shows the page under it magnified (1.5×-4×, − and + on its
  bar). Writing in it is shrunk and added to the page as NOTE strokes (official plugin calls:
  createElement, insertPageElements); the eraser end or the bar's eraser button removes strokes it
  touches, or (hold the button) those inside a loop. Opens and closes with a three-finger (option:
  two-finger) spread and pinch, through Capture's input monitor, or with the MagWrite custom button;
  drag it by ✥ (no ink anywhere while the pen moves it) or with a finger anywhere on it (option).
  The pen shows at its real size in the box, so the page gets it shrunk by the zoom (thickness =
  width / zoom). With the box against an edge it shows right up to that edge of the page. The
  magnified page is cached and each stroke is drawn into it piece by piece as it's written; the
  page picture isn't refreshed after writing (only after erasing, when the box moves, or when the
  page changes outside the box). Erased strokes vanish from the box at once; the page's strokes are
  read once when the box opens and kept up to date locally, not read again for every erase. Marker strokes are stored
  with NOTE's marker color codes.
- **MV2** (sixth tab; src/mv2.ts and MV2Window.java): a dashed, see-through frame on the page and
  a writing box that shows the page under the frame, magnified (2×-5×). The frame only
  hovers over the page: drag it with a finger or the pen (it has a no-ink area, so it never marks the
  page) and the box follows what's in it. The box sits at
  the bottom of the screen, or at the top while the frame reaches below three quarters of the screen. Each stroke is added to
  the page, shrunk, when the pen lifts. Live pen (option, experimental) passes the pen on to the page
  as input instead, and falls back to adding strokes if NOTE doesn't draw them. The page picture is
  made on opening, when the frame is let go and after erasing, only while the pen is away. The bar
  (pen only): move the box, frame up a row, left, right, new row (back to where the frame was dropped,
  one row down), Pen/Eraser, zoom, close. The frame moving on by itself is an option, off by default.
  The box's eraser removes any stroke it touches on the current layer.
- **Capture** (fourth tab, a test bed for a future separate plugin; sub-tabs Button, Pen tip,
  Eraser, Fingers, Side bar and Log, with the switch and status lines above them): screen-wide gestures, seen
  through an Android input monitor (unofficial), switch NOTE's tool whether the toolbar shows or
  not. Every input it can name has a pull-down (Off, Pen, Lasso, Eraser, Region eraser, Stroke
  eraser, Favorite pen 1-5, Back to the previous tool): stylus button while hovering (single,
  double, triple press, hold 2 s, held as the pen comes near) and while writing, pen tip double/
  triple tap and hold, eraser end near and double tap, finger taps (1-3, two-finger, long press,
  three/four-finger double tap when the toolbar doesn't use them), and side-bar tap, double tap,
  hold and swipes (read from the system log; first-guess naming). Each shows whether it has been
  seen on this device. Option: return to the previous tool when the pen leaves. Code:
  src/capture.ts, CaptureMonitor.java, SideBarWatcher.java (compiled against stand-ins for two
  hidden Android classes in android/app/stubs).
- **Settings screen**: Show Settings button (off = 3-button triangle), Hold 2 seconds to open
  Settings, Hide toolbar while Settings is open.
- **Eraser**: Default Eraser (Last used / Spot / Stroke / Region, applied each time the plugin
  starts). Erase All (undoable) and Clear page are in the eraser panel.
- **Pen panel**: Keep open (in the top bar; ✕ or the Pen button closes it).
- **Plugin**: **Uninstall…** (opens this plugin's page in Supernote Settings; for now also in the title bar).
With the Settings button hidden, open settings from the plugin's entry in Supernote's plugin
settings.

## Known gaps

- **Erasers**: the toolbar selects Supernote's own Spot, Stroke and Region erasers by sending the pen service the values it records for each (spot: ink type 16, width 1900, color 255; stroke: type 9, width 3400, color 255; region: type 3, width 400). These are unofficial and a firmware update may change them.
- **Pen favorites** are the toolbar's own: Supernote's favorites can't be read by plugins.
- **Landscape** is untested; the no-ink area may be in the wrong place when rotated.
- The pen size label maps raw widths with community-measured tables (Manta, Nomad, A5 X).
- The Settings screen still has a Diagnostics section, for testing.

## Test checklist (please report what fails)

1. Toolbar appears in a note; outline and icons look right; size label under the pen.
2. Tap Pen, Lasso, Eraser with a **finger**: NOTE switches tools each time.
3. Same with the **pen tip**: tools switch, and **no ink mark** is left under the toolbar.
4. Write right next to the toolbar: writing works normally. A line started on the page and
   drawn through the toolbar or an open panel writes without a gap.
5. Tap the active Pen again: options panel opens; change type, size and color; writing changes;
   size label updates.
6. Lasso > Select All: everything on the page is selected.
7. Eraser > Regular Eraser erases; Erase All asks, then clears everything on this page.
8. Drag with a finger; close and reopen the note: toolbar is where you left it.
   Dragging with the pen does not move it.
9. Settings: each size; Long press needs a ½ s hold before dragging, Locked blocks it; Settings button off gives a triangle;
   three- and four-finger double taps toggle (each only with its own count of fingers); restart the tablet with "Show at startup" on.
10. Switch tools with NOTE's own toolbar, then double-tap on the floating toolbar: the right
    panel opens.

## Build from source

Needs Node 18+, JDK 17, Android SDK 35 (`ANDROID_HOME`).

```sh
npm install
./buildPlugin.sh          # output: build/outputs/FloatingToolbar.snplg
```

`buildPlugin.sh` and the Android build setup come from SnapMark (MIT, see LICENSE.SnapMark).
