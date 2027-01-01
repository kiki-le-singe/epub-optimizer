// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App.js";
import { ApiError, request, upload, type Job } from "./lib/api.js";
import type { FolderView } from "../src/ui/folder-types.js";
import { NO_OPTIONS } from "../src/ui/options.js";

vi.mock("./lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/api.js")>()),
  request: vi.fn(),
  upload: vi.fn(),
}));
const requestMock = vi.mocked(request),
  uploadMock = vi.mocked(upload);
/** The local server's series, and its answer to a cancellation. */
const serve = (...jobs: Job[]) =>
  requestMock.mockImplementation(async (_token, url) => (url === "/api/jobs" ? jobs : jobs.at(-1)));
const success: Job = {
  id: "fixture-job",
  name: "book.epub",
  preset: "balanced",
  state: "success",
  stage: "Cleanup",
  summary: {
    inputBytes: 1048576,
    outputBytes: 524288,
    reductionPercent: 50,
    errors: 0,
    warnings: 0,
  },
  reports: { json: true, html: true },
};
/** The parts of the page brought into view; jsdom does not scroll. */
const scrollIntoView = vi.fn(function (this: Element, _options: ScrollIntoViewOptions) {});
const revealed = () => scrollIntoView.mock.contexts as Element[];
Element.prototype.scrollIntoView = scrollIntoView as Element["scrollIntoView"];
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("epub-optimizer-language", "en");
  serve();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = () => render(<App token="private-session" maxUpload={1024 * 1024} />);
const choose = async (user: ReturnType<typeof userEvent.setup>) => {
  const file = new File(["generated fixture"], "book.epub", { type: "application/epub+zip" });
  await user.upload(screen.getByLabelText("Choose EPUBs"), file);
  return file;
};

