# swf2html5

Tools for inspecting and decompiling Adobe Flash (`.swf`) content, written to rebuild
legacy Flash e-learning and animation projects as HTML5 when the original `.fla`
sources are lost.

Pure Node.js, no dependencies, no Java or Flash Player required.

> **Status: early (0.1.0).** The SWF parser and the ActionScript 1/2 (AVM1)
> disassembler are working. Exporting assets to SVG/PNG/MP3 and the HTML5 timeline
> player are not built yet (see the roadmap below).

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
git clone <this repository>
cd swf2html5
npm link        # optional: puts `swf2html5` on your PATH
```

Requires Node.js 20 or newer.

## Command line

```sh
swf2html5 info  movie.swf [--json]       # header, character counts, AS version
swf2html5 dump  movie.swf [-o out.txt]   # dictionary, timelines, buttons, AVM1 disassembly
swf2html5 census ./project [--json]      # summarize every .swf under a folder
```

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

1. Asset export: shapes and glyphs to SVG paths, bitmaps to PNG/JPEG, sounds to MP3
2. Timeline export to JSON (display list per frame, tweens, morphs, buttons)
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
