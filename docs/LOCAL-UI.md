# Local graphical interface

The interface runs on your own machine. It uses the existing TypeScript optimizer
and EPUBCheck, with React (TypeScript/TSX), Tailwind CSS and shadcn/ui components
in the browser. Vite bundles all browser dependencies into local assets during
`pnpm build`; no CDN or development server is required at runtime. No external fonts,
analytics or account are required.

On a Mac with an Apple chip, the [macOS application](DESKTOP.md) gives you this interface without
Docker, Node.js or Java.

## Start with Docker

Use Docker with Compose 2.24.4 or newer. From this source checkout:

```bash
docker compose -f compose.ui.yaml up -d --build
```

Open <http://127.0.0.1:8787>. Choose or drop one or several EPUBs, select Balanced,
Lossless images or Author workflow, then start optimization. Download the optimized
books and optional HTML/JSON reports before starting another job.

**Several books** (up to 20) form a series. The same preset and options apply to all of
them, and they are processed one after another. The list shows the state and size
change of each book: choose one to see its details, or download it as soon as it is
ready. A book that fails does not stop the others. **Stop the series** cancels the
current book and leaves the remaining ones unprocessed. Keep the page open until the
end: books that are still waiting exist only in the page, so reloading or closing it
drops them. Analysis and EPUBCheck checks work on a series too. Series are available
from version 3.29.0.

When a series ends with at least two optimized books, a button such as **Download 3
books (ZIP)** gathers them in one `optimized-books.zip`. Books that failed or were not
processed are left out, and reports are downloaded separately. Books sharing the same
name are numbered. The archive is sent directly, without using more temporary storage.
It is available from version 3.30.0.

**Where will you read?** sets the images for your device, from version 3.35.0:

| Choice                   | Images                                          | Command line           |
| ------------------------ | ----------------------------------------------- | ---------------------- |
| Any device               | In color, up to 1600 pixels: the default        |                        |
| Black-and-white e-reader | Black and white, up to 1600 pixels              | `--grayscale`          |
| Phone                    | In color, up to 1200 pixels: smaller file       | `--max-image-dim 1200` |
| Tablet or computer       | In color, up to 2400 pixels: sharper but larger | `--max-image-dim 2400` |

On the 60 MB example book, the Balanced preset gives 8.7 MB for any device, 5.6 MB for a
black-and-white e-reader, 5.3 MB for a phone and 14.4 MB for a tablet or computer. This is one
book, not a general figure. If your e-reader has color, or if you are unsure, keep **Any device**.

