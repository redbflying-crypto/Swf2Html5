# swf2html5

Tools for inspecting, decompiling and converting Adobe Flash (`.swf`) content, written
to rebuild legacy Flash e-learning and animation projects as HTML5 when the original
`.fla` sources are lost.

Pure Node.js for the tools, plain ES modules in the browser. No dependencies, no Java,
no Flash Player and no WebAssembly emulator.

> **Status (0.3.0).** The SWF parser, the AVM1 disassembler, the SVG/asset export and
> a first HTML5 player are working. The player runs the original ActionScript 1/2
> logic through an AVM1 interpreter written in JavaScript and draws the content as
> SVG. It has been tested on a large AS2 e-learning project (232 SWFs, Macromedia v2
> components, `loadMovie` navigation, XML menus); see *Status and limits* below.

## What it reads

| Area | Supported |
| --- | --- |
| Containers | `FWS` (uncompressed), `CWS` (zlib). `ZWS` (LZMA) not yet. |
| Timeline | `ShowFrame`, `PlaceObject` 1/2/3 (matrix, color transform, ratio, name, clip depth, filters, blend mode, `onClipEvent` handlers), `RemoveObject` 1/2, `FrameLabel`, nested `DefineSprite` timelines |
| Vector graphics | `DefineShape` 1–4 (solid / linear / radial / focal gradients, bitmap fills, `LINESTYLE2`), `DefineMorphShape` 1/2, `DefineScalingGrid` |
| Text and fonts | `DefineFont` 1/2/3 (glyph outlines, code tables, layout, kerning), `DefineFontInfo` 1/2, `DefineFontName`, `DefineText` 1/2, `DefineEditText` (HTML text, variable bindings) |
| Bitmaps | `DefineBits` + `JPEGTables`, `DefineBitsJPEG` 2/3/4 (with alpha), `DefineBitsLossless` 1/2 |
| Sound | `DefineSound`, `StartSound`/`StartSound2`, `SoundStreamHead` 1/2 + `SoundStreamBlock`, `DefineButtonSound` |
| Buttons | `DefineButton`, `DefineButton2` (state records, condition actions, key presses) |
| ActionScript | `DoAction`, `DoInitAction` (`#initclip` / AS2 classes), button and clip-event actions: every AVM1 opcode is decoded, including `DefineFunction`/`DefineFunction2`, `Try`, `With`, constant pools |
| Linkage | `ExportAssets`, `ImportAssets` 1/2, `FileAttributes` |

AS3 (`DoABC`) bytecode is detected but not decoded.

## Install

```sh
git clone https://github.com/redbflying-crypto/Swf2Html5.git swf2html5
cd swf2html5
npm link        # optional: puts `swf2html5` on your PATH
```

Requires Node.js 20 or newer. Without `npm link`, run `node bin/swf2html5.mjs ...`.

## Command line

```sh
swf2html5 build  ./project ./site --main main.swf   # convert a whole Flash project to an HTML5 site
swf2html5 info   movie.swf [--json]                  # header, character counts, AS version
swf2html5 dump   movie.swf [-o out.txt]              # dictionary, timelines, buttons, AVM1 disassembly
swf2html5 census ./project [--json]                  # summarize every .swf under a folder
swf2html5 export movie.swf ./out                     # SVG/PNG/JPEG/MP3/JSON assets + frame snapshots
swf2html5 frame  movie.swf 5 -o frame5.svg           # one root frame as an SVG snapshot
```

## Converting a project to HTML5 (`build`)

```sh
swf2html5 build ./MyFlashProject ./site --main start.swf
npx http-server ./site          # any static web server works
```

Open `http://localhost:8080/` to start the main movie, or pick a movie and pass
FlashVars in the query string:

```text
index.html?movie=chapters/intro&lang=en      # loads chapters/intro.movie.json with _root.lang = "en"
index.html?debug                             # logs unsupported calls / missing symbols
```