it("retains the selected book while switching all languages and four persistent themes", async () => {
  const user = userEvent.setup();
  const view = show();
  await choose(user);
  const theme = screen.getByLabelText("Theme");
  for (const value of ["dark-blue", "light-blue", "dark-green", "light-green"]) {
    await user.selectOptions(theme, value);
    expect(document.documentElement.dataset.theme).toBe(value.split("-")[0]);
    expect(document.documentElement.dataset.accent).toBe(value.split("-")[1]);
  }
  const language = screen.getByLabelText("Language");
  for (const value of ["fr", "it", "es", "de", "en"]) {
    await user.selectOptions(language, value);
    expect(document.documentElement.lang).toBe(value);
    expect(screen.getByText("book.epub")).toBeTruthy();
  }
  view.unmount();
  show();
  expect((screen.getByLabelText("Theme") as HTMLSelectElement).value).toBe("light-green");
  expect(document.documentElement.lang).toBe("en");
});
it("shows the results of a start and its end, but does not move a page opened on earlier results", async () => {
  const user = userEvent.setup();
  serve(success);
  show();
  await screen.findByRole("link", { name: /Download/ });
  expect(scrollIntoView).not.toHaveBeenCalled();

  await choose(user);
  uploadMock.mockResolvedValue(success);
  await user.click(screen.getByRole("button", { name: /^Optimize my EPUB/ }));
  await waitFor(() => expect(revealed()).toHaveLength(2));
  const results = document.querySelector("#result")!.parentElement!;
  // The whole result can be taller than the window: its end is the download.
  expect(revealed()).toEqual([results, document.querySelector("#download")]);
  expect(scrollIntoView.mock.calls.map(([options]) => options)).toEqual([
    { block: "start", behavior: "smooth" },
    { block: "nearest", behavior: "smooth" },
  ]);

  // The user went back up while the book was processed: its end does not move the page.
  scrollIntoView.mockClear();
  vi.spyOn(results, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 5000, 10, 10));
  await user.click(screen.getByRole("button", { name: /^Optimize my EPUB/ }));
  await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: /^Optimize my EPUB/ }) as HTMLButtonElement).disabled
    ).toBe(false)
  );
  expect(scrollIntoView.mock.calls).toEqual([[{ block: "start", behavior: "smooth" }]]);
});
it("explains a refused file beside the files, and a failed start beside the results", async () => {
  const user = userEvent.setup();
  vi.mocked(window.matchMedia).mockReturnValue({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaQueryList);
  show();
  const files = document.querySelector("#drop")!.parentElement!;
  drop(epub("notes.txt"));
  const refused = await screen.findByRole("alert");
  expect(files.contains(refused)).toBe(true);
  expect(revealed()).toEqual([refused]);
  // Without movement for those who asked for none.
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "auto" });

  await choose(user);
  uploadMock.mockRejectedValue(new ApiError("Not enough space."));
  await user.click(screen.getByRole("button", { name: /^Optimize my EPUB/ }));
  const failed = await screen.findByText("Not enough space.");
  expect(files.contains(failed)).toBe(false);
  expect(revealed().at(-1)!.contains(failed)).toBe(true);
});
it("uploads the selected preset once, shows real progress, then exposes validated downloads", async () => {
  const user = userEvent.setup();
  show();
  const file = await choose(user);
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  let complete!: (job: Job) => void;
  uploadMock.mockImplementation((_token, _file, _preset, progress) => {
    progress(42);
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  const start = screen.getByRole("button", { name: "Optimize my EPUB" });
  await user.click(start);
  await user.click(start);
  expect(uploadMock).toHaveBeenCalledTimes(1);
  expect(uploadMock).toHaveBeenCalledWith(
    "private-session",
    file,
    "lossless",
    expect.any(Function),
    "optimize",
    {
      ...NO_OPTIONS,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
  serve(success);
  complete(success);
  await waitFor(() =>
    expect(screen.getByRole("link", { name: /Download/ }).getAttribute("href")).toBe(
      "/api/jobs/fixture-job/download"
    )
  );
  expect(screen.getByText("−50 %")).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("link", { name: /HTML/ }).getAttribute("href")).toBe(
    "/api/jobs/fixture-job/html"
  );
});
it("analyzes without optimizing and explains the diagnosis in the selected language", async () => {
  const user = userEvent.setup();
  show();
  const file = await choose(user);
  const diagnosed: Job = {
    id: "fixture-job",
    name: "book.epub",
    preset: "balanced",
    mode: "inspect",
    state: "success",
    stage: "Complete",
    reports: { json: true, html: false },
    diagnosis: {
      blocked: false,
      codes: [
        "image-heavy",
        "font-heavy",
        "large-raster-images",
        "damaged-images",
        "unused-images",
        "a11y-images-without-text-alternative",
        "a11y-missing-metadata",
      ],
      archiveBytes: 2097152,
      documents: 14,
      missingReferences: 0,
      weight: {
        categories: [
          { category: "images", bytes: 1572864 },
          { category: "fonts", bytes: 524000 },
          { category: "other", bytes: 288 },
        ],
        largest: [
          { name: "<b>plan</b>.png", category: "images", bytes: 1048576 },
          { name: "body.ttf", category: "fonts", bytes: 524000 },
        ],
      },
      images: {
        count: 13,
        archivePercent: 99.9,
        large: 11,
        pngCandidates: 0,
        webp: 0,
        damaged: 2,
        unused: 4,
      },
      accessibility: {
        documents: 14,
        documentsWithoutLanguage: 0,
        images: 13,
        imagesWithoutTextAlternative: 3,
        emptyAlt: 0,
        missingMetadata: ["accessMode", "accessibilityHazard"],
        pageBreaks: 0,
      },
    },
  };
  uploadMock.mockResolvedValue(diagnosed);
  serve(diagnosed);
  await user.click(screen.getByRole("button", { name: "Analyze without changes" }));
  expect(uploadMock).toHaveBeenCalledWith(
    "private-session",
    file,
    "balanced",
    expect.any(Function),
    "inspect",
    {
      ...NO_OPTIONS,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
  expect(await screen.findByRole("heading", { name: "Analysis complete" })).toBeTruthy();
  expect(screen.getByText("Your book was not modified.")).toBeTruthy();
  expect(screen.getByText("2 MiB")).toBeTruthy();
  expect(screen.getByText("99.9 %")).toBeTruthy();
  const weight = within(document.getElementById("weight")!);
  expect(weight.getAllByRole("row").map((row) => row.textContent)).toEqual([
    "File typeShare of the fileSize",
    "Images75 %1.5 MiB",
    "Fonts25 %511.72 KiB",
    "Other files< 0.1 %0.28 KiB",
  ]);
  expect(weight.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "<b>plan</b>.png1 MiB",
    "body.ttf511.72 KiB",
  ]);
  expect(screen.getByText(/^Fonts make up 25% of the file\./)).toBeTruthy();
  expect(screen.getByText("Images larger than 1600 px that can be resized: 11.")).toBeTruthy();
  expect(screen.getByText(/^Damaged or incomplete images: 2\. Replace them/)).toBeTruthy();
  expect(screen.getByText(/^Images that appear unused: 4\. The JSON report/)).toBeTruthy();
  expect(screen.getByText("Images without alternative text: 3 of 13.")).toBeTruthy();
  expect(
    screen.getByText("Required accessibility metadata is missing: accessMode, accessibilityHazard.")
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Download/ })).toBeNull();
  expect(screen.getByRole("link", { name: /JSON/ }).getAttribute("href")).toBe(
    "/api/jobs/fixture-job/json"
  );
  await user.selectOptions(screen.getByLabelText("Language"), "fr");
  expect(screen.getByText("Images sans texte alternatif : 3 sur 13.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Accessibilité" })).toBeTruthy();
});
it("says when an analyzed book cannot be optimized and when nothing was found", async () => {
  const base = {
    id: "fixture-job",
    name: "book.epub",
    preset: "balanced" as const,
    mode: "inspect" as const,
    state: "success" as const,
    stage: "Complete",
    reports: { json: true, html: false },
  };
  const diagnosis = {
    blocked: false,
    codes: [],
    archiveBytes: 4096,
    documents: 1,
    missingReferences: 0,
    images: {
      count: 0,
      archivePercent: null,
      large: 0,
      pngCandidates: 0,
      webp: 0,
      damaged: 0,
      unused: 0,
    },
    accessibility: {
      documents: 1,
      documentsWithoutLanguage: 0,
      images: 0,
      imagesWithoutTextAlternative: 0,
      emptyAlt: 0,
      missingMetadata: [],
      pageBreaks: 0,
    },
  };
  serve({ ...base, diagnosis });
  const view = show();
  expect(await screen.findAllByText("Nothing to report.")).toHaveLength(2);
  expect(document.getElementById("weight")).toBeNull();
  expect(screen.getByText("—")).toBeTruthy();
  view.unmount();
  serve({
    ...base,
    diagnosis: { ...diagnosis, blocked: true, codes: ["drm"] },
  });
  show();
  expect(
    await screen.findByText("This book cannot be optimized: its content is DRM-protected.")
  ).toBeTruthy();
  expect(screen.queryByText("Nothing to report.")).toBeNull();
});
it("keeps the preset and the options for the next visit, until they are reset", async () => {
  const user = userEvent.setup();
  const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
  const reset = () => screen.queryByRole("button", { name: "Reset to defaults" });
  const first = show();
  expect(reset()).toBeNull();
  await user.click(screen.getByRole("radio", { name: /Author workflow/ }));
  await user.click(box("Black-and-white images"));
  await user.selectOptions(screen.getByLabelText("Maximum size"), "10");
  first.unmount();

  const second = show();
  expect(screen.getByRole("radio", { name: /Author workflow/ }).ariaChecked).toBe("true");
  expect(box("Black-and-white images").checked).toBe(true);
  expect(screen.getByLabelText<HTMLSelectElement>("Maximum size").value).toBe("10");
  const file = await choose(user);
  uploadMock.mockResolvedValue(success);
  serve(success);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock).toHaveBeenLastCalledWith(
    "private-session",
    file,
    "author",
    expect.any(Function),
    "optimize",
    expect.objectContaining({ grayscale: true, webp: false, targetSize: 10 }),
    false
  );
  expect(localStorage.getItem("epub-optimizer-settings")).not.toContain("book");
  await user.click(reset()!);
  expect(reset()).toBeNull();
  expect(document.activeElement?.id).toBe("preset-balanced");
  second.unmount();

  show();
  expect(screen.getByRole("radio", { name: /Balanced/ }).ariaChecked).toBe("true");
  expect(box("Black-and-white images").checked).toBe(false);
  expect(reset()).toBeNull();
});
it.each(["not JSON", "null", "[]", '{"preset":"<b>","webp":"yes","imageSize":7}'])(
  "starts from the defaults when the kept settings are unusable: %s",
  (saved) => {
    localStorage.setItem("epub-optimizer-settings", saved);
    show();
    expect(screen.getByRole("radio", { name: /Balanced/ }).ariaChecked).toBe("true");
    expect(screen.queryByRole("button", { name: "Reset to defaults" })).toBeNull();
  }
);
it("sends any typed size, and never keeps a value outside the range", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  const select = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Maximum size" });
  const field = () => screen.queryByRole<HTMLInputElement>("spinbutton", { name: "Maximum size" });
  const type = async (text: string) => {
    await user.clear(field()!);
    await user.type(field()!, text);
  };
  expect(field()).toBeNull();
  await user.selectOptions(select(), "Other value…");
  expect(field()!.value).toBe("20");
  // One of the suggested sizes does not remove the field while typing.
  await type("25");
  expect(field()!.value).toBe("25");
  await type("12.5");
  expect(field()!.validity.valid).toBe(true);
  for (const wrong of ["0", "12.55", "3000"]) {
    await type(wrong);
    expect(field()!.validationMessage, wrong).toContain("from 0.1 to 2000");
    await user.tab();
    expect(field()!.validity.valid).toBe(true);
  }
  await type("12.5");
  uploadMock.mockResolvedValue({ ...success, targetSize: 12.5 });
  serve({ ...success, targetSize: 12.5 });
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock.mock.lastCall![5]).toEqual({ ...NO_OPTIONS, targetSize: 12.5 });
  await waitFor(() => expect(select().disabled).toBe(false));
  expect(field()!.value).toBe("12.5");
  await user.click(screen.getByRole("button", { name: "Reset to defaults" }));
  expect(select().value).toBe("");
  expect(field()).toBeNull();
});
it("offers the settings of the command line in the advanced part", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  const advanced = document.getElementById("advanced") as HTMLDetailsElement;
  expect(advanced.open).toBe(false);
  await user.click(within(advanced).getByText("Advanced settings"));
  const number = (name: string) => screen.getByRole("spinbutton", { name });
  await user.type(number("JPEG image quality"), "85");
  await user.type(number("PNG image quality"), "90");
  await user.type(number("Minimum image fidelity"), "0.95");
  await user.type(number("Images processed at the same time"), "4");
  await user.type(number("Maximum time per book, in minutes"), "60");
  await user.click(
    screen.getByRole("checkbox", { name: "Background color for transparent PNG images" })
  );
  fireEvent.change(screen.getByLabelText("Background color"), { target: { value: "#FAFAFA" } });
  await user.selectOptions(screen.getByLabelText("Load images while reading"), "Yes");
  for (const name of [
    "Make fonts lighter",
    "Repair the pages of the book",
    "Accept a book with warnings",
  ])
    await user.click(screen.getByRole("checkbox", { name }));
  expect(within(advanced).getByText("(10)")).toBeTruthy();
  expect(screen.getByText("Warnings are accepted, errors are not.")).toBeTruthy();
  const chosen = {
    ...NO_OPTIONS,
    ...{ jpgQuality: 85, pngQuality: 90, minSsim: 0.95, concurrency: 4, minutes: 60 },
    ...{ background: "#fafafa", lazyLoading: true, fonts: true, repair: true, warnings: true },
  };
  const job: Job = { ...success, ...chosen, summary: { ...success.summary!, warnings: 3 } };
  uploadMock.mockResolvedValue(job);
  serve(job);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock.mock.lastCall![5]).toEqual(chosen);
  // The result never claims that a book with warnings has none.
  expect(await screen.findByText(/EPUBCheck: 0 errors, warnings: 3/)).toBeTruthy();
  expect(screen.queryByText(/0 errors, 0 warnings/)).toBeNull();

  // The color only serves the conversion to JPEG.
  const convert = screen.getByLabelText<HTMLSelectElement>("Convert large PNG images to JPEG");
  await waitFor(() => expect(convert.disabled).toBe(false));
  await user.selectOptions(convert, "No");
  expect(screen.queryByLabelText("Background color")).toBeNull();
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  expect(screen.queryByRole("spinbutton", { name: "JPEG image quality" })).toBeNull();
  expect(screen.queryByLabelText("Convert large PNG images to JPEG")).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Make fonts lighter" })).toBeTruthy();
});
it("reads the settings file of the author workflow, without keeping it for the next visit", async () => {
  const user = userEvent.setup({ applyAccept: false });
  const first = show();
  const epub = await choose(user);
  expect(document.getElementById("author-config")).toBeNull();
  await user.click(screen.getByRole("radio", { name: /Author workflow/ }));
  expect(screen.queryByRole("checkbox", { name: "Repair the pages of the book" })).toBeNull();
  const field = () => document.getElementById("author-config") as HTMLInputElement;
  const pick = (text: string) => user.upload(field(), new File([text], "author.json"));
  const invalid = "This file is not a valid settings file.";
  for (const wrong of ["not JSON", "[]", JSON.stringify({ summaryHref: "x".repeat(4000) })]) {
    await pick(wrong);
    expect((await screen.findByText(invalid)).role).toBe("alert");
    expect(screen.getByRole("button", { name: "Choose the file" })).toBeTruthy();
  }
  const authorConfig = '{"summaryHref":"été.xhtml"}';
  await pick(authorConfig);
  const remove = () => screen.queryByRole("button", { name: "Remove the file" });
  expect(await screen.findByText(/File in use/)).toBeTruthy();
  await user.click(remove()!);
  expect(screen.queryByText(/File in use/)).toBeNull();
  await pick(authorConfig);
  await waitFor(() => expect(remove()).toBeTruthy());
  expect(screen.queryByText(invalid)).toBeNull();
  await user.selectOptions(
    screen.getByLabelText("Language of the labels added to the book"),
    "English"
  );
  const job: Job = { ...success, preset: "author", labels: "en", authorConfig };
  uploadMock.mockResolvedValue(job);
  serve(job);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock.mock.lastCall![1]).toBe(epub);
  expect(uploadMock.mock.lastCall![5]).toEqual({ ...NO_OPTIONS, labels: "en", authorConfig });
  expect(localStorage.getItem("epub-optimizer-settings")).not.toContain("summaryHref");
  first.unmount();

  serve();
  show();
  expect(remove()).toBeNull();
  expect(
    screen.getByLabelText<HTMLSelectElement>("Language of the labels added to the book").value
  ).toBe("en");
});
it("saves the settings in a file and loads them back, in a browser too", async () => {
  const user = userEvent.setup({ applyAccept: false });
  const saved: Blob[] = [];
  const names: string[] = [];
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => "blob:" + saved.push(blob),
      revokeObjectURL: vi.fn(),
    })
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    names.push(this.download);
  });
  const first = show();
  expect(screen.queryByText("Working folder")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Keep the working files" })).toBeNull();
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  await user.click(screen.getByRole("checkbox", { name: "Make fonts lighter" }));
  await user.click(screen.getByRole("button", { name: "Save my settings" }));
  click.mockRestore();
  expect(names).toEqual(["epub-optimizer-settings.json"]);
  const text = await saved[0]!.text();
  expect(JSON.parse(text)).toEqual({ preset: "lossless", fonts: true, strict: true, clean: true });
  first.unmount();

  localStorage.removeItem("epub-optimizer-settings");
  show();
  const load = (content: string) =>
    user.upload(
      document.getElementById("settings-file") as HTMLInputElement,
      new File([content], "settings.json")
    );
  await load(text);
  expect((await screen.findByText("Settings loaded.")).role).toBe("status");
  expect(screen.getByRole("radio", { name: /Lossless/ }).ariaChecked).toBe("true");
  // What the file does not say goes back to its default.
  await load('{"grayscale":true,"input":"book.epub","clean":false}');
  const left = "Settings loaded, except those that cannot be used here: input, clean.";
  expect(await screen.findByText(left)).toBeTruthy();
  expect(screen.getByRole("radio", { name: /Balanced/ }).ariaChecked).toBe("true");
  const gray = screen.getByRole<HTMLInputElement>("checkbox", { name: "Black-and-white images" });
  expect(gray.checked).toBe(true);
  for (const wrong of ["not JSON", '{"books":1}', "{}" + " ".repeat(65_536)]) {
    await load(wrong);
    const refused = await screen.findByText("This file does not contain EPUB Optimizer settings.");
    expect(refused.role).toBe("alert");
    expect(gray.checked).toBe(true);
    await load('{"grayscale":true}');
    await screen.findByText("Settings loaded.");
  }
});
it("chooses the working folder of the application, where files can then be kept", async () => {
  const user = userEvent.setup();
  let view: { path?: string; lost?: string } = { lost: "/Volumes/Old" };
  const actions: string[] = [];
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/jobs") return [];
    if (url === "/api/folder") return null;
    const action = url.slice("/api/work-folder".length);
    if (action) actions.push(action);
    if (action === "/choose") view = { path: "/Volumes/New" };
    if (action === "/reset") view = {};
    return view;
  });
  localStorage.setItem("epub-optimizer-settings", '{"keepFiles":true}');
  render(<App token="private-session" maxUpload={1024 * 1024} folders />);
  const keep = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Keep the working files" });
  const missing = "/Volumes/Old cannot be found today: the usual folder is used.";
  expect((await screen.findByText(missing)).role).toBe("alert");
  // The missing folder can also be forgotten.
  expect(screen.getByRole("button", { name: "Usual folder" })).toBeTruthy();
  // Without a chosen folder, the kept choice has no effect.
  expect([keep().checked, keep().disabled]).toEqual([false, true]);
  expect(screen.getByText("First choose a working folder.")).toBeTruthy();
  const buttons = () => within(screen.getByRole("group", { name: "Working folder" }));
  await user.click(buttons().getByRole("button", { name: "Choose another folder" }));
  expect(await screen.findByText("/Volumes/New")).toBeTruthy();
  expect([keep().checked, keep().disabled]).toEqual([true, false]);
  await choose(user);
  uploadMock.mockResolvedValue(success);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock.mock.lastCall![5]).toEqual({ ...NO_OPTIONS, keepFiles: true });
  await user.click(buttons().getByRole("button", { name: "Open" }));
  await user.click(buttons().getByRole("button", { name: "Usual folder" }));
  await waitFor(() => expect(screen.queryByText("/Volumes/New")).toBeNull());
  expect(keep().disabled).toBe(true);
  expect(actions).toEqual(["/choose", "/reveal", "/reset"]);

  requestMock.mockRejectedValueOnce(new ApiError("Refused", "workFolderRefused"));
  await user.click(buttons().getByRole("button", { name: "Choose another folder" }));
  expect(await screen.findByText(/^EPUB Optimizer cannot write in this folder/)).toBeTruthy();
});
it("offers PNG recompression with lossless images only", async () => {
  const user = userEvent.setup();
  show();
  const file = await choose(user);
  const name = "Compress PNG images better";
  expect(screen.queryByRole("checkbox", { name })).toBeNull();
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  await user.click(screen.getByRole("checkbox", { name }));
  uploadMock.mockResolvedValue({ ...success, preset: "lossless" });
  serve({ ...success, preset: "lossless" });
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock).toHaveBeenLastCalledWith(
    "private-session",
    file,
    "lossless",
    expect.any(Function),
    "optimize",
    {
      ...NO_OPTIONS,
      png: true,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
  // The choice is not sent with a preset that would refuse it.
  await user.click(screen.getByRole("radio", { name: /Balanced/ }));
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock).toHaveBeenLastCalledWith(
    "private-session",
    file,
    "balanced",
    expect.any(Function),
    "optimize",
    {
      ...NO_OPTIONS,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
});
it("sets the images for the device used to read, except with lossless images", async () => {
  const user = userEvent.setup();
  const view = show();
  await choose(user);
  uploadMock.mockResolvedValue(success);
  serve(success);
  const device = (name: string) => screen.getByRole("radio", { name });
  const chosen = () =>
    within(screen.getByRole("radiogroup", { name: "Where will you read?" }))
      .getAllByRole("radio")
      .filter((radio) => radio.ariaChecked === "true")
      .map((radio) => radio.id);
  const advanced = document.getElementById("advanced")!;
  const start = async () => {
    await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
    await waitFor(() => expect(device("Phone").hasAttribute("disabled")).toBe(false));
    return uploadMock.mock.lastCall![5]!;
  };
  expect(chosen()).toEqual(["device-any"]);
  for (const [name, imageSize, grayscale, description] of [
    ["Phone", 1200, false, /up to 1200 px: smaller file/],
    ["Black-and-white e-reader", undefined, true, /Colors are lost, on other devices too/],
    ["Tablet or computer", 2400, false, /up to 2400 px: sharper/],
    ["Any device", undefined, false, /The right choice if you are unsure/],
  ] as const) {
    await user.click(device(name));
    expect(screen.getByText(description)).toBeTruthy();
    // The advanced settings follow, but the user changed none of them.
    expect(within(advanced).queryByText(/^\(\d+\)$/)).toBeNull();
    const sent = await start();
    expect([sent.imageSize, sent.grayscale]).toEqual([imageSize, grayscale]);
  }

  // Settings of the user's own match no device, until one is chosen again.
  await user.click(screen.getByRole("checkbox", { name: "Black-and-white images" }));
  expect(chosen()).toEqual(["device-reader"]);
  await user.selectOptions(screen.getByLabelText("Image size"), "Original dimensions");
  expect(chosen()).toEqual([]);
  expect(screen.getByText(/You chose your own image settings/)).toBeTruthy();
  expect(within(advanced).getByText("(2)")).toBeTruthy();
  await user.click(device("Tablet or computer"));
  expect(chosen()).toEqual(["device-tablet"]);
  expect((screen.getByRole("combobox", { name: "Image size" }) as HTMLSelectElement).value).toBe(
    "other"
  );
  view.unmount();
  show();
  expect(chosen()).toEqual(["device-tablet"]);

  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  expect(screen.queryByRole("radiogroup", { name: "Where will you read?" })).toBeNull();
});
it("offers smaller or original image sizes except with lossless images", async () => {
  const user = userEvent.setup();
  show();
  const file = await choose(user);
  const sent = () => uploadMock.mock.lastCall![5]!.imageSize;
  const start = () => user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  const select = () => screen.getByRole("combobox", { name: "Image size" }) as HTMLSelectElement;
  expect([...select().options].map((option) => option.text)).toEqual([
    "Standard · up to 1600 px",
    "Reduced · up to 1200 px",
    "Original dimensions",
    "Other value…",
  ]);
  for (const [label, imageSize] of [
    ["Reduced · up to 1200 px", 1200],
    ["Original dimensions", 0],
    ["Standard · up to 1600 px", undefined],
  ] as const) {
    await user.selectOptions(select(), label);
    uploadMock.mockResolvedValue({ ...success, imageSize });
    serve({ ...success, imageSize });
    await start();
    expect(uploadMock.mock.lastCall![1]).toBe(file);
    expect(sent()).toBe(imageSize);
    await waitFor(() => expect(select().disabled).toBe(false));
  }
  await user.selectOptions(select(), "Reduced · up to 1200 px");
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  expect(screen.queryByRole("combobox", { name: "Image size" })).toBeNull();
  await start();
  expect(sent()).toBeUndefined();
});
it("offers a maximum book size except with lossless images, and says whether it was respected", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  const sent = () => uploadMock.mock.lastCall![5]!.targetSize;
  const start = () => user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  const select = () => screen.getByRole("combobox", { name: "Maximum size" }) as HTMLSelectElement;
  expect([...select().options].map((option) => option.text.replace("\u00a0", " "))).toEqual([
    "No limit",
    "Up to 50 MB",
    "Up to 25 MB",
    "Up to 15 MB",
    "Up to 10 MB",
    "Up to 5 MB",
    "Other value…",
  ]);
  const note = () => document.getElementById("target")?.textContent?.replaceAll("\u00a0", " ");
  const finish = async (
    outputBytes: number,
    target?: { reached: boolean; imageLimit?: number }
  ) => {
    const summary = {
      ...success.summary!,
      outputBytes,
      target: target && { bytes: 5_000_000, ...target },
    };
    uploadMock.mockResolvedValue({ ...success, summary, targetSize: target && 5 });
    serve({ ...success, summary, targetSize: target && 5 });
    await start();
    await waitFor(() => expect(select().disabled).toBe(false));
  };
  await finish(9_000_000);
  expect(sent()).toBeUndefined();
  expect(note()).toBeUndefined();
  await user.selectOptions(select(), "5");
  await finish(4_000_000, { reached: true });
  expect(sent()).toBe(5);
  expect(note()).toBe("Within the maximum size of 5 MB.");
  await finish(4_000_000, { reached: true, imageLimit: 1000 });
  expect(note()).toBe("Within the maximum size of 5 MB. Images reduced to at most 1000 px.");
  await finish(5_000_001, { reached: false, imageLimit: 800 });
  expect(note()).toBe(
    "The book is 5.01 MB, above the 5 MB requested. This is the lightest version possible without shrinking its images too much. Images reduced to at most 800 px."
  );
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  expect(screen.queryByRole("combobox", { name: "Maximum size" })).toBeNull();
  await start();
  expect(sent()).toBeUndefined();
});
/** A finished book above its maximum size, which WebP images could make lighter. */
const missed: Job = {
  ...success,
  targetSize: 5,
  webpRetry: "available",
  summary: {
    ...success.summary!,
    outputBytes: 9_000_000,
    target: { bytes: 5_000_000, reached: false, webpSuggested: true },
  },
};
/** Answers like the local server while a book is tried again with WebP. */
const serveRetry = (job: Job, others: Job[] = []) => {
  const running: Job = { ...job, webpRetry: "running", state: "running", summary: undefined };
  let current = job;
  requestMock.mockImplementation(async (_token, url) => {
    if (url === `/api/jobs/${job.id}/webp`) current = running;
    if (url === `/api/jobs/${job.id}/cancel`) current = job;
    return url === "/api/jobs" ? [current, ...others] : current;
  });
  return (outcome: Job) => {
    current = outcome;
  };
};
const retryButton = async () => {
  const button = await screen.findByRole("button", { name: "Try again with WebP" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  return button;
};
const retryNote = () => document.getElementById("webp-retry")?.textContent;
it("tries a book above its maximum size again with WebP, without changing the options", async () => {
  const user = userEvent.setup();
  const end = serveRetry(missed);
  show();
  const button = await retryButton();
  // The compatibility warning comes before the choice.
  expect(retryNote()).toContain("Older e-readers may not display them");
  expect(document.getElementById("target")!.textContent).not.toContain("lightest version possible");
  await user.click(button);
  expect(requestMock).toHaveBeenCalledWith("private-session", "/api/jobs/fixture-job/webp", {
    method: "POST",
  });
  await screen.findByRole("button", { name: "Cancel" });
  expect(retryNote()).toBeUndefined();
  expect(screen.queryByRole("link", { name: /Download/ })).toBeNull();
  end({
    ...missed,
    webp: true,
    webpRetry: undefined,
    summary: { ...missed.summary!, outputBytes: 3_000_000, target: { bytes: 5e6, reached: true } },
  });
  await screen.findByRole("link", { name: /Download/ });
  expect(document.getElementById("target")!.textContent).toContain("Within the maximum size");
  expect(retryNote()).toBeUndefined();
  // The next books keep the user's choices.
  expect((screen.getByRole("checkbox", { name: /WebP/ }) as HTMLInputElement).checked).toBe(false);
  expect((screen.getByRole("combobox", { name: "Maximum size" }) as HTMLSelectElement).value).toBe(
    ""
  );
  expect(uploadMock).not.toHaveBeenCalled();
});
it("says why a WebP version was not kept, and restores the offer after a cancellation", async () => {
  const user = userEvent.setup();
  const end = serveRetry(missed);
  show();
  await user.click(await retryButton());
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  await user.click(await retryButton());
  await screen.findByRole("button", { name: "Cancel" });
  end({ ...missed, webpRetry: "heavier" });
  await waitFor(() =>
    expect(retryNote()).toBe("The WebP version was not lighter: this version was kept.")
  );
  expect(document.getElementById("target")!.textContent).toContain("lightest version possible");
  expect(screen.getByRole("link", { name: /Download/ })).toBeTruthy();
  cleanup();
  serve({ ...missed, webpRetry: "failed" });
  show();
  await waitFor(() =>
    expect(retryNote()).toBe("The WebP version could not be made: this version was kept.")
  );
});
it("shows the earlier result again when a WebP retry is refused", async () => {
  const user = userEvent.setup();
  requestMock.mockImplementation(async (_token, url) => {
    if (url.endsWith("/webp")) throw new ApiError("technical fallback", "seriesFull");
    return [missed];
  });
  show();
  await user.click(await retryButton());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("series is full"));
  await retryButton();
  expect(screen.getByRole("link", { name: /Download/ })).toBeTruthy();
});
it("follows any book of a series that is tried again with WebP", async () => {
  const user = userEvent.setup();
  const end = serveRetry({ ...missed, id: "a", name: "a.epub" }, [
    { ...success, id: "b", name: "b.epub" },
  ]);
  show();
  await user.click(await screen.findByRole("button", { name: /a\.epub/ }));
  await user.click(await retryButton());
  await screen.findByRole("button", { name: "Stop the series" });
  expect(rows().map((row) => row[0])).toEqual(["a.epub", "b.epub"]);
  expect(document.getElementById("download-all")).toBeNull();
  end({ ...success, id: "a", name: "a.epub", webp: true });
  await waitFor(() => expect(document.getElementById("download-all")).toBeTruthy());
  expect(rows().map((row) => row[1])).toEqual([
    "1 MiB → 512 KiB (−50 %)",
    "1 MiB → 512 KiB (−50 %)",
  ]);
});
it("stops a WebP retry when asked to before the server has answered", async () => {
  const user = userEvent.setup();
  const book: Job = { ...missed, id: "a", name: "a.epub" };
  const running: Job = { ...book, webpRetry: "running", state: "running", summary: undefined };
  let current = book;
  let answer!: () => void;
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/jobs/a/webp") {
      await new Promise<void>((resolve) => (answer = resolve));
      current = running;
    }
    if (url === "/api/jobs/a/cancel") current = book;
    return url === "/api/jobs" ? [current, { ...success, id: "b", name: "b.epub" }] : current;
  });
  show();
  await user.click(await screen.findByRole("button", { name: /a\.epub/ }));
  await user.click(await retryButton());
  await user.click(await screen.findByRole("button", { name: "Stop the series" }));
  answer();
  await waitFor(() =>
    expect(requestMock).toHaveBeenCalledWith("private-session", "/api/jobs/a/cancel", {
      method: "POST",
    })
  );
  // The first result is back, and the retry can be started again.
  await user.click(await retryButton());
  answer();
  await screen.findByRole("heading", { name: "Optimizing your book" });
  expect(requestMock.mock.calls.filter(([, url]) => url.endsWith("/cancel"))).toHaveLength(1);
});
it("shows the image size of the book being processed after a reload", async () => {
  serve({ ...success, state: "running", summary: undefined, imageSize: 0 });
  show();
  await waitFor(() =>
    expect((screen.getByRole("combobox", { name: "Image size" }) as HTMLSelectElement).value).toBe(
      "0"
    )
  );
});
it("offers WebP conversion except with lossless images, and reports image fidelity", async () => {
  const user = userEvent.setup();
  show();
  const file = await choose(user);
  const webp = screen.getByRole("checkbox", { name: "Convert images to WebP" });
  expect(screen.getByText(/Older e-readers may not display these images/)).toBeTruthy();
  await user.click(webp);
  expect((webp as HTMLInputElement).checked).toBe(true);

  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  expect((webp as HTMLInputElement).checked).toBe(false);
  expect((webp as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText("Not available with the Lossless images preset.")).toBeTruthy();

  await user.click(screen.getByRole("radio", { name: /Balanced/ }));
  expect((webp as HTMLInputElement).checked).toBe(true);
  const done: Job = {
    ...success,
    webp: true,
    summary: {
      ...success.summary!,
      images: {
        checked: 13,
        lowestSsim: 0.9159,
        toWebp: 12,
        grayscale: 0,
        fallback: 2,
        keptOriginal: 1,
      },
    },
  };
  uploadMock.mockResolvedValue(done);
  serve(done);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock).toHaveBeenCalledWith(
    "private-session",
    file,
    "balanced",
    expect.any(Function),
    "optimize",
    {
      ...NO_OPTIONS,
      webp: true,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
  expect(
    await screen.findByText("Image fidelity checked: 13. Lowest score: 0.91 (1 = identical).")
  ).toBeTruthy();
  expect(screen.getByText("Converted to WebP: 12.")).toBeTruthy();
  expect(screen.getByText("Re-encoded at higher quality to stay faithful: 2.")).toBeTruthy();
  expect(screen.getByText("Kept unchanged because no result was faithful enough: 1.")).toBeTruthy();
});
it("offers black-and-white images except with lossless images, and says what changed", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  const name = "Black-and-white images";
  const sent = () => uploadMock.mock.lastCall![5]!.grayscale;
  await user.click(screen.getByRole("checkbox", { name }));
  expect(screen.getByText(/Colors are lost, on phones and tablets too\./)).toBeTruthy();
  const done: Job = {
    ...success,
    grayscale: true,
    summary: {
      ...success.summary!,
      images: {
        checked: 13,
        lowestSsim: 0.9,
        toWebp: 0,
        grayscale: 13,
        fallback: 0,
        keptOriginal: 0,
      },
    },
  };
  uploadMock.mockResolvedValue(done);
  serve(done);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(sent()).toBe(true);
  expect(
    await screen.findByText("In black and white: 13. The score does not count the loss of colors.")
  ).toBeTruthy();
  // The choice is hidden and not sent with lossless images, then comes back.
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  expect(screen.queryByRole("checkbox", { name })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(sent()).toBe(false);
  await user.click(screen.getByRole("radio", { name: /Balanced/ }));
  expect((screen.getByRole("checkbox", { name }) as HTMLInputElement).checked).toBe(true);
});
it("says what was left unchanged in a special book", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  const done: Job = {
    ...success,
    summary: { ...success.summary!, adaptations: ["protected-fonts", "fixed-layout"] },
  };
  uploadMock.mockResolvedValue(done);
  serve(done);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(
    await screen.findByText("The protected fonts of this book were left unchanged.")
  ).toBeTruthy();
  expect(screen.getByText("Fixed-layout book: its images kept their dimensions.")).toBeTruthy();
});
it("restores an active job and cancels it without offering an EPUB download", async () => {
  const user = userEvent.setup();
  const running = { ...success, state: "running", preset: "author" } as Job;
  serve(running);
  show();
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy());
  expect(
    (screen.getByRole("radio", { name: /Author/ }) as HTMLElement).getAttribute("aria-checked")
  ).toBe("true");
  serve({
    ...running,
    state: "cancelled",
    reports: { json: false, html: false },
  });
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: /cancelled/i })).toBeTruthy());
  expect(requestMock).toHaveBeenCalledWith("private-session", "/api/jobs/fixture-job/cancel", {
    method: "POST",
  });
  expect(screen.queryByRole("link", { name: /Download/ })).toBeNull();
});
it("names the pipeline's real stage headers instead of the generic progress text", async () => {
  // Headers printed by src/optimization.ts as "=== <stage> ===" and relayed by the worker.
  const expected = {
    "Optimize EPUB": "Optimizing content",
    "Validate Text Preservation": "Checking text preservation",
    "Validate Content Integrity": "Checking content integrity",
    "Create Candidate EPUB": "Creating the optimized book",
    "Validate Candidate EPUB": "EPUBCheck validation",
    "Publish Validated EPUB": "Preparing your download",
    Cleanup: "Cleaning up",
  };
  for (const [stage, label] of Object.entries(expected)) {
    serve({ ...success, state: "running", stage });
    const view = show();
    await waitFor(() => expect(screen.getByText(label)).toBeTruthy());
    view.unmount();
  }
});
it("localizes failures, keeps engine diagnostics as text and never links failed output", async () => {
  serve({
    ...success,
    state: "failed",
    errorCode: "timeout",
    error: "<img src=x onerror=alert(1)>",
  });
  const user = userEvent.setup();
  show();
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  await user.selectOptions(screen.getByLabelText("Language"), "fr");
  expect(screen.getByRole("alert").textContent).toContain("<img src=x onerror=alert(1)>");
  expect(document.querySelector("img")).toBeNull();
  expect(document.getElementById("download")).toBeNull();
  expect(screen.getByRole("link", { name: /JSON/ })).toBeTruthy();
});
const epub = (name: string, content = "generated fixture") =>
  new File([content], name, { type: "application/epub+zip" });
