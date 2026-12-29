// Builds the macOS application and its installer, after "pnpm build":
//   JAVA_HOME=<Eclipse Temurin 21> pnpm build:desktop
// Add --app-only to skip the installer, whose compression takes about a minute.
// Needs EPUBCheck in epubcheck/. The result is for the kind of Mac that runs this script.
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { installerName } from "./updates.ts";

const NAME = "EPUB Optimizer";
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const build = path.join(here, "build");
const appFiles = path.join(build, "app");
const java = path.join(build, "java");
const licenses = path.join(build, "licenses");
const commands = path.join(build, "bin");

const run = (command: string, args: string[], cwd = root): void => {
  execFileSync(command, args, { cwd, stdio: "inherit" });
};
const readJson = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await fs.readFile(file, "utf8"));
const copy = (from: string, to: string): Promise<void> => fs.cp(from, to, { recursive: true });

/** Our code and its production dependencies, without development tools. */
async function prepareApp(): Promise<void> {
  await fs.mkdir(appFiles, { recursive: true });
  for (const file of ["package.json", "pnpm-lock.yaml"])
    await fs.copyFile(path.join(root, file), path.join(appFiles, file));
  run("pnpm", ["install", "--prod", "--frozen-lockfile", "--config.node-linker=hoisted"], appFiles);
  await fs.rm(path.join(appFiles, "pnpm-lock.yaml"));
  await fs.rm(path.join(appFiles, "node_modules/.bin"), { recursive: true, force: true });
  await copy(path.join(root, "dist"), path.join(appFiles, "dist"));
  run("pnpm", ["exec", "tsc", "-p", "desktop"]);
  await fs.mkdir(path.join(appFiles, "dist/desktop"));
  for (const file of ["main", "command", "open-books", "results", "texts", "updates"])
    await fs.copyFile(
      path.join(build, `compiled/desktop/${file}.js`),
      path.join(appFiles, `dist/desktop/${file}.js`)
    );
  const { name, version, description, author, license, type } = await readJson(
    path.join(root, "package.json")
  );
  const main = "dist/desktop/main.js";
  await fs.writeFile(
    path.join(appFiles, "package.json"),
    JSON.stringify(
      { name, productName: NAME, version, description, author, license, type, main },
      null,
      2
    )
  );
}

/** Values of the "release" file that describes a Java installation. */
async function readJavaRelease(home: string): Promise<Record<string, string>> {
  const text = await fs.readFile(path.join(home, "release"), "utf8");
  return Object.fromEntries(
    [...text.matchAll(/^(\w+)="(.*)"$/gm)].map(([, key, value]) => [key, value])
  );
}

/** Java reduced to the modules of the Docker image, which runs the same EPUBCheck. */
async function prepareJava(): Promise<Record<string, string>> {
  const home = process.env.JAVA_HOME;
  if (!home) throw new Error("Set JAVA_HOME to Eclipse Temurin 21.");
  const release = await readJavaRelease(home);
  if (release.IMPLEMENTOR !== "Eclipse Adoptium" || !release.JAVA_VERSION?.startsWith("21."))
    throw new Error(
      `Use Eclipse Temurin 21 instead of ${release.IMPLEMENTOR} ${release.JAVA_VERSION}.`
    );
  const dockerfile = await fs.readFile(path.join(root, "Dockerfile"), "utf8");
  const modules = /--add-modules (\S+)/.exec(dockerfile)?.[1];
  if (!modules) throw new Error("Java modules not found in the Dockerfile.");
  const linked = path.join(build, "java-linked");
  run(path.join(home, "bin/jlink"), [
    ...["--add-modules", modules, "--strip-debug", "--no-man-pages", "--no-header-files"],
    ...["--compress=2", "--output", linked],
  ]);
  run(path.join(linked, "bin/java"), ["-Xshare:dump", "-Xlog:disable"]);
  // jlink links repeated licenses; a signed application only accepts links that stay inside it.
  await fs.cp(linked, java, { recursive: true, dereference: true });
  for (const notice of ["NOTICE", "../../NOTICE"])
    await fs.copyFile(path.join(home, notice), path.join(java, "NOTICE")).catch(() => undefined);
  return release;
}

/** Every production dependency with its license; fails when one does not state it. */
async function listLibraries(): Promise<string[]> {
  const lines: string[] = [];
  for await (const file of fs.glob("**/package.json", {
    cwd: path.join(appFiles, "node_modules"),
  })) {
    const { name, version, license } = await readJson(path.join(appFiles, "node_modules", file));
    // Packages may contain other package.json files, which only set the module type.
    if (typeof name !== "string" || typeof version !== "string") continue;
    if (!new RegExp(`(^|/node_modules/)${name}/package\\.json$`).test(file)) continue;
    const terms = typeof license === "string" ? license : (license as { type?: string })?.type;
    if (!terms) throw new Error(`${name} ${version} does not state its license.`);
    lines.push(`${name} ${version}: ${terms}`);
  }
  if (!lines.length) throw new Error("No production dependency found.");
  return [...new Set(lines)].sort();
}

