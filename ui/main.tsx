import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { applyTheme, initialTheme } from "./lib/preferences.js";
import "./styles.css";

applyTheme(initialTheme(), window.matchMedia("(prefers-color-scheme: dark)").matches);
const read = (name: string): string =>
  document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)!.content;
const maxUpload = Number(read("upload-limit"));
const imageConcurrency = Number(read("image-concurrency"));
const folders = document.querySelector('meta[name="epub-folders"]') !== null;
createRoot(document.getElementById("root")!).render(
  <App
    token={read("epub-token")}
    maxUpload={maxUpload}
    imageConcurrency={imageConcurrency}
    folders={folders}
  />
);
