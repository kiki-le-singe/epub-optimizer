#!/usr/bin/env node
import { parseArgs } from "node:util";
import { canOpenBrowser, openBrowser } from "./ui/open-browser.js";
import { startLocalUi } from "./ui/server.js";
import { isEntryPoint } from "./scripts/utils.js";
import { reportError, reportInfo } from "./utils/diagnostics.js";

export async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "8787" },
      "no-open": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  if (values.help) {
    reportInfo(
      "Usage: epub-optimizer-ui [--host 127.0.0.1|0.0.0.0] [--port 8787] [--no-open]\nLocal interface for one or several EPUBs. Java and EPUBCheck are required outside Docker.\nIt opens in your browser when started from a terminal on this computer; --no-open only prints its address."
    );
    return;
  }
  if (!/^\d+$/.test(values.port!) || Number(values.port) < 1024 || Number(values.port) > 65535)
    throw new Error("The port must be between 1024 and 65535.");
  if (values.host !== "127.0.0.1" && values.host !== "0.0.0.0")
    throw new Error("Unsupported host address.");
  const app = await startLocalUi({ host: values.host, port: Number(values.port) });
  reportInfo(
    `EPUB Optimizer · Local interface: ${app.url}\nBooks are processed one after another. Results are temporary. Press Ctrl+C to stop.`
  );
  if (
    !values["no-open"] &&
    canOpenBrowser({
      host: values.host,
      interactive: process.stdout.isTTY === true,
      env: process.env,
      platform: process.platform,
    })
  ) {
    reportInfo("Opening your browser. If nothing happens, open the address above.");
    openBrowser(app.url);
  }
  const stop = () => {
    void app.close().catch((error: unknown) => {
      reportError(error);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
if (isEntryPoint(import.meta.url))
  void main().catch((error: unknown) => {
    reportError(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