Every query parameter other than `movie` and `debug` becomes a variable on `_level0`
before its first frame, like FlashVars in the original HTML embed. Pages must be served
over HTTP: browsers don't load ES modules from `file://`. For people who open the site
from a folder, the build adds `start.cmd` (Windows: a small PowerShell web server, nothing
to install) and `start.sh` (macOS/Linux: Python's), and `index.html` explains this when
it's opened from disk.

### Output layout

```text
site/
  index.html                     player page
  start.cmd, start.sh            start a local web server and open the site
  swf2html5/runtime/             player, AVM1 interpreter, built-in classes, display objects
  swf2html5/src/svg/             shape/text/morph renderers shared with the build step
  shared/fonts/<hash>.json       embedded fonts, deduplicated across all movies
  shared/init/<hash>.json        #initclip code (e.g. component frameworks), deduplicated
  <path>/<name>.movie.json       one package per SWF: timelines, symbols, SVG, ActionScript
  <path>/<name>_files/           bitmaps and sounds of that movie
  <path>/*.xml|png|mp3|...       non-SWF assets copied from the source tree
  swf2html5/files.json           every file in the site, for case-insensitive path lookups
```

`loadMovie("chapters/x.swf")` and friends are mapped to `chapters/x.movie.json`, so
relative paths used by the original ActionScript keep working.

Packages are kept small (format version 2): ActionScript is stored as the original
bytecode in base64 and decoded in the browser on first use (about 8× smaller than the
decoded JSON form), and shape and glyph outlines use relative path commands (about a
third smaller). For a 233-file e-learning course this brought the site from 1.1 GB to
690 MB, under GitHub Pages' 1 GB limit.

**Case-sensitive hosting.** Flash on Windows ignored upper/lower case in file names, so
old content often loads `flarm.swf` when the file is `FLARM.swf`. GitHub Pages and Linux
servers return 404 for that. The player loads `swf2html5/files.json` at startup and
corrects the case of every path it requests (`loadMovie`, `XML.load`, `loadSound`,
images), including paths the scripts build at run time. The build log lists the
mismatches it can see in script literals.

### How the player works

- **Rendering**: each display object owns an SVG `<g>` (coordinates in twips). Shapes
  and static text are precompiled to SVG at build time and referenced with `<use>`;
  morph shapes are interpolated on demand; text fields are laid out with the embedded
  glyph outlines (Flash HTML subset, `TextFormat`, `StyleSheet`, autosize, variable
  binding). Clip layers and `setMask` become SVG masks, color transforms become
  `feColorMatrix` filters, and the drawing API (`beginFill`, `lineTo`, gradients) emits paths.
- **Timeline**: Flash semantics for `PlaceObject`/`RemoveObject`, `gotoAndPlay` with
  display-list reconciliation on rewind, frame scripts queued in Flash order, and
  `onClipEvent`/`onEnterFrame`/`onLoad`/`onUnload` events.
- **ActionScript**: `runtime/avm1.mjs` interprets the original AVM1 bytecode (stack
  machine, constant pools, registers, scope chain, `with`, `try`/`catch`, prototypes,
  `super`, `Extends`/`ImplementsOp`). AS objects are plain JS objects with an AS
  prototype chain, so native code and AS code call each other directly.
- **Built-in classes** (`runtime/globals.mjs`, `runtime/display.mjs`): Object, Function,
  Array, String, Number, Boolean, Math, Date, MovieClip, Button, TextField,
  TextFormat, TextField.StyleSheet, Key, Mouse, Stage, Selection, System, Color, Sound,
  SharedObject (localStorage), XML/XMLNode (Flash-tolerant parser), LoadVars,
  AsBroadcaster, setInterval/setTimeout, plus basic `flash.filters`/`flash.geom`.
- **Input**: mouse events go to the topmost button or button-mode clip under the
  pointer (non-interactive content above it doesn't block, as in Flash), with the full
  button state machine (`onPress`, `onRelease`, `onReleaseOutside`, `onRollOver`,
  `onDragOut`, …) and `on(keyPress)` handlers.

Macromedia v2 components (`mx.controls.*`, `mx.managers.*`) run unchanged from the
SWF's own `#initclip` code.

### Status and limits

- AS3 movies, video (`DefineVideoStream`, `NetStream`) and `ZWS` files aren't supported.
- Input text fields (typing) aren't implemented yet; dynamic text is.
- Device fonts fall back to an embedded font of the movie; text isn't selectable.
- Bevel, gradient-glow, convolution and color-matrix filters aren't rendered; inner
  shadows are drawn as outer ones; `scrollRect` and `cacheAsBitmap` are ignored.
- Sound uses `<audio>` elements: stream sounds follow the timeline approximately, and
  browsers block audio until the first click (the player shows a button for that).
- Calls to undefined methods are ignored silently, as in Flash Player; add `?debug` to log them.

## Asset export (`export`)

`export` options: `--force` (write into a non-empty folder), `--no-frames`,
`--no-sprites`, `--font-previews` (glyph sheet SVG per font).

```text
out/
  manifest.json      stage size, frame rate, every exported item with ids, bounds, linkage names
  frames/            frame_001.svg ... root timeline snapshots at stage size
  shapes/            one SVG per DefineShape (fills, strokes, gradients, bitmap fills)
  morphs/            <id>_start.svg / <id>_end.svg for shape tweens
  texts/             static text (DefineText) drawn with the embedded glyph outlines
  edittexts/         dynamic/input text fields with their initial text laid out
  buttons/           button "up" state
  sprites/           movie clips, first frame
  fonts/             <id>.json: glyph outlines (SVG path data), advances, ascent/descent, kerning
  images/            bitmaps as JPEG/PNG (JPEG alpha channels as <id>_alpha.png)
  sounds/            event sounds and streamed timeline audio as MP3
```

All SVG coordinates are in twips (1/20 px); each document sets `viewBox` in twips
and `width`/`height` in pixels, so files open at their original size.

How the SVG conversion works:

- **Shapes**: Flash stores edges tagged with the fill on their left (`fill0`) and
  right (`fill1`). Edges are grouped per fill style (`fill0` edges reversed) and
  chained into closed contours, drawn with the even-odd rule (non-zero for
  `DefineShape4` with the winding flag). Strokes follow in drawing order;
  `NewStyles` records start a new layer on top.
- **Gradients** use `userSpaceOnUse` over Flash's ±16384-twip gradient square with
  the fill's matrix as `gradientTransform`; bitmap fills become `<pattern>`s.
- **Display list**: frame snapshots replay `PlaceObject`/`RemoveObject` up to the
  frame; nested movie clips show their first frame.

## Disassembly (`dump`)

```text
f3: -d1 +d1#12'title_txt' ~d4 +d7#30'next_btn'
          0: ConstantPool [2] "next_btn", "onRelease"
         20: DefineFunction2 goNext(r2:page)
              0: Push r2, 1, c0:"next_btn"
              ...
         61: Stop
```

`+` places a character at a depth, `~` modifies the object at that depth, `-` removes it.
`#id` is the character id and `'name'` is the instance name.

## Library

```js
import { loadSwf, disasm, exportSwf } from "swf2html5";

const swf = loadSwf("movie.swf");
console.log(swf.frameRate, swf.frameCount, swf.dict.size);
for (const frame of swf.timeline)
  for (const block of frame.actions) console.log(disasm(block));
```

`loadSwf(path)` / `parseSwf(buffer)` return `dict` (a `Map` of character id to
definition), `timeline` (root frames, each `{ ops, actions, labels, sounds }`),
`initActions`, `exports`, `imports`, `bgColor`, `frameSize` (twips) and `frameRate`.

The browser player can also be used directly:

```js
import { Player } from "./swf2html5/runtime/player.mjs";
const player = new Player(document.getElementById("stage"));
await player.load("intro.movie.json", { flashVars: { lang: "en" } });
```

## Roadmap

1. ~~Asset export: shapes and glyphs to SVG, bitmaps to PNG/JPEG, sounds to MP3~~ (0.2.0)
2. ~~HTML5 player with AVM1 interpreter and project build~~ (0.3.0)
3. Input text fields, remaining bitmap filters, `scrollRect`
4. AVM1 decompiler: readable ActionScript / JavaScript output for maintenance
5. LZMA (`ZWS`) support

## Tests

```sh
npm test
```

The tests build small SWF files and AVM1 programs in memory, so the repository does
not ship any third-party Flash content.

## Legal

Use this only on content you own or are licensed to convert. Don't commit
converted course material or other copyrighted SWF content to this repository;
`.gitignore` excludes `*.swf` and common output folders.