async function prepareLicenses(release: Record<string, string>, electron: string): Promise<void> {
  await fs.mkdir(licenses);
  await fs.copyFile(path.join(root, "LICENSE"), path.join(licenses, "EPUB Optimizer.txt"));
  await fs.copyFile(
    path.join(root, "dist/ui-assets/licenses.md"),
    path.join(licenses, "Interface.md")
  );
  await copy(path.join(java, "legal"), path.join(licenses, "Java"));
  for (const entry of ["LICENSE.txt", "THIRD-PARTY.txt", "licenses"])
    await copy(path.join(root, "epubcheck", entry), path.join(licenses, "EPUBCheck", entry));
  await fs.writeFile(
    path.join(licenses, "Read me first.txt"),
    `EPUB Optimizer is free software under the MIT license ("EPUB Optimizer.txt").
Source: https://github.com/kiki-le-singe/epub-optimizer

This application also contains the following software, unchanged:

- Electron ${electron}, with Chromium and Node.js: MIT and other licenses ("Electron" folder).
  Source: https://github.com/electron/electron/tree/v${electron}
- Eclipse Temurin (OpenJDK) ${release.SEMANTIC_VERSION}, reduced to the modules it needs:
  GNU General Public License version 2 with the Classpath Exception ("Java" folder).
  Source: ${release.SOURCE_REPO?.replace(/\.git$/, "")}/tree/jdk-${release.SEMANTIC_VERSION}
- EPUBCheck: BSD 3-Clause license, and other licenses for its libraries ("EPUBCheck" folder).
  Source: https://github.com/w3c/epubcheck
- The libraries of the interface: "Interface.md".
- The libraries below. Each one is complete, with its own license files when it has them, in
  Contents/Resources/app/node_modules inside the application.
  libvips (LGPL) is a separate file there, which can be replaced by another version.
  Its source and those of its own libraries: https://github.com/lovell/sharp-libvips

${(await listLibraries()).join("\n")}
`
  );
}

/** Icon in every size macOS asks for. */
async function prepareIcon(): Promise<string> {
  const iconset = path.join(build, "icon.iconset");
  await fs.mkdir(iconset);
  for (const size of [16, 32, 128, 256, 512])
    for (const scale of [1, 2])
      await sharp(path.join(here, "icon.svg"), { density: 144 })
        .resize(size * scale)
        .png()
        .toFile(path.join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`));
  const icon = path.join(build, "icon.icns");
  run("iconutil", ["-c", "icns", iconset, "-o", icon]);
  return icon;
}

async function assemble(icon: string, electronVersion: string): Promise<string> {
  const checksums = await readJson(path.join(here, "node_modules/electron/checksums.json"));
  const cacheRoot = process.env.ELECTRON_CACHE;
  const [folder] = await packager({
    dir: appFiles,
    out: path.join(build, "out"),
    name: NAME,
    appBundleId: "io.github.kiki-le-singe.epub-optimizer",
    appCategoryType: "public.app-category.utilities",
    appCopyright: "MIT license",
    electronVersion,
    platform: "darwin",
    arch: process.arch as "arm64" | "x64",
    asar: false,
    prune: false,
    icon,
    extraResource: [java, licenses, commands, path.join(root, "epubcheck")],
    // "Alternate": the reading application keeps opening books on a double click.
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: "EPUB",
          CFBundleTypeRole: "Viewer",
          LSHandlerRank: "Alternate",
          LSItemContentTypes: ["org.idpf.epub-container"],
        },
      ],
    },
    // Checksums from the npm package, itself checked against the lockfile.
    download: {
      checksums: checksums as Record<string, string>,
      ...(cacheRoot && { cacheRoot }),
    },
  });
  if (!folder) throw new Error("The application was not created.");
  const bundle = path.join(folder, `${NAME}.app`);
  const inside = path.join(bundle, "Contents/Resources/licenses/Electron");
  await fs.mkdir(inside);
  for (const file of ["LICENSE", "LICENSES.chromium.html"])
    await fs.copyFile(path.join(folder, file), path.join(inside, file));

  // The window only needs the languages of the interface.
  const languages = new Set(["en", "fr", "de", "es", "it"].map((code) => `${code}.lproj`));
  const framework = "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources";
  for (const place of [framework, "Contents/Resources"])
    for (const entry of await fs.readdir(path.join(bundle, place)))
      if (entry.endsWith(".lproj") && !languages.has(entry))
        await fs.rm(path.join(bundle, place, entry), { recursive: true });
  return bundle;
}

/** Without an Apple certificate, this only protects the files against later changes. */
function sign(bundle: string): void {
  run("codesign", ["--force", "--deep", "--sign", "-", bundle]);
  run("codesign", ["--verify", "--deep", "--strict", bundle]);
}

async function createInstaller(bundle: string): Promise<string> {
  const content = path.join(build, "installer");
  await fs.mkdir(content);
  run("ditto", [bundle, path.join(content, `${NAME}.app`)]);
  await fs.symlink("/Applications", path.join(content, "Applications"));
  const installer = path.join(build, installerName(process.arch));
  run("hdiutil", [
    ...["create", "-quiet", "-volname", NAME, "-srcfolder", content],
    ...["-format", "ULMO", installer],
  ]);
  run("hdiutil", ["verify", "-quiet", installer]);
  return installer;
}

if (process.platform !== "darwin") throw new Error("The application is built on macOS.");
const { devDependencies } = await readJson(path.join(here, "package.json"));
const electron = (devDependencies as Record<string, string>).electron!;
await fs.rm(build, { recursive: true, force: true });
await fs.mkdir(build);
const [release, icon] = await Promise.all([prepareApp().then(prepareJava), prepareIcon()]);
await prepareLicenses(release, electron);
await fs.mkdir(commands);
await fs.copyFile(path.join(here, "epub-optimizer.sh"), path.join(commands, "epub-optimizer"));
const bundle = await assemble(icon, electron);
sign(bundle);
if (process.argv.includes("--app-only")) {
  console.log(bundle);
} else {
  const installer = await createInstaller(bundle);
  const { size } = await fs.stat(installer);
  console.log(`${installer}: ${(size / 1e6).toFixed(0)} MB`);
}