- With **Black-and-white e-reader**, the colors are lost on every device, cover included unless
  **Keep the cover unchanged** is checked. See [Black-and-White Images](CLI.md#black-and-white-images).
- Images are never enlarged, and those of fixed-layout books, such as comics, always keep their
  dimensions. Smaller images look less sharp when zoomed, and the fidelity score does not count
  resizing as a loss: open the result on your reader.
- No choice turns on WebP: it depends on your reading application, not only on the device.
- The choice is hidden with the Lossless images preset, which never resizes images or removes
  their colors.

In earlier versions, **Image size** (from 3.30.0) and **Black-and-white images** (from 3.32.0) are
beside the preset. They are now in the [advanced settings](#advanced-settings), for a limit or a
combination that no device offers.

**Maximum size** sets a limit for each optimized book: 50, 25, 15, 10 or 5 MB
(1 MB = 1,000,000 bytes). A book that already fits is not changed further. Otherwise it is
optimized again with smaller images, down to 800 pixels, until it fits. This is a
best effort: when the limit cannot be reached, you still get the lightest version, and a note
under the result gives its size. Attachments grow by about a third when sent by email: for a
mailbox limit of 25 MB, choose 15 MB. The choice is hidden with the Lossless images preset. It
is available from version 3.31.0 and matches
[`--target-size`](CLI.md#target-size) on the command line. From version 3.34.1,
**Other value…** accepts any size from 0.1 to 2000 MB.

**Try again with WebP** appears under the result when a book stays above its maximum size
and WebP images could make it lighter. The book is optimized again from the original, with
the same options and WebP images, which older e-readers may not display. The new version
replaces the first one only when it is valid and lighter; if it fails or you cancel it, the
first result stays. The options chosen for the next books do not change. The button is not
shown for EPUB 2 books, which cannot use WebP, nor once the server has removed the uploaded
copy to make room for a long series. It is available from version 3.32.0.

**Convert images to WebP** is an optional checkbox, off by default. It gives much
smaller files for EPUB 3 books, but older e-readers may not display WebP images:
test the result on the readers you target. It is not available with the Lossless
images preset. See [WebP Conversion](CLI.md#webp-conversion).

**Compress PNG images better** appears with the Lossless images preset. No pixel
changes, so the saving is moderate; a heavily illustrated book can take about a
minute longer. See [Lossless PNG Recompression](CLI.md#lossless-png-recompression).
This option is available from version 3.28.0.

**Keep the cover unchanged** is another optional checkbox, off by default. The
cover declared by the book is neither resized nor converted, and the optimizer
checks that its bytes are identical before validation. It works with every preset
and with WebP conversion. See [Preserve the Cover](CLI.md#preserve-the-cover).
The cover option is available from version 3.27.0.

### Advanced Settings

From version 3.34.1, **Advanced settings** opens the other settings of the command line. Most
books do not need them. The number next to the title counts the settings you changed. A setting
that has no effect with the chosen preset is hidden. Image size and Black-and-white images are here
from version 3.35.0, and follow the device you choose.

| Setting                                  | Values                           | Command line             |
| ---------------------------------------- | -------------------------------- | ------------------------ |
| Image size                               | 0 (original) or 100 to 10000 px  | `--max-image-dim`        |
| Black-and-white images                   | Off by default                   | `--grayscale`            |
| JPEG image quality                       | 1 to 100, 70 by default          | `--jpg-quality`          |
| PNG image quality                        | 0 to 100, 60 by default          | `--png-quality` (0 to 1) |
| Minimum image fidelity                   | 0 to 1, 0.85 by default          | `--min-image-ssim`       |
| Convert large PNG images to JPEG         | As set by the preset, yes, no    | `--convert-png`          |
| Background color for transparent PNG     | Off by default                   | `--png-background`       |
| Make fonts lighter                       | Off by default                   | `--fonts`                |
| Repair the pages of the book             | Off by default                   | `--repair`               |
| Load images while reading                | As set by the preset, yes, no    | `--lazy-loading`         |
| Language of the labels added to the book | French or English                | `--lang`                 |
| Author workflow settings file            | A JSON file, up to 4,000 bytes   | `--author-config`        |
| Images processed at the same time        | 1 to 64, 1 by default            | `--image-concurrency`    |
| Maximum time per book                    | 1 to 1440 minutes, 15 by default | `--validation-timeout`   |
| Accept a book with warnings              | Off by default                   | Leaves out `--strict`    |
| Working folder                           | Mac application only             | `--temp`                 |
| Keep the working files                   | Mac application only             | `--no-clean`             |
| Settings file                            | A JSON file, up to 64 KiB        | `--config`               |

- The image size, black-and-white images, the three image quality settings, the conversion to JPEG
  and the background color are not available with the Lossless images preset. The label language and the settings file belong to
  the Author workflow preset, which always repairs the pages.
- The [Mac application](DESKTOP.md) processes 4 images at the same time by default, or fewer on a
  Mac with fewer processor cores. The default stays 1 in a browser and in Docker, to use less memory.
- The maximum time covers all the work on one book, EPUBCheck included. It also applies to an
  analysis and to an EPUBCheck check.
- The settings file is read by the page and sent to the local server only. Your browser does not
  keep it for the next visit. See
  [Author Workflow Configuration](CLI.md#optional-author-workflow-configuration).
- With **Accept a book with warnings**, the result shows the number of EPUBCheck warnings. A book
  with errors is still refused.
- A browser and a container cannot choose a folder of your computer: the
  [working folder](DESKTOP.md#choose-the-working-folder) and the files kept there are only in the
  Mac application.

#### Share Your Settings

**Settings file**, at the end of the advanced settings, works in a browser, with Docker and in the
Mac application:

- **Save my settings** downloads `epub-optimizer-settings.json`, with the preset and the settings you
  changed. Use it on another computer, or with the [command line](CLI.md#json-configuration):

  ```bash
  epub-optimizer YourBook.epub --config epub-optimizer-settings.json
  ```

- **Load settings** reads such a file, or one that you wrote for `--config`. It replaces all the
  settings of the page: those missing from the file go back to their defaults.
- Paths and folder settings of the command line, such as `input` or `watch`, mean nothing in the page.
  It names those it left aside, and any setting with a wrong value. A file with an unknown setting is
  refused, and nothing changes.
- The Author workflow settings file is not included: choose it again after loading.
- The page always gives a book 15 minutes unless you choose another time, while the command line stops
  EPUBCheck after 2 minutes. For a very large book in the terminal, choose a maximum time before saving.

After an optimization, the result shows how many images the
[image quality guard](CLI.md#image-quality-guard) checked, the lowest
fidelity score among the images it changed (rounded down; 1 means identical), and
how many images were converted, re-encoded at higher quality or kept unchanged.

**Compare changed images** opens before/after previews of up to 24 changed
images, least faithful first, with their fidelity score and sizes. Previews load
only when the section is opened; click one to see it full size. Only JPEG, PNG,
GIF and WebP images up to 16 MiB are previewed; SVG files are never displayed. The
page shows numbers only, not file names from the book. The comparison is
available from version 3.27.0.

**Analyze without changes** runs the read-only doctor instead of optimizing. It
shows the file size, the share of images, optimization hints and a few
accessibility checks (missing image alternative text, document languages,
required accessibility metadata, page lists), and tells you when a book cannot be
optimized (DRM or internal DTD declarations). No optimized EPUB is produced; the
complete diagnosis is available as a JSON download.

From version 3.33.0, the analysis also shows what takes up space in the book: the share
of images, fonts, audio and video, text and other files, and the names and sizes of the
five heaviest files. See [Book Weight](REPORTS.md#book-weight). Those names are the only
text taken from the book: long ones are shortened, and the page otherwise displays numbers
and translated messages for known findings.

The accessibility checks are partial and do not replace an accessibility audit;
see [Accessibility Checks](REPORTS.md#accessibility-checks). Analysis is included
from version 3.18.0.

**Check with EPUBCheck** only validates the book, like
[`--validate-only`](CLI.md#validate-only): nothing is optimized or written next to
it. The result shows the number of errors and warnings, and the JSON report lists
the EPUBCheck messages. A book with warnings but no errors is shown as valid; the
optimizer itself remains stricter. The image options do not apply to this check.
The check is available from version 3.27.0.

Stop with:

```bash
docker compose -f compose.ui.yaml down
```

The service only publishes its port on localhost and mounts no host book directory.
It uses a standard Docker bridge network; outbound traffic is not blocked at the
network level. Uploaded copies and results live in temporary
container storage. Do not expose this single-user service to the Internet or LAN.

The UI is included from version 3.17.0. Published images and npm packages for
3.16.1 and earlier do not include it; build from source using the command above.

## Start natively

Install the development dependencies and Java/EPUBCheck as described in the README:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm ui
```

With the npm package, run `npx --no-install epub-optimizer-ui` in the folder where it
is installed.

From version 3.31.0, the interface opens in your default browser when you start it
from a terminal on the same computer. Add `--no-open` to only print its address.
Nothing opens with Docker, in a remote (SSH) session, in a script or in CI, or on a
Linux system without a graphical session: open the printed address yourself.

Use `EPUBCHECK_PATH` for a nonstandard EPUBCheck installation. The optional
`--port` flag changes the local port; `pnpm ui --help` shows the server options.
The default address is `127.0.0.1`, port 8787.

## Languages and appearance

Choose Français, English, Italiano, Español or Deutsch using the language selector.
The initial language follows the browser's supported language preference, falling
back to English. Light and dark themes each offer green (Neon-inspired) and blue (Next.js-inspired)
accents. System follows the operating system with green accents. Both choices are saved in this browser's local storage when
available. Changing language does not restart processing or translate the book.

From version 3.33.0, the preset and the options are saved the same way, and selected again
the next time you open the interface. When they differ from the defaults, a line above
**Optimize my EPUB** says so, with **Reset to defaults** next to it. Nothing about your
books is saved. The settings belong to one browser and one address: another browser, or
another port, starts from the defaults.

Interface messages are translated. Technical diagnostics produced by the engine
and downloaded reports retain their original language.

## Scope and limits

- Up to 20 books per series, 256 MiB each; one active job per server.
- A series keeps up to 512 MiB of files, less when the next book is very large. Beyond
  that, the oldest original copies are removed first, which only removes their image
  comparison. If the results alone exceed the limit, the series stops: download them,
  then start another one.
- Balanced, Lossless images and Author workflow presets. Author workflow can
  adjust book structure and is intended for this project's Pages workflow.
- When a damaged or incomplete image prevents optimization, the message names it.
  The analysis also counts such images before you optimize.
- An EPUB is downloadable only after successful content checks and EPUBCheck with no errors.
  Warnings are refused too, unless you accept them in the
  [advanced settings](#advanced-settings).
- Fixed-layout books and books with protected (obfuscated) fonts are accepted from
  version 3.30.0. Their image dimensions or fonts are left unchanged, and a note under
  the result says so. On the command line, `--strict` still refuses such books.
- Progress, cancellation, size reduction and report downloads are available.
- Images are processed one at a time and jobs time out after 15 minutes, unless you change
  these limits in the [advanced settings](#advanced-settings).
- Docker is limited to two CPUs, 2 GiB memory and 1 GiB temporary storage. Large
  expanded archives may exceed these limits even below the upload limit.
- Working files and results are removed when a new job or series starts, or at service
  shutdown. The original file on your computer is preserved. There is no persistent
  history.
- A browser cannot reach the folders of your computer: use the
  [macOS application](DESKTOP.md#a-whole-folder) or the [command line](WATCH.md) to optimize or
  watch a whole folder.
- Analysis shows a summary; the full doctor output is in its JSON report.

This first interface does not cover every CLI use case. Validation cannot guarantee
visual fidelity: open the optimized book in your reader before using it for publication.
Native Windows behavior requires separate platform validation.
