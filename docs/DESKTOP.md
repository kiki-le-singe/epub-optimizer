# macOS application

The macOS application is the [local interface](LOCAL-UI.md) in its own window. Java and
EPUBCheck are included: there is nothing else to install, and no terminal or browser to
open. Your books stay on your Mac.

It is available from version 3.34.0 as an early version, for Macs with an Apple chip (M1 or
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

1. Click **Done**, not **Move to Trash**.
2. Open **System Settings**, choose **Privacy & Security** and scroll down to **Security**.
3. Next to the message about EPUB Optimizer, click **Open Anyway**. The button stays there for
   about an hour after the refused start.

   ![Privacy & Security settings with the Open Anyway button](../assets/desktop-allow.png)

4. Confirm with **Open Anyway**, then with your password or Touch ID.

The pictures of macOS above are drawings with the texts of macOS 27: yours may look a little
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
- **Save the result** where you want: the Downloads folder is suggested.
- **Close the window** to quit. The application asks first if a book is still being processed or if
  an optimized book was not saved, because closing removes them.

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

Quit the application and move it to the Trash. Its settings are in
`~/Library/Application Support/EPUB Optimizer`, which you can remove too.

## Licenses

EPUB Optimizer uses the MIT license. **Licenses** in the **EPUB Optimizer** menu opens those of
Electron, Java (Eclipse Temurin), EPUBCheck and the other included libraries, with links to their
sources. To build the application yourself, see
[Development](DEVELOPMENT.md#macos-application).
