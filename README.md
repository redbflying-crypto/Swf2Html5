# swf2html5

Tools for inspecting and decompiling Adobe Flash (`.swf`) content, written to rebuild
legacy Flash e-learning and animation projects as HTML5 when the original `.fla`
sources are lost.

Pure Node.js, no dependencies, no Java or Flash Player required.

> **Status: early (0.2.0).** The SWF parser, the ActionScript 1/2 (AVM1)
> disassembler and the SVG/asset export (shapes, morphs, text, fonts, bitmaps,
> sounds, frame snapshots) are working. The HTML5 timeline player and the
> ActionScript-to-JavaScript translation are not built yet (see the roadmap below).

## What it reads

| Area | Supported |
| --- | --- |
| Containers | `FWS` (uncompressed), `CWS` (zlib). `ZWS` (LZMA) not yet. |
| Timeline | `ShowFrame`, `PlaceObject` 1/2/3 (matrix, color transform, ratio, name, clip depth, filters, blend mode, `onClipEvent` handlers), `RemoveObject` 1/2, `FrameLabel`, nested `DefineSprite` timelines |
| Vector graphics | `DefineShape` 1???4 (solid / linear / radial / focal gradients, bitmap fills, `LINESTYLE2`), `DefineMorphShape` 1/2, `DefineScalingGrid` |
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

Requires Node.js 20 or newer.

## Command line

```sh
swf2html5 info   movie.swf [--json]          # header, character counts, AS version
swf2html5 dump   movie.swf [-o out.txt]      # dictionary, timelines, buttons, AVM1 disassembly
swf2html5 census ./project [--json]          # summarize every .swf under a folder
swf2html5 export movie.swf ./out             # SVG/PNG/JPEG/MP3/JSON assets + frame snapshots
swf2html5 frame  movie.swf 5 -o frame5.svg   # one root frame as an SVG snapshot
```

`export` options: `--force` (write into a non-empty folder), `--no-frames`,
`--no-sprites`, `--font-previews` (glyph sheet SVG per font).

### Export layout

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

### How the SVG conversion works

- **Shapes**: Flash stores edges tagged with the fill on their left (`fill0`) and
  right (`fill1`). Edges are grouped per fill style (`fill0` edges reversed) and
  chained into closed contours, drawn with the even-odd rule (non-zero for
  `DefineShape4` with the winding flag). Strokes follow in drawing order;
  `NewStyles` records start a new layer on top.
- **Gradients** use `userSpaceOnUse` over Flash's ??16384-twip gradient square with
  the fill's matrix as `gradientTransform`; bitmap fills become `<pattern>`s.
- **Text**: glyph outlines are emitted once per document as `<path>` defs and
  placed with `<use>`. Dynamic fields support Flash's HTML subset (`p`, `br`,
  `font`, `b`, `i`, `u`, `li`, `textformat`) with word wrap, alignment and leading.
- **Display list**: frame snapshots replay `PlaceObject`/`RemoveObject` up to the
  frame; nested movie clips show their first frame; clip layers become masks;
  color transforms become `feColorMatrix` filters (plain `opacity` when only alpha
  changes); drop shadow, glow and blur filters and common blend modes are
  approximated.

Known gaps: video frames, AS3 content, and `ZWS` (LZMA) files aren't decoded.
Inner shadows and glows are drawn as outer ones, and bevel, gradient-glow,
convolution and color-matrix filters aren't rendered yet; any of these show
up in `manifest.warnings`.

Without `npm link`, run `node bin/swf2html5.mjs ...`.

Excerpt of `dump` output (display-list ops, then the frame script):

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
import { loadSwf, disasm } from "swf2html5";

const swf = loadSwf("movie.swf");
console.log(swf.frameRate, swf.frameCount, swf.dict.size);
for (const frame of swf.timeline)
  for (const block of frame.actions) console.log(disasm(block));
```

`loadSwf(path)` / `parseSwf(buffer)` return:

- `dict`: a `Map` of character id to definition (`shape`, `morph`, `font`, `text`,
  `edittext`, `button`, `sprite`, `bitmap`, `sound`, `video`)
- `timeline`: root frames, each `{ ops, actions, labels, sounds }`
- `initActions`, `exports`, `imports`, `bgColor`, `frameSize` (twips), `frameRate`

Coordinates stay in twips (1/20 px), exactly as stored in the file.

## Roadmap

1. ~~Asset export: shapes and glyphs to SVG paths, bitmaps to PNG/JPEG, sounds to MP3~~ (0.2.0)
2. Timeline export to JSON (display list per frame, tweens, morphs, buttons);
   project-level export that shares identical fonts and symbols across files
3. AVM1 decompiler: readable ActionScript and JavaScript output
4. HTML5 runtime: SVG/Canvas player for exported timelines with a JS port of the
   common `MovieClip`, `TextField`, `Sound`, `Key` and `SharedObject` behavior
5. LZMA (`ZWS`) support

## Tests

```sh
npm test
```

The tests build small SWF files in memory, so the repository does not ship any
third-party Flash content.

## Legal

Use this only on content you own or are licensed to convert. Don't commit
converted course material or other copyrighted SWF content to this repository;
`.gitignore` excludes `*.swf` and common output folders.
