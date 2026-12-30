# Command-line reference

Every option of `epub-optimizer`, with the JSON configuration file, image settings and
the typed Node.js API. For a first run, see the [README](../README.md#quick-start). The
[macOS application](DESKTOP.md#use-it-in-the-terminal) contains this command too.

## Modern Workflow

```bash
# Build for development (faster, not minified)
pnpm build:dev

# Build for production (with minification)
pnpm build
# or
pnpm build:prod

# Then run the optimizer
pnpm optimize -i YourBook.epub -o YourBook-optimized.epub

# Or use the project author's Pages/manual-summary workflow
pnpm optimize:author -i YourBook.epub -o YourBook-optimized.epub

# Avoid lossy image changes
pnpm optimize:lossless -i YourBook.epub -o YourBook-optimized.epub

# Apply the explicit XHTML repair passes
pnpm optimize:repair -i YourBook.epub -o YourBook-optimized.epub

# Reject warnings, print timings, and write a machine-readable report
pnpm optimize -i YourBook.epub -o YourBook-optimized.epub \
  --strict --profile --report-json reports/optimization-report.json

# Inspect an EPUB without writing an optimized output
pnpm optimize --doctor -i YourBook.epub \
  --report-json reports/doctor-report.json

# Only check an EPUB with EPUBCheck, without optimizing it
pnpm optimize --validate-only YourBook.epub --strict

# Run tests
pnpm test
# or run tests once and exit
pnpm test:run
# run the EPUBCheck end-to-end fixture after pnpm build
pnpm test:e2e

# after docker compose build, run the raw Docker and Compose fixtures
pnpm test:docker
```

## Command Line Options

```
Usage: epub-optimizer <book.epub> [options]

Options:
  -i, --input       Input EPUB file path (same as giving the file directly) [default: "mybook.epub"]
  -o, --output      Output EPUB file path [default: <book>_opt.epub beside a file given directly,
                    otherwise mybook_opt.epub]
  --no-overwrite    Require new EPUB and report files (replacement enabled by default)
  --config          Explicit JSON settings; CLI flags override file values
  --jobs            Concurrent batch books (1-4; default: 1)
  --storage         Inspect a watcher output directory without deleting anything
  --storage-plan    Save a new JSON purge preview (requires --storage)
  --apply-storage-plan  Reverify and apply a saved purge preview
  --keep-revisions  Successful revisions retained per original (minimum 1; default 2)
  --batch           Directory of EPUB files to optimize (non-recursive)
  --watch           Continuously optimize EPUB files dropped in this directory
  --watch-settle-ms  Quiet interval before processing a watched file [default: 3000, minimum: 1000]
  --output-dir      Destination directory required with --batch or --watch
  -t, --temp        Temporary directory for processing      [string] [default: unique temp_epub-<id>]
  --jpg-quality     JPEG compression quality (0-100)        [number] [default: 70]
  --png-quality     PNG compression quality (0-1 scale)     [number] [default: 0.6]
  --min-image-ssim  Minimum SSIM (0-1) for lossy image re-encodes; 0 disables [number] [default: 0.85]
  --recompress-png  Compress PNG images again without changing any pixel; lossless preset only
  --lang            UI language for labels (e.g. fr, en)    [string] [default: "fr"]
  --fonts           Enable experimental font subsetting      [boolean] [default: false]
  --preset          Optimization preset: balanced, lossless, author
  --repair          Apply potentially modifying XHTML repairs
  --author-workflow Enable the complete author workflow, including repairs
  --author-config   JSON overrides for the author workflow's summary, cover, and CSS class mapping
  --convert-png     Convert large opaque PNG files to JPEG when safe
  --convert-webp    Convert PNG and JPEG images to WebP when smaller (EPUB 3 only) [boolean] [default: false]
  --grayscale       Make images black and white when smaller, for e-readers without color [boolean] [default: false]
  --preserve-cover  Keep the declared cover image byte for byte (no resizing, re-encoding or conversion) [boolean] [default: false]
  --png-background  Opt in to flattening eligible transparent PNGs onto #RRGGBB before JPEG conversion
  --no-convert-png  Disable PNG-to-JPEG conversion
  --lazy-loading    Add loading="lazy" to XHTML images
  --no-lazy-loading Disable lazy loading
  --max-image-dim   Maximum image width/height; 0 disables resizing
  --target-size     Best-effort maximum size of the optimized book in MB: images get smaller, down to 800 pixels, until it fits [number]
  --strict          Fail when a step emits warnings or errors
  --validation-timeout
                    Maximum EPUBCheck runtime in milliseconds [number] [default: 120000]
  --image-concurrency
                    Concurrent image operations, from 1 to 64 [number] [default: CPU parallelism, capped at 8]
  --profile         Print execution time for each pipeline step
  --report-json     Write a structured pipeline or batch summary report to JSON
  --report-html     Write a standalone HTML optimization or batch summary report
  --validate-only   Check the input EPUB with EPUBCheck without optimizing or writing an EPUB [boolean] [default: false]
  --doctor, --inspect
                    Inspect an EPUB without optimizing or writing an output EPUB
  --install-epubcheck
                    Download and install the EPUBCheck validator, then exit
  --clean           Remove temporary files after a successful run; --no-clean keeps them
                    [boolean] [default: true, or false with --temp]
  -h, --help        Show help message                       [boolean]
  -v, --version     Show version number                     [boolean]

Examples:
  epub-optimizer book.epub                                     Optimize into book_opt.epub, beside the original
  pnpm optimize -i book.epub -o book-optimized.epub            Choose the output file
  epub-optimizer book.epub --no-clean                          Keep the temporary files for inspection
  pnpm optimize -i book.epub -o book-opt.epub --jpg-quality 85 Higher JPEG quality (less compression)
  pnpm optimize -i book.epub -o book-opt.epub --png-quality 0.9 Higher PNG quality (less compression)
  pnpm optimize -i book.epub -o book-opt.epub --target-size 25 Aim for 25 MB at most
  pnpm optimize -i book.epub -o book-opt.epub --fonts          Enable font subsetting
  pnpm optimize:lossless -i book.epub -o book-opt.epub         Avoid lossy image changes
  pnpm optimize:repair -i book.epub -o book-opt.epub           Apply XHTML repair passes
  pnpm optimize:author -i book.epub -o book-opt.epub           Use the author's Pages/manual-summary workflow
  pnpm optimize -i input.epub -o output.epub --jpg-quality 85 --png-quality 0.8 Custom image settings
  pnpm optimize --doctor -i input.epub                         Inspect without modifying the EPUB
```

> **Script Differences:**
>
> - `pnpm optimize` - Optimizes the EPUB file and removes temporary files after success
> - `pnpm optimize:lossless` - Skips lossy image conversion, recompression, and resizing
> - `pnpm optimize:repair` - Same as optimize, plus explicit XHTML repair passes
> - `pnpm optimize:author` - Complete author workflow: generic optimization, repairs, lazy loading, cover navigation, summary page, and chapter sections
> - `pnpm optimize:clean` - Same as optimize with an explicit `--clean`, which also removes a directory chosen with `--temp`
> - `pnpm cleanup <directory>` - Removes a marked temporary directory from a previous run

### Choosing the book

`epub-optimizer book.epub` optimizes one book and writes `book_opt.epub` in the same
directory, replacing an earlier result with that name. `-o` (or `output` in a JSON
configuration) chooses another file. Put a file name that contains spaces in quotes.

`-i book.epub` also works; without `-o`, it keeps writing `mybook_opt.epub` in the
current directory. Give the book only one way, and only one book per run: use
[`--batch`](WATCH.md#batch-optimization) for a folder. Without any book, the command optimizes
`mybook.epub` from the current directory when it exists, and otherwise shows how to run it.

### Installing EPUBCheck

Every optimized book must pass EPUBCheck before it is published, so optimization,
batch and watch runs first check that Java and EPUBCheck are available. When one is
missing, the run stops before any processing and says how to install it.

`epub-optimizer --install-epubcheck` downloads the pinned EPUBCheck release from
GitHub, verifies its checksum and installs it in the epub-optimizer package
directory, where the CLI looks by default. It replaces an earlier EPUBCheck
installation there only once the new one is complete, and cannot be combined with
other options. Updating epub-optimizer can remove that directory: run the command
again when asked. It does not install Java. When `EPUBCHECK_PATH` is set, it stops
because that setting takes precedence; the Docker image already includes both.

## Protect existing files

```bash
pnpm optimize book.epub --no-overwrite --report-json reports/book.json
```

By default, a validated EPUB can replace an existing result. Use `--no-overwrite`
or set `"overwrite": false` in JSON to require new output and report paths.
`--overwrite` restores the default. The check runs before processing and again
when writing each file. EPUB publication uses a hard link to the validated
candidate in the same directory. If another process creates the destination
first or the filesystem does not support hard links, publication fails safely.
For a destination such as an exFAT drive, choose an output path on a filesystem
that supports hard links to retain this protection.
Reports use exclusive creation. A late report conflict fails the run but leaves
an already published EPUB in place.

Batch mode checks all planned files before starting, including per-book and
summary reports. Doctor mode protects its JSON report. Watch and storage modes
reject `--no-overwrite` because they manage their own persistent state.

The console shows a reduction, increase or unchanged size and the total time
per optimized book through publication and optional cleanup. With `--profile`
the total appears in the timing breakdown. JSON size and timing fields retain
their existing units and signs.

## JSON configuration

Use an explicit JSON file with long, kebab-case option names. There is no automatic
search for configuration files and no executable JavaScript, includes or environment
interpolation. Built-in defaults apply first, file settings second, explicit CLI
flags last (including `--no-fonts` and other negative booleans).

```json
{
  "preset": "balanced",
  "strict": true,
  "clean": true,
  "image-concurrency": 2,
  "watch": "inbox",
  "output-dir": "optimized"
}
```

```bash
pnpm optimize --config optimizer.json
# Override one setting without editing the file:
pnpm optimize --config optimizer.json --image-concurrency 1
```

Paths from the file are relative to that file's directory; CLI paths are relative
to the current working directory. Unknown keys and mistyped values fail before
processing. The file must be regular JSON, at most 64 KiB. Optimization options,
paths, batch/watch settings and `jobs` are supported; help/version, storage/purge
commands, nested config and short/camelCase aliases are deliberately excluded.
The [local interface](LOCAL-UI.md#share-your-settings) saves and loads the same files from version 3.34.1.
Storage maintenance cannot be combined with `--config`. The settings file cannot
alias an output/report target and must stay outside batch/watch output directories.

## Optional background for transparent PNGs

By default, PNGs with an alpha channel are kept as PNG. To allow eligible transparent PNGs to be converted to JPEG, explicitly choose an opaque background:

```bash
pnpm optimize -i book.epub -o book-white.epub --png-background '#ffffff'
```

`--png-background` accepts only a six-digit hex color (`#RRGGBB`), including the `#`; quote it in the shell. There is no default background. This option also applies to each book in batch mode and is available to Node API callers as `args.pngBackground`.

Flattening permanently replaces transparency, including around captions, with the chosen color. White backgrounds can create visible white rectangles in dark reading modes. JPEG encoding is lossy; inspect text inside images, diagrams and edges in the target readers. EPUBCheck and content/text checks do not certify visual quality.

The existing conversion safeguards still apply: PNGs smaller than 200 KiB and animated PNGs are skipped; the JPEG must be smaller than the original PNG, have a manifest entry and have supported, safely rewritable references. Conversion and resizing share one encoding pass; an unsuccessful conversion retains the PNG. This is not a command to recolor every PNG. Opaque PNGs retain their existing conversion behavior. `--png-background` is rejected with `--preset lossless`, `--no-convert-png`, or doctor mode, rather than silently ignored. Existing commands and presets are unchanged when the option is omitted.

## Safe temporary directories and validation deadlines

Each CLI run uses a unique `temp_epub-<id>` directory by default. An explicit
`--temp <path>` must not already exist: even an empty or previously used directory
is refused, so concurrent runs cannot overwrite one another. Existing directories
are never cleared during extraction. The console and JSON report (`tempDir`) show
the actual extraction path. After successful publication, only the current run's marked
directory is removed. It is kept when the run fails, with `--no-clean`, or when you
choose it with `--temp` without adding `--clean`. For a retained run, use
`pnpm cleanup <directory>`; unmarked directories and symbolic links are refused.
The hidden ownership marker is excluded from the output EPUB.

EPUBCheck has a 120-second deadline. Use `--validation-timeout 300000` for larger
books that need up to five minutes. A timeout fails the run, discards the candidate,
and preserves any previous output and the extracted files.

Before publication, the optimizer compares the ordered spine references, their
manifest destinations and their effective `linear` values. The author workflow
may mark the configured cover as linear. A second text check after this workflow
protects chapter text and existing navigation labels and links. It allows removing
a link to the manual summary itself, adding the localized cover link and inserting
sections from the summary into EPUB 3 and NCX navigation. A Pages entry
matching the first heading and linking to that heading counts as a self-link.
Other fragment links and IDs on removed links are preserved.

Sections follow the preceding chapter entry of the manual summary. Under a cover
entry, only sections that link into the cover document, such as a dedication, are
nested. Other sections there are left out of the navigation, so running the author
workflow again on its own result gives the same navigation.

HTML/XHTML text whitespace and SVG identifiers are preserved because external
stylesheets and references can depend on them. Named character references such as
`&nbsp;` or `&eacute;` (valid in EPUB 2) are rewritten as the equivalent numeric
references, and CDATA text outside scripts and styles is rewritten as escaped text:
the displayed characters are unchanged. XHTML minification keeps existing UTF-8
text in UTF-8.
XHTML documents are identified by their OPF media type as well as their extension
and XML markers. Before accepting minification, the optimizer compares element
nesting and order, identifiers, namespaces, and the position of character data. If these
change, it keeps the original document byte for byte and logs the skipped
optimization. Intentional inline CSS and JavaScript minification is excluded from
this comparison; final EPUBCheck validation still applies.
CDATA-wrapped or entity-escaped inline scripts and styles are kept as written.
CSS `@import` rules are kept instead of being inlined. External stylesheets,
`<style>` blocks and `style` attributes retain their CSS when the minifier reports
an error or warning, or offers no smaller result. XHTML styles also retain their
original CSS if minification would introduce XML delimiters. Raster recompressions
are committed only when smaller, unless they actually change the dimensions
requested by the user.

## Font subsetting

`--fonts` enables HarfBuzz/WASM subsetting of eligible TTF, OTF, WOFF and WOFF2
fonts, preserving their container format, hinting, layout features, embedding
permissions and copyright/license text. It is disabled by default for every
preset. Original bytes are retained when there is no size benefit or processing
fails. The feature does not remove fonts or change the book's text or CSS.

The character pool includes nested XHTML, navigation, SVG, attributes and literal
stylesheets across the archive, including Unicode NFC/NFD and case equivalents.
For safety, the entire font step is skipped when it encounters scripts, MathML,
embedded documents, imported/remote stylesheets, CSS variables, generated content,
unsupported list markers or text transformations. This deliberately sacrifices
some possible savings when displayed characters cannot be determined reliably.
All fonts are preserved when encryption metadata exists. Variable, color, MathML/
Graphite and embedding/subsetting-restricted fonts are also preserved.

Fonts within each book are processed sequentially, with at most 16 fonts per book, 8 MiB per input font,
16 MiB per expanded font, 16 MiB of text resources, 4,096 resources and 65,536
collected code points. Each font runs in a disposable child process with a
10-second timeout and a 128 MiB V8 heap cap. Parent-side RSS sampling every 100 ms
terminates a worker observed above 256 MiB; this is a sampled budget, **not an OS
hard memory limit**, and short allocation spikes can exceed it. Monitoring is
supported on Linux (`/proc`) and macOS (`/bin/ps`); if it is unavailable, fonts
remain unchanged. Other platforms conservatively skip this optional feature.
These budgets apply per book/worker; concurrent API calls can run separate workers.

Failures and uncertain content produce report warnings; `--strict` can reject
these warnings while preserving an existing final EPUB. Known unsupported fonts
and absent size benefits are informational skips. EPUBCheck validates the final
candidate but does not certify font rendering on every reading system. A candidate
cleanup or ownership failure aborts optimization even without `--strict`, rather
than packaging a stray temporary font.

## Image Concurrency

Use `--image-concurrency 2` on memory-constrained machines, or adjust from 1 to 64.
The default is the available CPU parallelism capped at 8. The setting applies to
both PNG-to-JPEG conversion and image recompression. Lower values trade runtime for
lower peak memory; compare with `--profile` on representative books before tuning.

A local Node 24 measurement on the 60 MB example, for the image stage alone, gave:

| Concurrent images | Time    | Peak Node RSS |
| ----------------- | ------- | ------------- |
| 1                 | 13.31 s | 210 MiB       |
| 2                 | 6.99 s  | 307 MiB       |
| 4                 | 4.53 s  | 417 MiB       |
| 8                 | 4.39 s  | 429 MiB       |

These are single measurements on one Mac, not cross-platform guarantees. All four
runs produced identical raster bytes (SHA-256 comparison). Java memory is excluded.

## Image Quality Guard

Size options such as `--jpg-quality` and `--png-quality` apply to every image, but
some images tolerate them worse than others. After each lossy encode (recompression
or PNG-to-JPEG conversion), the optimizer measures its structural similarity (SSIM)
with the source:

- The source is first resized to the encode's dimensions, so an intended
  `--max-image-dim` downscale is not counted as loss. Flattening onto an explicit
  `--png-background` is also part of the reference. With
  [`--grayscale`](#black-and-white-images), both images are compared in black and white.
- The score is the lowest per-channel SSIM (1 = identical). Transparent images are
  compared on white and on black. Animated images compare their first frame.
- An encode below `--min-image-ssim` (default `0.85`) is redone at a higher-fidelity
  setting: lossless PNG, or quality 92 for JPEG and WebP (80 for AVIF). If that is
  still below the threshold or no smaller, the original image is kept
  byte-for-byte, and a PNG is not converted to JPEG.
- `--min-image-ssim 0` disables measurement and restores the previous behavior.

On the 60 MB example book, all 13 lossy encodes of the default `balanced` preset
scored between 0.895 and 0.959. The guard therefore changed no image, and the
output content was identical to a run with the guard disabled. Measuring added
about 1 s to the 6.6 s run (single local run, macOS ARM64, Node 25). Lower
thresholds tolerate more loss; raise the threshold to protect detailed artwork at
the cost of larger images.

SSIM is a structural measure, not a guarantee of how an image looks in every
reader. Open the optimized book to check important artwork. Guard decisions are
informational, not warnings, so `--strict` does not fail on them.

## Target Size

`--target-size` sets a maximum size for the optimized book, in megabytes
(1 MB = 1,000,000 bytes), for a device, a store or a mailbox with a size limit. It is
available from version 3.31.0:

```bash
epub-optimizer book.epub --target-size 25
```

- The book is first optimized with your usual settings. If it fits, nothing else changes.
- Otherwise it is optimized again from the original with a smaller image limit: 1600, 1200,
  1000 or 800 pixels for the longest side, below your `--max-image-dim`. The version with the
  largest images that fits is kept. Images are never compressed twice, and JPEG and PNG
  quality settings stay the same.
- From version 3.34.1, limits that look far too large for the target are skipped: a target
  out of reach usually takes two versions instead of four. When a smaller limit fits, the one
  above it is tried too, so that images do not get smaller than needed. If the quality guard
  makes sizes unpredictable, every limit is tried.
- The target is a best effort. When even 800 pixels is not enough, the lightest version is
  still written, the command succeeds, and a message says that the target was not reached.
  From version 3.32.0, the message also says when [`--convert-webp`](#webp-conversion) may
  reduce the book further. It is never turned on for you: older e-readers may not display WebP.
- Only images get smaller: a book made mostly of text, audio or fonts may stay above the
  target. Page images of fixed-layout books keep their dimensions, and so does the cover with
  `--preserve-cover`.
- Every other guarantee is unchanged: the [image quality guard](#image-quality-guard) and the
  content checks run on each try, and EPUBCheck validates the version that is published. The
  quality guard does not count resizing as a loss: open the result on your reader.
- It cannot be combined with the `lossless` preset. With `--batch` and `--watch`, the target
  applies to each book.

Each additional try takes about as long as a normal run without its EPUBCheck validation.
The JSON report lists every try: see [Reports](REPORTS.md).

## Validate Only

`--validate-only` runs EPUBCheck on the input EPUB as it is: nothing is extracted,
optimized or written, apart from an optional `--report-json` file. Use it to check
a book before or after optimizing it, or one produced elsewhere.

```bash
pnpm optimize --validate-only YourBook.epub --strict --report-json reports/check.json
```

Only `--input` (or the book given directly), `--strict`, `--validation-timeout`,
`--report-json`, `--no-overwrite` (for the report), `--profile`, `--lang` and
`--config` apply. Any other option, from the command line or from a configuration
file, is refused instead of being silently ignored, and `--report-json` cannot
point at the input. The exit code is 1 when EPUBCheck rejects the book; with
`--strict`, warnings also count. The JSON report has `"mode": "validate-only"`,
a single `Validate EPUB` step and the EPUBCheck diagnostics; its `output` field
names the validated input.

## Preserve the Cover

`--preserve-cover` keeps the cover image exactly as it is in the source book: no
resizing, re-encoding, PNG-to-JPEG or WebP conversion, and no SVG optimization.
Other images are optimized as usual. Use it when a store or distributor checks
the cover file, or when the cover must keep its original dimensions.

The cover is the image declared in the OPF, through the EPUB 3 `cover-image`
manifest property or the EPUB 2 `<meta name="cover">` element. Before EPUBCheck
and before anything is published, the optimizer checks that this file is in the
candidate EPUB with identical bytes; otherwise the run fails and any existing
output is kept. When no cover is declared, a warning is shown and the book is
optimized normally. `--doctor` shows the declared cover, its format, size,
dimensions and declaration.

```bash
pnpm optimize -i YourBook.epub -o YourBook-optimized.epub --preserve-cover
```

The option can also be set as `"preserve-cover": true` in a configuration file.
A JSON report records the `Verify preserved cover` step.

## Lossless PNG Recompression

`--recompress-png`, available from version 3.28.0, makes PNG files smaller without
changing any pixel. It works with the `lossless` preset only, because the other
presets already re-encode PNG images with fewer colors:

```bash
pnpm optimize:lossless -i YourBook.epub -o YourBook-optimized.epub --recompress-png
```

- Only the compressed pixel data is rewritten, at the highest zlib level, then read
  back and compared. Transparency, bit depth, palette, color profile and metadata
  chunks are copied as they are. Apple's `iDOT` index is dropped, because it
  describes the old compressed data.
- The original file is kept when the result is not smaller, for animated PNGs, for
  images above 256 MiB of pixels, and for unusual files, such as those that carry a
  signature of their content.
- `--preserve-cover` also applies to a PNG cover.
- The saving depends on how well the images were compressed before. On the 60 MB
  example book, the output was 52.1 MB instead of 60.0 MB, and the run took 23
  seconds instead of 4 (single local run on macOS ARM64 with Node 24). For a much
  smaller file, use a preset that accepts visually close images.

## WebP Conversion

`--convert-webp`, available from version 3.19.0, converts PNG and JPEG images to
WebP when the result is smaller. It is **off by default** because of reader
compatibility:

- WebP is a core image type only since EPUB 3.3. EPUBCheck accepts it in EPUB 3
  books; EPUB 2 packages are left unchanged.
- Older reading systems, including some e-ink devices and conversion services,
  do not display WebP. Test the result on the readers you target before
  distributing it, and keep the original book.

What it does:

- Lossy WebP at `--jpg-quality`, with transparency preserved, so transparent
  PNGs no longer need palette quantization or `--png-background`.
- The [image quality guard](#image-quality-guard) applies. Below the threshold,
  a PNG falls back to lossless WebP and a JPEG to quality 92; if that is not
  smaller or still below the threshold, the original image is kept.
- `--max-image-dim` and JPEG EXIF orientation are applied in the same encode.
- References in XHTML, CSS, SVG and `srcset`, and the OPF manifest item
  (`media-type="image/webp"`), are rewritten as one transaction per image. An
  image without a rewritable reference keeps its original file.
- Kept in their original format: the cover image (`cover-image` property or
  `<meta name="cover">`), animated PNGs, images under 10 KB, and images whose
  `.webp` name is already taken. They continue through the normal PNG-to-JPEG
  and recompression steps.
- It cannot be combined with the lossless preset, which preserves image bytes.

On the 60 MB example book (12 PNGs with transparency and 1 JPEG, `balanced`,
single local run on macOS ARM64 with Node 25), the output was 1.96 MB with
`--convert-webp` against 8.69 MB without, with SSIM scores of 0.91 to 0.97 and an
EPUBCheck-clean result. Savings depend on the images; this is one book, not a
general figure.

A `type="image/png"` hint on a `<source>` element or in a CSS `image-set()` is not
rewritten; the image still loads, but remove such hints if your book uses them.

## Black-and-White Images

`--grayscale`, available from version 3.32.0, makes images black and white, for
e-readers whose screen has no color. It is **off by default** because the colors are
lost for good, on phones, tablets and computers too: keep the original book.

```bash
pnpm optimize -i YourBook.epub -o YourBook-optimized.epub --grayscale
```

- It applies to JPEG, PNG, WebP, AVIF and GIF images, within the usual encode: images are
  not compressed twice. Transparency and animation frames are kept.
- An image keeps its colors when black and white would not be smaller. Images under 10 KB,
  animated PNGs, SVG drawings, and text or background colors are not changed.
- The cover becomes black and white too. Add `--preserve-cover` to keep it as it is.
- The [image quality guard](#image-quality-guard) compares both images in black and white:
  the score does not count the loss of colors. Two colors of the same brightness can look
  alike, as they do on the e-reader: check charts and maps.
- It works with `--target-size` and `--convert-webp`, but not with the lossless preset.

Results on the 60 MB example book (`balanced`, single local runs on macOS ARM64 with
Node 24):

| Images          | Usual formats | With `--convert-webp` |
| --------------- | ------------- | --------------------- |
| Color           | 8.69 MB       | 1.96 MB               |
| Black and white | 5.64 MB       | 1.78 MB               |

This is one book, made mostly of PNG images. If your e-reader displays WebP,
`--convert-webp` saves more and keeps the colors: try it first.

## Optional Author Workflow Configuration

`pnpm optimize:author` continues to use the original Pages/manual-summary conventions by default: `chapter-2.xhtml`, `cover.xhtml`, cover spine id `cover`, chapter classes `p6`/`p8`, section class `p7`, and navigation classes `s3`/`s4`.

For a different authoring workflow, create a JSON file containing only the values that differ:

```json
{
  "summaryHref": "contents.xhtml",
  "coverSpineId": "front-cover",
  "chapterClasses": ["chapter-link"],
  "sectionClasses": ["section-link"],
  "summaryEntryClass": "chapter-link",
  "coverNavClass": "toc-cover",
  "sectionNavClass": "toc-section"
}
```

Then pass it to the same author command:

```bash
pnpm optimize:author -i book.epub -o book-optimized.epub \
  --author-config author-workflow.json
```

The configuration is validated before structure updates. Unknown keys, unsafe paths, and invalid class/id values fail the run while preserving the temporary directory for debugging.

## Debugging with Temporary Files

**Traditional usage:**

```bash
# Keep temp files for inspection (they are removed after success by default)
pnpm optimize -i book.epub -o book-opt.epub --no-clean
# Inspect the temp_epub-<id>/ directory reported by the command

# Custom temp location, also kept
pnpm optimize -i book.epub -o book-opt.epub -t my-debug-folder

# Clean up when done
pnpm cleanup my-debug-folder
```

**Docker usage:**

```bash
# Kept temp files appear in your current directory
docker compose run --rm optimizer \
  -i book.epub -o book-optimized.epub --no-clean
# Inspect the reported temp_epub-<id>/ directory on your host

# Custom temp location (still visible on host)
docker compose run --rm optimizer \
  -i book.epub -o book-optimized.epub \
  -t my-debug-folder
```

**What's in the temp directory?**

- Extracted EPUB structure
- Processed HTML/CSS/JavaScript files
- Optimized images
- Modified fonts only when `--fonts` is enabled
- All intermediate processing artifacts

This is invaluable for debugging optimization issues or understanding what the tool does to your EPUB.

Failures before successful cleanup always preserve temporary files. This keeps the failed processing state available for debugging. A later report-writing failure can occur after cleanup and publication have already succeeded.

## Local package and typed Node API

The published package includes the typed Node API. Maintainer publication setup
and staged approval are described in [docs/NPM.md](NPM.md). The local tarball
workflow below is useful for testing unpublished changes.

Build and inspect a local package without publishing it to a registry:

```bash
# From this repository; prepack rebuilds JavaScript and declarations first.
pnpm pack --out /tmp/epub-optimizer.tgz

# From a separate Node.js project:
pnpm add /tmp/epub-optimizer.tgz
pnpm exec epub-optimizer --install-epubcheck
pnpm exec epub-optimizer \
  -i book.epub -o book-optimized.epub --strict
```

The tarball contains compiled JavaScript, TypeScript declarations, README, license and the pinned EPUBCheck installer. It excludes TypeScript implementation sources, tests, development tools, local reports and books. Java and the EPUBCheck JAR are not bundled or downloaded during package installation; install the JAR with `--install-epubcheck` as above, or point `EPUBCHECK_PATH` to an existing one. Docker remains the distribution that includes Java and EPUBCheck. Creating a tarball does not publish an npm release.

ESM consumers import the API and its types from the package root:

```typescript
import { optimizeEPUB, type Args, type OptimizeOptions } from "epub-optimizer";

export async function optimizeBook(args: Args, hooks: OptimizeOptions = {}) {
  return optimizeEPUB(args, hooks);
}
```

`Args` still describes fully resolved processing options; this does not introduce a partial-options API or change defaults. Exported types also include `Preset`, `ContentProcessingOptions`, `BatchReport`, `BatchItem`, `PipelineReport`, `StepReport`, `StepStatus` and `EpubCheckReport`. Existing root and deep ESM imports remain available. The same Java/EPUBCheck validation and output protection apply to installed API calls.

`pnpm test:package` packs the project and installs the tarball with production dependencies into a new temporary consumer outside the repository, without dependency lifecycle scripts. It audits that consumer's production dependencies and verifies strict TypeScript usage (including rejected invalid types), CLI/API execution from another working directory, readable JavaScript stack locations, external EPUBCheck configuration and preservation of an existing output when the validator is missing. It requires Java, the pinned validator and registry access for consumer dependencies; it only uses generated EPUB fixtures. CI runs it on Node 22 and 24.

## Migrating to v3

Version 3 makes the default command safer and less specific to this project's original author workflow:

- `pnpm optimize` now uses the generic `balanced` preset. It does not apply XHTML repairs, lazy loading, or author structure changes unless explicitly requested.
- `pnpm optimize:author`, `--preset author`, and `--author-workflow` run the complete Pages/manual-summary workflow, including repairs, lazy loading, cover navigation, summary synchronization, and chapter sections.
- For behavior close to the old generic v2 pipeline without the author structure changes, use `pnpm optimize ... --repair --lazy-loading`.
- Input, output, and JSON report paths must be different. The output is created as a candidate and replaces the requested output only after EPUBCheck succeeds.
- Use `--strict` to reject warnings, `--profile` to inspect step durations, and `--report-json` for a machine-readable result.