const drop = (...files: File[]) =>
  fireEvent.drop(document.getElementById("drop")!, { dataTransfer: { files } });
const rows = () =>
  [...document.querySelectorAll("#series li")].map((row) =>
    [...row.querySelectorAll("span")].map((item) => item.textContent)
  );
it("recovers from an upload error and shows the earlier results again", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  uploadMock.mockRejectedValue(new ApiError("technical fallback", "busy"));
  serve(success);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("already"));
  expect(await screen.findByRole("link", { name: /Download EPUB/ })).toBeTruthy();
  expect(document.getElementById("series")).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Optimize my EPUB" }) as HTMLButtonElement).disabled
  ).toBe(false);
});
it("selects valid books only and limits a series", () => {
  show();
  drop(epub("a.epub"), epub("notes.txt"), epub("empty.epub", ""), epub("b.epub"));
  expect(screen.getByText("2 books selected")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("Files ignored: 2.");
  expect(screen.getByRole("button", { name: "Optimize 2 EPUBs" })).toBeTruthy();
  drop(...Array.from({ length: 21 }, (_, index) => epub(`${index}.epub`)));
  expect(screen.getByRole("alert").textContent).toContain("up to 20 books");
  expect(screen.getByText("2 books selected")).toBeTruthy();
  drop(epub("notes.txt"));
  expect(screen.getByRole("alert").textContent).toContain("non-empty EPUB");
});
it("processes several books in turn, keeps going after a failure and details any of them", async () => {
  const user = userEvent.setup();
  show();
  const files = [epub("a.epub"), epub("b.epub"), epub("c.epub")];
  drop(...files);
  const outcomes: Job[] = [
    { ...success, id: "a", name: "a.epub" },
    { ...success, id: "b", name: "b.epub", state: "failed", summary: undefined, error: "Broken" },
    { ...success, id: "c", name: "c.epub" },
  ];
  const server: Job[] = [];
  const releases: Array<() => void> = [];
  uploadMock.mockImplementation(
    (_token, file) =>
      new Promise((resolve) => {
        releases.push(() => {
          const job = outcomes.find((item) => item.name === file.name)!;
          server.push(job);
          serve(...server);
          resolve(job);
        });
      })
  );
  await user.click(screen.getByRole("button", { name: "Optimize 3 EPUBs" }));
  expect(rows()).toEqual([
    ["a.epub", "Uploading file"],
    ["b.epub", "Waiting"],
    ["c.epub", "Waiting"],
  ]);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  releases[0]!();
  await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
  expect(document.getElementById("download-all")).toBeNull();
  // A finished book can be downloaded and read while the next one is processed.
  expect(screen.getByRole("link", { name: "Download a.epub" }).getAttribute("href")).toBe(
    "/api/jobs/a/download"
  );
  await user.click(screen.getByRole("button", { name: /a\.epub/ }));
  expect(screen.getByRole("heading", { name: "Your book is ready" })).toBeTruthy();
  releases[1]!();
  await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(3));
  releases[2]!();
  await screen.findByRole("heading", { name: "Books processed: 3 of 3" });
  // Only the first book replaces the previous results.
  expect(uploadMock.mock.calls.map((call) => [call[1], call[6]])).toEqual([
    [files[0], false],
    [files[1], true],
    [files[2], true],
  ]);
  expect(rows().map((row) => row[1])).toEqual([
    "1 MiB → 512 KiB (−50 %)",
    "The book could not be optimized",
    "1 MiB → 512 KiB (−50 %)",
  ]);
  expect(document.getElementById("series-total")!.textContent).toBe(
    "Total size: 2 MiB → 1 MiB (−50 %)"
  );
  expect(screen.queryByRole("link", { name: "Download b.epub" })).toBeNull();
  expect(revealed().at(-1)).toBe(document.getElementById("download-all"));
  // The archive holds the two successful books.
  expect(screen.getByRole("link", { name: "Download 2 books (ZIP)" }).getAttribute("href")).toBe(
    "/api/jobs/download"
  );
  await user.click(screen.getByRole("button", { name: /b\.epub/ }));
  expect(screen.getByRole("alert").textContent).toContain("Broken");
  const closing = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
});
it("stops the series at the current book, or when the server refuses one", async () => {
  const user = userEvent.setup();
  show();
  drop(epub("a.epub"), epub("b.epub"));
  const active: Job = { ...success, id: "a", name: "a.epub", state: "running", summary: undefined };
  let cancelled = false;
  requestMock.mockImplementation(async (_token, url) => {
    if (url.endsWith("/cancel")) cancelled = true;
    const job: Job = { ...active, state: cancelled ? "cancelled" : "running" };
    return url === "/api/jobs" ? [job] : job;
  });
  uploadMock.mockResolvedValue(active);
  await user.click(screen.getByRole("button", { name: "Optimize 2 EPUBs" }));
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Stop the series" }));
  await waitFor(() =>
    expect(rows().map((row) => row[1])).toEqual(["Processing cancelled", "Not processed"])
  );
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop the series" })).toBeNull());
  expect(uploadMock).toHaveBeenCalledTimes(1);

  serve({ ...success, id: "a", name: "a.epub" });
  uploadMock
    .mockResolvedValueOnce({ ...success, id: "a", name: "a.epub" })
    .mockRejectedValueOnce(new ApiError("technical fallback", "seriesFull"));
  await user.click(screen.getByRole("button", { name: "Optimize 2 EPUBs" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("series is full"));
  expect(rows().map((row) => row[1])).toEqual(["1 MiB → 512 KiB (−50 %)", "Not processed"]);
});
it("cancels a book whose upload ends after the series was stopped", async () => {
  const user = userEvent.setup();
  show();
  drop(epub("a.epub"), epub("b.epub"));
  const active: Job = { ...success, id: "a", name: "a.epub", state: "running", summary: undefined };
  let finishUpload!: (job: Job) => void;
  uploadMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishUpload = resolve;
      })
  );
  await user.click(screen.getByRole("button", { name: "Optimize 2 EPUBs" }));
  await user.click(screen.getByRole("button", { name: "Stop the series" }));
  serve({ ...active, state: "cancelled" });
  finishUpload(active);
  await waitFor(() =>
    expect(rows().map((row) => row[1])).toEqual(["Processing cancelled", "Not processed"])
  );
  expect(requestMock).toHaveBeenCalledWith("private-session", "/api/jobs/a/cancel", {
    method: "POST",
  });
  expect(uploadMock).toHaveBeenCalledTimes(1);
});

