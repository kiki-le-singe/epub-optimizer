import { reportError, reportInfo } from "./diagnostics.js";
import fs from "fs-extra";

/**
 * Compare and report original vs optimized file sizes
 * @param originalPath Path to original file
 * @param optimizedPath Path to optimized file
 */
async function reportFileSizeComparison(
  originalPath: string,
  optimizedPath: string
): Promise<void> {
  try {
    const originalSize = (await fs.stat(originalPath)).size;
    const optimizedSize = (await fs.stat(optimizedPath)).size;
    const percent = originalSize
      ? `${((Math.abs(originalSize - optimizedSize) / originalSize) * 100).toFixed(2)}% `
      : "";
    const bytesSaved = originalSize - optimizedSize;

    const change =
      bytesSaved > 0
        ? `Reduction: ${percent}(${formatFileSize(bytesSaved)} saved)`
        : bytesSaved < 0
          ? `Increase: ${percent}(${formatFileSize(-bytesSaved)} larger)`
          : "Size unchanged";
    reportInfo(`
📊 File Size Comparison:
   Original: ${formatFileSize(originalSize)}
   Optimized: ${formatFileSize(optimizedSize)}
   ${change}
    `);
  } catch {
    reportError("⚠️ Could not generate file size comparison");
  }
}

/**
 * Format file size in human readable format
 * @param bytes File size in bytes
 * @returns Formatted file size
 */
function formatFileSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }

  return `${size.toFixed(2)} ${units[unitIndex]}`;
}

export { formatFileSize, reportFileSizeComparison };
