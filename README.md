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
  pass touches through to the page (a hidden Android window setting; the Shortcuts tab's "Toolbar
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
- **Layouts tab**: three sub-tabs, Shapes, User design and Freeform. Use this layout at the top of each picks the one the
  toolbar has; the others keep what was set in them and can be changed meanwhile.
- **Layouts > Shapes** (a picture, name and Rotate button for each): Automatic, or a fixed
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
  A preview under the tiles shows the chosen shape with 3-7 buttons (Automatic: its middle, edge
  and corner shapes). Pictures: generated by tools/make_shape_pictures.py (it copies ToolbarView's geometry).
- **Layouts > User design**: one arrangement for all 7 buttons, dragged with a finger or the pen in a box. Buttons that aren't turned on show an X but can be placed too; the toolbar shows only
  the ones turned on, each at its own place. Magnet (sticky: a button clicks into one of 16 spots
  touching another once close, and moves freely when pulled away), Move all (drags the whole
  design), Reset (a Line: 1, P, L, E, S, 2, 3) and Center in the box, just above the box. Turning
  Magnet on joins buttons that nearly touch. Two saved layouts (cards in the box's bottom-right):
  Save, Load and ✕ (asks before replacing, emptying, or loading over unsaved changes). Rotate turns
  the design on the note, not in the box.
- **Layouts > Freeform**: every button on its own, anywhere on the screen, with no outline around them and the page free in
  between. Settings shows the whole screen in small with all 7 buttons (an X on those that aren't on), dragged with a finger or
  the pen; they never overlap. Magnet (its own switch, on at first) clicks a button in beside another one, or against the edges
  and corners. Lasso moves several together. Default (Pen, Lasso, Eraser, Settings down the right edge from the top; 1, 2, 3
  up from the bottom) can always be loaded, and there are two slots as in User design. A layout is fitted to another toolbar
  size or a turned screen by itself. The buttons are locked on the note, unless Move buttons on the note is on (off at first):
  hold any button with one finger and drag a different one with another. That never taps either button, and
  touching the second one cancels Hold 2 seconds to open Settings (held alone, it opens as usual). No pull tab, dragging, space at the top or auto
  rotate here: those are gray in Settings. Code: src/freeform.ts (places), FreeToolbar.java (a small window per button).
- **Custom buttons** (three, each a pull-down: Off, or what it does): an eraser (spot/stroke/region), a favorite
  slot 1-5 (shows and selects whatever pen is saved there), previous/next/first/last page, Back (switches between this page and the
  page you were on before, also across notes, with an instant picture of the other note's page
  while it loads; page turns are checked about once a second while the toolbar shows),
  MagWrite (opens or closes the box), Insert (a picture, or a PDF or note page through a page
  chooser: swipe the preview, drag the scroll bar, or Go to page; all go in as a picture, a note page also as
  handwriting: its own items, copied; or a text file, from the top of the page and on new pages after it when
  it's longer; a picture always goes on the Main layer; Remove last insert in the eraser panel takes
  a handwriting insert off again while the page is unchanged), Text box (an empty text box with a thin border in the middle of the screen with NOTE's
  text settings, opened for typing by a double-tap the plugin sends (or double-tap it yourself);
  an empty one is deleted when the next is made), Insert page (saves the note, adds a page after this one with its template, reloads and turns to
  it), or rotate (turns a fixed shape; on Automatic: turns it in the middle, jumps to the opposite edge
  along an edge, and to the other corner on the same edge in a corner; nothing in Freeform).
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
- **MagWrite** (fifth tab; src/magwrite.ts and MagWriteWindow.java): small writing made easy. A see-through frame with a black border on the page and
  a writing box that shows the page under the frame, magnified (1.5×-6×, 2× to start; less zoom, larger frame). The frame only
  hovers over the page: drag it with a finger or the pen (ink is blocked on the page while the pen
  hovers over it or drags it; a line begun beside it keeps going behind it) and the box follows what's in it. The box sits at
  the bottom of the screen, or at the top while the frame reaches below three quarters of the screen. Each stroke is added to
  the page, shrunk, when the pen lifts.
  The page picture is
  made on opening, when the frame is let go, after erasing, and after a change to the page itself
  (0.5 s, or 1.5 s after writing there), only while the pen is away. What is written or erased on the
  page itself shows in the box at once, before that picture: the pen is followed with Shortcuts' input
  monitor, and the system log tells what each stroke was. Ink and Calligraphy lines are drawn even at
  first, and get their real outline from NOTE once they're on the page. No ink lands in the narrow
  strips between the box and the edges of the screen. The bar
  (pen or finger; a finger is ignored while the pen is at the box): move the box, frame up a row, left, right, new row (back to where the frame was dropped,
  one row down), Pen/Eraser, pen size, undo, redo, zoom (− and +, or a list of all of them under the zoom itself),
  height (S, M, L in turn), close; lines divide these into sections. Pen size (remembered): a thick line, the pen is magnified
  with the page (its own size on the page); a thin line, its real size in the box (1/zoom of it on the page, at least 0.1 mm).
  Finger gestures (options, three or two fingers; they use Shortcuts' input monitor): a spread opens it with the frame
  there; a pinch closes it, at any zoom. Zooming is by the zoom window's − and + buttons.
  Undo and redo are the box's own, for what was written and erased in it (NOTE's undo doesn't know strokes a plugin
  adds): one line, or one erasing, at a time, up to 100 steps, until the box closes or the page is turned. Erased strokes
  are held whole for it. They're gray while there's nothing to undo or redo.
  The box's Eraser button is always the Stroke Eraser: whole strokes go. The stylus button and the pen's eraser end
  erase as NOTE does with them on the page (read from the system log); Spot and Region cut strokes (the stroke is
  replaced by the parts that stay). Current layer only. The Region Eraser's line in the box is a
  fine see-through mesh, 1.0 wide at any zoom, like NOTE's own.
- **Shortcuts** (called Capture in the code; fourth tab, a test bed for a future separate plugin; sub-tabs Stylus button, Pen tip,
  Stylus eraser, Fingers, Side bar and Log, with the switch and status lines above them): screen-wide gestures, seen
  through an Android input monitor (unofficial), switch NOTE's tool whether the toolbar shows or
  not. Every input it can name has a pull-down (Off, Pen, Lasso, Eraser, Region eraser, Stroke
  eraser, Favorite pen 1-5, Back to the previous tool): stylus button while hovering (read from the system log; single,
  double, triple press), pen tip single/double/triple tap and hold, eraser end held close (0 to 2 s) and double and triple tap, finger taps (1-3, two-finger, long press,
  three/four-finger double tap when the toolbar doesn't use them), and left and right side-bar tap, double tap
  and two-finger double tap (read from the system log, which tells the two bars apart). Pen tip taps count together when each comes
  within a set time (touch to touch, 0.25 s at first) of the one before, and all of them are within a set distance of each
  other (0.25 to 2 mm, 2 at first); both are set in the
  Pen tip section, with a box to try them in. Auto-erase tap spots (on at first)
  erases the ink spots such taps leave, with NOTE's own lasso so its undo keeps its steps, unless other writing is there too; Direct erase (its option, off at first) deletes them
  by number instead, with no selection box, but that resets NOTE's undo. Each shortcut has a Quick use
  switch (Quick use toggle at the top has All on and All off for every one of them; each can still be changed after): after one stroke with the tool (NOTE's log tells of
  it), the exact tool from before is back, unless another was chosen meanwhile; after the eraser end, once that is
  taken away. That one stroke is never a tap or hold shortcut itself. Each section has a switch
  at its top that turns all of it off (gray, its choices kept; the Log says so when one of its gestures is made). A section can end
  with Experimental: shortcuts that do nothing until switched on there (off at first; the choices are
  kept). For now the single taps of Pen tip, Fingers and Side bar (left and right), Fingers' two-finger tap
  and double tap, and the eraser end held close are there. The three- and four-finger double taps are gray while the toolbar uses them. Each shows whether it has been
  seen on this device. Option: return to the previous tool when the pen leaves. Code:
  src/capture.ts, CaptureMonitor.java, SideBarWatcher.java (compiled against stand-ins for two
  hidden Android classes in android/app/stubs).
- **Quick Tap** (a custom button; sixth Settings tab): a clear space with a dashed edge that reads the pen's taps (one to
  four, each with its own setting; 0.3 s apart at most at first) or a symbol written in it. Each switches to a tool (with
  its own Quick use) or does a custom button's action, then the space clears; a "?" means it wasn't sure. Up to 10 symbols,
  each drawn three times in Settings; one is read once the pen has been up for 0.5 s (can be changed), so it can have more
  than one line. How far off a match can be comes from how alike the three drawings are. Settings warns when a symbol
  looks a lot like another. Match direction (per symbol, off at first) also wants each line to go the way it was drawn (left to
  right or right to left), in any order; the list shows those with arrows. Settings also has a circle of the button's real size to try it. No ink goes on the page while the pen
  is at the button. A finger there only moves the toolbar. The drawings aren't in the report. Code: QuickTapPad.java
  (timing and drawing), src/quickmatch.ts (telling symbols apart), src/quicktap.ts, QuickPadView.java (Settings).
- **Standalone Quick Tap** (in the Quick Tap tab, off at first): the same space as a floating button of its own, with the toolbar
  on or off. Two small circles touch its right side: a gear above (opens Settings on the Quick Tap tab, or closes it) and a pull
  tab below (a finger or the pen drags it). A finger on the rest moves it as Moving the toolbar says. Small, Medium and Large
  match the toolbar's buttons. All of it stays on the screen, and its place is kept. No ink goes on the page while the pen is
  at it. With the toolbar off, messages open beside it. Hide toolbar while Settings is open hides it too. Code:
  QuickBubble.java, quickBubble in ToolbarModule.java.
- **Toolbar buttons** (under Toolbar on): Pen, Lasso, Eraser and Settings each on or off. At least one button, custom buttons
  included, stays on: the last one can't be turned off. The shapes work with 1 to 7 buttons; the next button in the order
  takes the place of one that's off (layoutFor in ToolbarView.java; src/shapelayout.ts draws the same for Settings > Layouts).
- **Settings screen**: Double tap pull tab for Settings (off at first, grayed out with both pull tab options off; a finger or the pen; closes it too), Hold 2 seconds to open Settings, Hide toolbar while Settings is open.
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
9. Settings: each size; Long press needs a ½ s hold before dragging, Locked blocks it; Toolbar buttons: Settings off gives a triangle, the last button can't be turned off;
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
