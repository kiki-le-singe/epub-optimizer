# macOS application

The macOS application is the [local interface](LOCAL-UI.md) in its own window. Java and
EPUBCheck are included: there is nothing else to install, and no terminal or browser to
open. Your books stay on your Mac.

It is available from version 3.34.1 as an early version, for Macs with an Apple chip (M1 or
later) and macOS 13 or later. For other computers, use [Docker or npm](../README.md#installation).

## Install

1. Download
   [EPUB-Optimizer-mac-arm64.dmg](https://github.com/kiki-le-singe/epub-optimizer/releases/latest/download/EPUB-Optimizer-mac-arm64.dmg)
   (about 200 MB; the application takes about 410 MB once installed).
2. Open the downloaded file, then drag **EPUB Optimizer** onto **Applications**.

   ![Installation window: drag EPUB Optimizer onto Applications](../assets/desktop-install.png)

3. Open **EPUB Optimizer** from your Applications folder, and allow it as explained below.

## Allow the first start

The first time, macOS refuses to open the application:

![macOS message: EPUB Optimizer was not opened](../assets/desktop-blocked.png)

Apple only checks applications whose developer pays for a yearly membership. This free project
does not have one, so macOS cannot tell you whether the application is safe. **Continue only if
you downloaded it from this project's GitHub page.**

1. Click the gray button, **Done**. It only closes the message: the application stays blocked until
   the next steps. Do not click the blue button, **Move to Trash** (**Move to Bin** in British
   English): it removes the application.
2. Open **System Settings**, choose **Privacy & Security** and scroll down to **Security**.
3. Next to the message about EPUB Optimizer, click **Open Anyway**. The button stays there for
   about an hour after the refused start. If you do not see it, open the application again from your
   Applications folder, click **Done**, then come back here.

   ![Privacy & Security settings with the Open Anyway button](../assets/desktop-allow.png)

4. macOS asks one last time. Click **Open Anyway** again, not the blue button, then confirm with your
   password or Touch ID.

   ![Last macOS message, with Open Anyway between Move to Trash and Done](../assets/desktop-confirm.png)

**If you clicked the blue button**, nothing is lost: open the downloaded file again, drag
**EPUB Optimizer** onto **Applications** and start again from step 1.

The pictures of macOS on this page are drawings with the texts of macOS 27: yours may look a little
different. macOS remembers your choice: the next starts are normal. A new version may ask again. Apple
describes the same steps in
[Open a Mac app from an unknown developer](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

To compare your download with the published file, run this command and check that the result is
the `sha256` shown next to the file on the
[release page](https://github.com/kiki-le-singe/epub-optimizer/releases/latest):

```bash
shasum -a 256 ~/Downloads/EPUB-Optimizer-mac-arm64.dmg
```

## Use it

![EPUB Optimizer in its own window](../assets/desktop-window.png)

Presets, options and results are those of the [local interface](LOCAL-UI.md). The application
adds a few things:

- **Open a book** by dropping it on the icon in the Dock or in the Finder, or with a right-click
  on the book, then **Open With**. Several books can be dropped together. They are selected, and
  you start the optimization. If a book is being processed, they wait for it to finish.
  Double-clicking a book still opens your usual reading application.
- **Optimize a whole folder** with **Choose a folder**, as explained [below](#a-whole-folder), or
  [watch it](#watch-a-folder) to optimize each book that you add.
- **Work faster on books full of images**: 4 images are processed at the same time, instead of 1 in
  a browser. This needs more memory; **Images processed at the same time**, in the advanced
  settings, changes it.
- **Let it work**: the Mac does not fall asleep by itself while a book is processed. The screen can
  still turn off. Closing the lid of a laptop, or choosing Sleep, still puts it to sleep.
- **Save the result** where you want: the Downloads folder is suggested.
- **Open larger books**: up to 2 GiB each, instead of 256 MiB in a browser.
- **Choose where the books are processed**, for example on a larger drive, and keep the working files,
  as explained [below](#choose-the-working-folder).
- **Close the window** to quit. The application asks first if a book or a folder is still being
  processed or if an optimized book was not saved, because closing removes them. It also asks if a
  folder is being watched, because closing stops the watch.

### A whole folder

**Choose a folder** opens the usual macOS dialog. With **Optimize once**, the application then
processes every EPUB placed directly in this folder, without a limit on their number; it does not read the subfolders. Your
original books never change.

- **Results folder**: the optimized books are written there as soon as each one is ready, so there is
  nothing to download. The application suggests a new folder named `optimized` inside the
  chosen one; **Change** selects another.
- Each result is named after its book: `Title.epub` becomes `Title-optimized.epub`. The same folder
  receives a summary, `batch-report.html`, and one report per book in `reports`.
- **Replace the existing results** appears when files with these names are already there. Without
  it, nothing starts and nothing is replaced.
- **Books processed at the same time** goes from 1 to 4. More is faster but needs more memory.
  These books share the images processed at the same time: with 2 books, 2 images for each one,
  unless you choose another number in the advanced settings.
- The preset and all the settings of the page apply to every book. A book that fails does not stop
  the others: the list shows the reason. The maximum time of the advanced settings applies to each
  book, not to the whole folder.
- **Stop** keeps the books already finished and removes the unfinished one. An earlier result that
  was being replaced stays in place.

The results are those of [`--batch` on the command line](WATCH.md#batch-optimization).

### Watch a folder

Choose a folder, even an empty one, then **Watch** and **Start watching**. The application optimizes
the books already there, then each EPUB that you add, one at a time, until you click **Stop**. Your
original books never change.

- The watch works while the application is open and the Mac is awake. The Mac stays awake during a
  book, but can fall asleep while the watch waits for the next one. It does not start again by
  itself: after a restart, choose the folder again. Books already optimized with the same settings
  are recognized and not processed twice.
- **Results folder**: it must be outside the watched folder. The application suggests a new folder
  beside it, named after it with `-optimized`. Each book gets its own folder there, which **Open**
  shows; the page `index.html` lists all the books with their reports.
- **Wait before processing a book** is the time without any change before a book is processed, so
  that a copy can finish: 3 seconds, or up to 3600 for a slow network.
- A changed book, or other settings, create a new version beside the old one.
- A book that fails is tried again when it changes or at the next watch. **Stop** interrupts the
  current book, which starts again at the next watch.
- Only one program can watch into a results folder. If the application was cut off abruptly, for
  example by a power failure, the folder stays reserved: **Free the folder** releases it. Do it only
  if no other program, on this computer or another one, watches into this folder.

The results are those of [`--watch` on the command line](WATCH.md#watched-folder). Both can use the
same folders, one after the other, but the command line then makes its own version of each book.

### Clean up the old versions

Under **Watch**, **Clean up** finds the old versions of the watched books in the results folder.
Choose how many versions to keep for each book, then **Find old versions**. The application lists what
it would delete and how much space this frees. Nothing is deleted until you click
**Delete permanently**, and a deletion cannot be undone.

Original books, failed runs, and any file that the application does not recognize or that has changed
stay in place. The rules are those of
[`--storage` on the command line](WATCH.md#storage-inventory-and-controlled-purge).

### Choose the working folder

While a book is processed, its pages and images are unpacked in a private folder of macOS, on the
internal drive, and removed when you quit. This suits most books. Two settings at the end of the
**Advanced settings** change it:

- **Working folder** uses another folder, for example on an external drive when the internal one is
  almost full. It applies to the next books, whole folders and watched folders included, and is
  remembered. The application works in its own subfolders there and never touches your files. If the
  drive is missing at the next start, the page says so and the usual folder is used.
- **Keep the working files** is for those who want to look inside a book, or find out why it failed.
  It needs a chosen working folder. Each book leaves a folder there, such as
  `Title-files-1a2b3c4d`, with its pages, images and styles as they were at the end, even when it
  failed or was stopped. The application never deletes these folders: put them in the Trash when you
  no longer need them. They can take more space than the book.
- If the application or the drive is cut off abruptly, a folder whose name starts with `epub-ui-` can stay
  in the working folder. You can delete it when the application is closed.

These are `--temp` and `--no-clean` on the [command line](CLI.md#debugging-with-temporary-files).
You can also [save your settings in a file](LOCAL-UI.md#share-your-settings) to use them elsewhere.

### Use it in the terminal

**This part is optional**: the window already does everything. The application also contains the
complete [command line](CLI.md), with nothing else to install, for those who prefer typing commands or
want to use them in their own scripts.

1. In the **EPUB Optimizer** menu, choose **Terminal Command…**, then **Add**.
2. macOS may then ask for the password of an administrator:

   ![macOS message: allow administrator access for a script](../assets/desktop-password.png)

   macOS shows this general warning because the command goes into `/usr/local/bin`, a protected folder
   where the terminal looks for commands. The application only adds one link there, named
   `epub-optimizer`, to its own command. It does not touch your books or your settings, and it never
   sees your password: macOS checks it. With **Don’t Allow**, nothing changes.

3. Open a new terminal window and try it:

   ```bash
   epub-optimizer --help
   epub-optimizer YourBook.epub
   ```

- The command works whether the application is open or not, and follows its new versions.
- It uses the Java and EPUBCheck of the application. To use another EPUBCheck, set `EPUBCHECK_PATH`.
- If you also installed EPUB Optimizer with npm, the terminal uses the first command it finds:
  `which -a epub-optimizer` lists them in that order. The application never replaces a command that it
  did not add.
- Without an administrator password, use the full path of the command:

  ```bash
  "/Applications/EPUB Optimizer.app/Contents/Resources/bin/epub-optimizer" YourBook.epub
  ```

**Terminal Command…** in the same menu also removes the command.

## New versions

The application does not update itself. When it starts, and at most once a day, it asks GitHub
whether a new version exists, and offers to open its download page. **Later** waits a week. Install
the new version like the first one, and replace the old one.

Installing new versions matters: Java and the browser engine inside the application only receive
their security fixes this way.

This request contains nothing about you or your books; like any website, GitHub sees your internet
address. Nothing else is sent. To turn it off, uncheck **Check at Startup** in the
**EPUB Optimizer** menu. **Check for a New Version…** in the same menu searches at any time.

## Remove it

If you added the terminal command, first remove it with **Terminal Command…** in the
**EPUB Optimizer** menu. Then quit the application and move it to the Trash. Its settings are in
`~/Library/Application Support/EPUB Optimizer`, which you can remove too.

## Licenses

EPUB Optimizer uses the MIT license. **Licenses** in the **EPUB Optimizer** menu opens those of
Electron, Java (Eclipse Temurin), EPUBCheck and the other included libraries, with links to their
sources. To build the application yourself, see
[Development](DEVELOPMENT.md#macos-application).