it("keeps the cover unchanged on request and checks a book with EPUBCheck only", async () => {
  const user = userEvent.setup();
  show();
  const file = await choose(user);
  const cover = screen.getByRole("checkbox", { name: "Keep the cover unchanged" });
  await user.click(screen.getByRole("radio", { name: /Lossless/ }));
  await user.click(cover);
  expect((cover as HTMLInputElement).checked).toBe(true);
  uploadMock.mockResolvedValue({ ...success, preset: "lossless", cover: true });
  serve({ ...success, preset: "lossless", cover: true });
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  expect(uploadMock).toHaveBeenLastCalledWith(
    "private-session",
    file,
    "lossless",
    expect.any(Function),
    "optimize",
    {
      ...NO_OPTIONS,
      cover: true,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
  await screen.findByRole("link", { name: /Download/ });

  const valid: Job = {
    ...success,
    mode: "validate",
    summary: undefined,
    validation: { fatals: 0, errors: 0, warnings: 2, bytes: 2 * 1048576 },
    reports: { json: true, html: false },
  };
  // While the check runs, the server reports no image options for it.
  const checking: Job = { ...valid, state: "running", stage: "Validate EPUB", cover: false };
  uploadMock.mockResolvedValue(checking);
  requestMock.mockResolvedValueOnce([checking]).mockResolvedValue([valid]);
  await user.click(screen.getByRole("button", { name: "Check with EPUBCheck" }));
  expect(uploadMock).toHaveBeenLastCalledWith(
    "private-session",
    file,
    "lossless",
    expect.any(Function),
    "validate",
    {
      ...NO_OPTIONS,
      cover: true,
      imageSize: undefined,
      targetSize: undefined,
    },
    false
  );
  expect(await screen.findByRole("heading", { name: "Valid book" })).toBeTruthy();
  // A check carries no image options and must not clear the user's choices.
  expect((cover as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText("CHECK · book.epub")).toBeTruthy();
  expect(screen.getByText("EPUBCheck found no errors. Your book was not modified.")).toBeTruthy();
  const metrics = document.getElementById("validation")!;
  expect(metrics.textContent).toBe("Errors0Warnings2File size2 MiB");
  expect(screen.queryByRole("link", { name: /Download/ })).toBeNull();
  expect(screen.getByRole("link", { name: /JSON/ }).getAttribute("href")).toBe(
    "/api/jobs/fixture-job/json"
  );

  const invalid: Job = {
    ...valid,
    state: "failed",
    validation: { fatals: 1, errors: 2, warnings: 0, bytes: 1024 },
  };
  serve(invalid);
  uploadMock.mockResolvedValue(invalid);
  await user.click(screen.getByRole("button", { name: "Check with EPUBCheck" }));
  expect(await screen.findByRole("heading", { name: "Invalid book" })).toBeTruthy();
  expect(screen.getByText("EPUBCheck found errors. The JSON report lists them.")).toBeTruthy();
  expect(document.getElementById("validation")!.textContent).toContain("Errors3");
});

it("compares changed images on request, least faithful first, without book names", async () => {
  const user = userEvent.setup();
  show();
  await choose(user);
  const item = {
    ssim: 0.9149,
    operations: ["png-to-jpeg" as const, "to-webp" as const],
    fallback: true,
    beforeBytes: 2048,
    afterBytes: 512,
  };
  const done: Job = {
    ...success,
    comparisons: [item, { ...item, ssim: 0.97, operations: ["recompress"], fallback: false }],
  };
  uploadMock.mockResolvedValue(done);
  serve(done);
  await user.click(screen.getByRole("button", { name: "Optimize my EPUB" }));
  const toggle = await screen.findByText("Compare changed images (2)");
  // Closed by default: no preview is requested before the user asks.
  expect(document.querySelectorAll("#image-comparison img")).toHaveLength(0);
  await user.click(toggle);
  const images = [...document.querySelectorAll<HTMLImageElement>("#image-comparison img")];
  expect(images.map((image) => [image.getAttribute("src"), image.alt])).toEqual([
    ["/api/jobs/fixture-job/images/0/before", "Image 1, before"],
    ["/api/jobs/fixture-job/images/0/after", "Image 1, after"],
    ["/api/jobs/fixture-job/images/1/before", "Image 2, before"],
    ["/api/jobs/fixture-job/images/1/after", "Image 2, after"],
  ]);
  expect(images[0]!.getAttribute("loading")).toBe("lazy");
  expect(
    screen.getByText(
      "Fidelity: 0.91 (1 = identical) · converted to WebP · re-encoded at higher quality"
    )
  ).toBeTruthy();
  expect(screen.getByText("Fidelity: 0.97 (1 = identical)")).toBeTruthy();
  expect(screen.getAllByText(/^Before · 2 KiB$/)).toHaveLength(2);
  expect(screen.getAllByText(/^After · 0.5 KiB$/)).toHaveLength(2);
});

it("hides the folder button in a browser", async () => {
  show();
  await waitFor(() => expect(requestMock).toHaveBeenCalledWith("private-session", "/api/jobs"));
  expect(screen.queryByRole("button", { name: "Choose a folder" })).toBeNull();
  expect(requestMock).not.toHaveBeenCalledWith("private-session", "/api/folder");
});
it("moves the page once when the connection is lost during a folder", async () => {
  let reads = 0;
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/jobs") return [];
    if (url === "/api/folder" && ++reads > 1) throw new Error("offline");
    return {
      input: "~/Books",
      output: "~/Books/optimized",
      watchOutput: "~/Books-optimized",
      replaces: false,
      state: "running",
      books: [{ name: "a.epub", bytes: 2097152, state: "running" }],
    } satisfies FolderView;
  });
  render(<App token="private-session" maxUpload={1024} folders />);
  const lost = await screen.findByRole("alert", undefined, { timeout: 3000 });
  await waitFor(() => expect(reads).toBeGreaterThan(3), { timeout: 4000 });
  expect(revealed()).toEqual([lost]);
  // Beside the folder in progress, not beside the choice of the books.
  expect(document.querySelector("#folder")!.parentElement!.contains(lost)).toBe(true);
});
it("optimizes a whole folder, asks before replacing results and details every book", async () => {
  const user = userEvent.setup();
  const chosen: FolderView = {
    input: "~/Books",
    output: "~/Books/optimized",
    watchOutput: "~/Books-optimized",
    replaces: true,
    state: "ready",
    books: [
      { name: "a.epub", bytes: 2097152, state: "waiting" },
      { name: "b.epub", bytes: 2097152, state: "waiting" },
      { name: "c.epub", bytes: 1048576, state: "waiting" },
    ],
  };
  let folder: FolderView | null = null;
  const actions: string[] = [];
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/jobs") return [];
    const action = url.slice("/api/folder/".length);
    if (action) actions.push(action);
    if (action === "input") folder = chosen;
    else if (action === "output") folder = { ...chosen, output: "~/Results", replaces: false };
    else if (action === "forget") folder = null;
    else if (action === "cancel") folder = { ...folder!, state: "cancelling" };
    else if (action.startsWith("start")) {
      if (!action.includes("replace=1") && folder!.replaces)
        throw new ApiError("Existing results.", "folderExisting");
      folder = {
        ...folder!,
        state: "running",
        books: [
          { ...chosen.books[0]!, state: "success", outputBytes: 1048576 },
          { ...chosen.books[1]!, state: "running" },
          chosen.books[2]!,
        ],
      };
    }
    return folder;
  });
  render(<App token="private-session" maxUpload={2 * 1024 ** 3} imageConcurrency={4} folders />);
  expect(screen.getByText("Up to 20 books · 2 GiB maximum each")).toBeTruthy();
  const images = () =>
    screen.getByLabelText<HTMLInputElement>("Images processed at the same time").placeholder;
  expect(images()).toBe("4");
  await choose(user);
  await user.click(screen.getByRole("button", { name: "Choose a folder" }));
  // The folder takes the place of the book.
  expect(await screen.findByText("~/Books")).toBeTruthy();
  expect(screen.queryByText("book.epub")).toBeNull();
  expect(screen.getByText("3 EPUBs · 5 MiB · Without subfolders")).toBeTruthy();
  // The limits of a series do not apply, and the results are not temporary.
  expect(screen.queryByText(/^Up to 20 books/)).toBeNull();
  expect(screen.getByText(/the results stay in their folder/)).toBeTruthy();
  expect(screen.getByText("~/Books/optimized")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Analyze without changes" }).disabled
  ).toBe(true);

  const start = screen.getByRole("button", { name: "Optimize the whole folder" });
  await user.click(start);
  const refusal = await screen.findByText(/already contains files with the same names/);
  // Beside the choice that solves it, not under the settings.
  expect(document.querySelector("#drop")!.parentElement!.contains(refusal)).toBe(true);
  expect(revealed().map((element) => element.getAttribute("role"))).toEqual(["alert"]);
  expect(images()).toBe("4");
  await user.selectOptions(screen.getByLabelText("Books processed at the same time"), "3");
  // The books share the images, and so the memory.
  expect(images()).toBe("1");
  await user.click(screen.getByRole("checkbox", { name: "Replace the existing results" }));
  await user.click(start);
  expect(await screen.findByText("Books processed: 1 of 3")).toBeTruthy();
  expect(revealed()).toHaveLength(2);
  expect(revealed()[1]!.querySelector("#folder")).toBeTruthy();
  expect(actions.at(-1)).toMatch(/^start\?preset=balanced&jobs=3&replace=1/);
  expect(uploadMock).not.toHaveBeenCalled();
  expect(screen.queryByText(/already contains files with the same names/)).toBeNull();
  const card = within(document.getElementById("folder")!);
  expect(card.getByText("2 MiB → 1 MiB (−50 %)")).toBeTruthy();
  expect(card.getByText("Waiting")).toBeTruthy();
  for (const name of ["Choose EPUBs", "Choose a folder", "Remove the folder", "Change"])
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled, name).toBe(true);
  // Closing the application now would stop the books: it must ask.
  const closing = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);

  await user.click(card.getByRole("button", { name: "Stop" }));
  expect(actions.at(-1)).toBe("cancel");
  folder = {
    ...chosen,
    state: "failed",
    books: [
      { ...chosen.books[0]!, state: "success", outputBytes: 1048576 },
      { ...chosen.books[1]!, state: "success", outputBytes: 1048576 },
      { ...chosen.books[2]!, state: "failed", error: "Too slow", errorCode: "timeout" },
    ],
  };
  expect(await card.findByText(/^Books not optimized: 1\./, {}, { timeout: 3000 })).toBeTruthy();
  expect(revealed().at(-1)).toBe(document.getElementById("folder"));
  expect(card.getByText("The processing time limit was exceeded.")).toBeTruthy();
  expect(card.getByText("Total size: 4 MiB → 2 MiB (−50 %)")).toBeTruthy();
  const closed = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(closed);
  expect(closed.defaultPrevented).toBe(false);
  await user.click(card.getByRole("button", { name: "Open the results folder" }));
  expect(actions.at(-1)).toBe("reveal");
  // The accepted replacement was for that run only.
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Replace the existing results" }).checked
  ).toBe(false);

  await user.click(screen.getByRole("button", { name: "Change" }));
  expect(await screen.findByText("~/Results")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Replace the existing results" })).toBeNull();
  await choose(user);
  await waitFor(() => expect(screen.queryByText("~/Results")).toBeNull());
  expect(actions.at(-1)).toBe("forget");
  expect(screen.getByText("book.epub")).toBeTruthy();
});
it("watches a folder, stops on request and frees a folder left by another watch", async () => {
  const user = userEvent.setup();
  const empty: FolderView = {
    ...{ input: "~/Inbox", output: "~/Inbox/optimized", watchOutput: "~/Inbox-optimized" },
    ...{ replaces: false, state: "ready", books: [] },
  };
  let folder: FolderView | null = null;
  const actions: string[] = [];
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/jobs") return [];
    const action = url.slice("/api/folder/".length);
    if (action) actions.push(action);
    if (action === "input") folder = empty;
    else if (action === "watch-output") folder = { ...empty, watchOutput: "~/Results" };
    else if (action === "unlock") folder = { ...folder!, watch: undefined };
    else if (action === "cancel")
      folder = { ...folder!, watch: { ...folder!.watch!, state: "stopping" } };
    else if (action.startsWith("watch?"))
      folder = { ...folder!, watch: { state: "running", books: [], total: 0 } };
    return folder;
  });
  render(<App token="private-session" maxUpload={1024 ** 2} folders />);
  await user.click(screen.getByRole("button", { name: "Choose a folder" }));
  // An empty folder can only be watched.
  const watch = await screen.findByRole<HTMLButtonElement>("radio", { name: /^Watch/ });
  await waitFor(() => expect(watch.getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByText("~/Inbox-optimized")).toBeTruthy();
  expect(screen.queryByLabelText("Books processed at the same time")).toBeNull();
  await user.click(screen.getByRole("radio", { name: /^Optimize once/ }));
  expect(screen.getByText("~/Inbox/optimized")).toBeTruthy();
  await user.click(screen.getByRole("radio", { name: /^Watch/ }));
  await user.click(screen.getByRole("button", { name: "Change" }));
  expect(await screen.findByText("~/Results")).toBeTruthy();

  const settle = screen.getByLabelText<HTMLInputElement>(/^Wait before processing a book/);
  await user.clear(settle);
  await user.type(settle, "10");
  await user.click(screen.getByRole("button", { name: "Start watching" }));
  expect(actions.at(-1)).toMatch(/^watch\?preset=balanced&settle=10/);
  const card = within(document.getElementById("watch")!);
  expect(card.getByText("The folder is being watched")).toBeTruthy();
  const closing = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);

  const books: FolderView["books"] = [
    { name: "new & old.epub", bytes: 2048, state: "success", outputBytes: 1024 },
    { name: "seen.epub", bytes: 2048, state: "known" },
    { name: "bad.epub", bytes: 2048, state: "failed", error: "Not a book" },
  ];
  folder = { ...folder!, watch: { state: "running", books, total: 3 } };
  expect(await card.findByText("2 KiB → 1 KiB (−50 %)", {}, { timeout: 3000 })).toBeTruthy();
  expect(card.getByText("Already optimized earlier")).toBeTruthy();
  expect(card.getByText("Not a book")).toBeTruthy();
  expect(card.getByText("Books seen since the start: 3")).toBeTruthy();
  expect(card.queryByRole("button", { name: "Open the results of bad.epub" })).toBeNull();
  await user.click(card.getByRole("button", { name: "Open the results of new & old.epub" }));
  expect(actions.at(-1)).toBe("watch/reveal?book=new%20%26%20old.epub");
  await user.click(card.getByRole("button", { name: "Open the results folder" }));
  expect(actions.at(-1)).toBe("watch/reveal");
  await user.click(card.getByRole("button", { name: "Stop" }));
  expect(actions.at(-1)).toBe("cancel");
  folder = { ...folder, watch: { state: "stopped", books, total: 3 } };
  expect(await card.findByText("Watching has stopped", {}, { timeout: 3000 })).toBeTruthy();

  folder = {
    ...folder,
    watch: { state: "failed", books: [], total: 0, locked: true, errorCode: "watchLocked" },
  };
  await user.click(card.getByRole("button", { name: "Open the results folder" }));
  await user.click(await card.findByRole("button", { name: "Free the folder" }));
  expect(actions.at(-1)).toBe("unlock");
  await waitFor(() => expect(document.getElementById("watch")).toBeNull());
});
it("lists the old versions of the watched books before it deletes them", async () => {
  const user = userEvent.setup();
  const nothing = { books: [], versions: 0, bytes: 0, untouched: 0 };
  let folder: FolderView = {
    ...{ input: "~/Inbox", output: "~/Inbox/optimized", watchOutput: "~/Inbox-optimized" },
    ...{ replaces: false, state: "ready", books: [{ name: "a.epub", bytes: 9, state: "waiting" }] },
    // A page opened again shows the last search.
    storage: { state: "ready", keep: 2, ...nothing },
  };
  const actions: string[] = [];
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/jobs") return [];
    if (url === "/api/work-folder") return {};
    const action = url.slice("/api/folder/".length);
    if (action) actions.push(action);
    if (action.startsWith("versions?"))
      folder = { ...folder, storage: { state: "searching", keep: 1, ...nothing } };
    else if (action === "versions/remove")
      folder = { ...folder, storage: { ...folder.storage!, state: "removing" } };
    return folder;
  });
  render(<App token="private-session" maxUpload={1024 ** 2} folders />);
  expect(await screen.findByText("No old version to delete")).toBeTruthy();
  const keep = await screen.findByLabelText<HTMLInputElement>("Versions to keep per book");
  await user.clear(keep);
  await user.type(keep, "1");
  await user.click(screen.getByRole("button", { name: "Find old versions" }));
  expect(actions).toEqual(["versions?keep=1"]);
  const card = within(document.getElementById("storage")!);
  expect(card.getByText("Checking the results…")).toBeTruthy();
  expect(card.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start watching" }).disabled).toBe(
    true
  );

  folder = {
    ...folder,
    storage: {
      ...{ state: "ready", keep: 1, versions: 3, bytes: 3072, untouched: 2 },
      books: [
        { name: "a.epub", versions: 2, bytes: 2048 },
        { name: "a.epub", versions: 1, bytes: 1024 },
      ],
    },
  };
  expect(await card.findByText("Old versions found: 3", {}, { timeout: 3000 })).toBeTruthy();
  expect(card.getByText("To delete: 2 · 2 KiB")).toBeTruthy();
  expect(card.getByText(/unknown: 2\.$/)).toBeTruthy();
  await user.click(card.getByRole("button", { name: "Delete permanently (3 KiB)" }));
  expect(actions.at(-1)).toBe("versions/remove");
  expect(card.getByText("Deleting…")).toBeTruthy();
  expect(card.queryByRole("button")).toBeNull();
  const removed = { versions: 3, bytes: 3072 };
  folder = { ...folder, storage: { state: "ready", keep: 1, ...nothing, removed } };
  expect(
    await card.findByText("Versions deleted: 3. Space freed: 3 KiB.", {}, { timeout: 3000 })
  ).toBeTruthy();
});
it("finds a finished folder again after a reload, and keeps the book when the dialog is cancelled", async () => {
  const user = userEvent.setup();
  let folder: FolderView | null = {
    input: "~/Books",
    output: "~/Books/optimized",
    watchOutput: "~/Books-optimized",
    replaces: true,
    state: "cancelled",
    books: [
      { name: "a.epub", bytes: 10, state: "success", outputBytes: 9 },
      { name: "b.epub", bytes: 10, state: "skipped" },
    ],
  };
  requestMock.mockImplementation(async (_token, url) => {
    if (url === "/api/folder/forget") folder = null;
    return url === "/api/jobs" ? [] : folder;
  });
  render(<App token="private-session" maxUpload={1024 * 1024} folders />);
  expect(await screen.findByText(/^Processing stopped\./)).toBeTruthy();
  expect(screen.getByText("Not processed")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Remove the folder" }));
  await waitFor(() => expect(document.getElementById("folder")).toBeNull());
  await choose(user);
  await user.click(screen.getByRole("button", { name: "Choose a folder" }));
  expect(screen.getByText("book.epub")).toBeTruthy();
});
