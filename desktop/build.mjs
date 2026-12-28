// Builds the trial application for this Mac: node desktop/build.mjs (after "pnpm build").
// Needs EPUBCheck in epubcheck/ and a JDK 17 or newer with jlink in JAVA_HOME.
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const here = import.meta.dirname;
const root = path.dirname(here);
const build = path.join(here, "build");
const app = path.join(build, "app");
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: "inherit" });
const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const { electronVersion } = JSON.parse(await fs.readFile(path.join(here, "package.json"), "utf8"));
if (!process.env.JAVA_HOME) throw new Error("Set JAVA_HOME to a JDK 17 or newer.");

await fs.rm(build, { recursive: true, force: true });
await fs.mkdir(app, { recursive: true });

// Application code and production dependencies only.
for (const file of ["package.json", "pnpm-lock.yaml"])
  await fs.copyFile(path.join(root, file), path.join(app, file));
run("pnpm", ["install", "--prod", "--frozen-lockfile", "--config.node-linker=hoisted"], app);
await fs.rm(path.join(app, "pnpm-lock.yaml"));
await fs.rm(path.join(app, "node_modules/.bin"), { recursive: true, force: true });
await fs.cp(path.join(root, "dist"), path.join(app, "dist"), { recursive: true });
await fs.copyFile(path.join(here, "main.mjs"), path.join(app, "main.mjs"));
await fs.copyFile(path.join(root, "LICENSE"), path.join(app, "LICENSE"));
const { name, version, description, author, license, type } = manifest;
await fs.writeFile(
  path.join(app, "package.json"),
  JSON.stringify({ name, version, description, author, license, type, main: "main.mjs" }, null, 2)
);

// Same Java modules as the Docker image.
const dockerfile = await fs.readFile(path.join(root, "Dockerfile"), "utf8");
const modules = /--add-modules (\S+)/.exec(dockerfile)?.[1];
if (!modules) throw new Error("Java modules not found in the Dockerfile.");
const linked = path.join(build, "java-linked");
const java = path.join(build, "java");
const jlink = ["--add-modules", modules, "--strip-debug", "--no-man-pages", "--no-header-files"];
run(path.join(process.env.JAVA_HOME, "bin/jlink"), [...jlink, "--compress=2", "--output", linked]);
run(path.join(linked, "bin/java"), ["-Xshare:dump", "-Xlog:disable"]);
// jlink links repeated licenses; a signed application only accepts links that stay inside it.
await fs.cp(linked, java, { recursive: true, dereference: true });

// Icon in every size macOS asks for.
const sharp = createRequire(path.join(root, "package.json"))("sharp");
const iconset = path.join(build, "icon.iconset");
await fs.mkdir(iconset);
for (const size of [16, 32, 128, 256, 512])
  for (const scale of [1, 2])
    await sharp(path.join(here, "icon.svg"), { density: 144 })
      .resize(size * scale)
      .png()
      .toFile(path.join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`));
run("iconutil", ["-c", "icns", iconset, "-o", path.join(build, "icon.icns")]);

const [folder] = await packager({
  dir: app,
  out: path.join(build, "out"),
  name: "EPUB Optimizer",
  appBundleId: "io.github.kiki-le-singe.epub-optimizer",
  appCategoryType: "public.app-category.utilities",
  electronVersion,
  platform: "darwin",
  arch: process.arch,
  asar: false,
  prune: false,
  icon: path.join(build, "icon.icns"),
  extraResource: [java, path.join(root, "epubcheck")],
  ...(process.env.ELECTRON_CACHE && { download: { cacheRoot: process.env.ELECTRON_CACHE } }),
});
const bundle = path.join(folder, "EPUB Optimizer.app");

// The window only needs the languages of the interface.
const languages = new Set(["en", "fr", "de", "es", "it"].map((code) => `${code}.lproj`));
const framework = "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources";
for (const place of [framework, "Contents/Resources"])
  for (const entry of await fs.readdir(path.join(bundle, place)))
    if (entry.endsWith(".lproj") && !languages.has(entry))
      await fs.rm(path.join(bundle, place, entry), { recursive: true });

// Local signature, enough for this Mac only; Apple has not checked this application.
run("codesign", ["--force", "--deep", "--sign", "-", bundle]);
run("codesign", ["--verify", "--deep", "--strict", bundle]);
console.log(bundle);
