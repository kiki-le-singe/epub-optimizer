/** Books in one series, shared by the local server and the browser page. */
export const MAX_BOOKS = 20;

/**
 * Longest image side the interface offers besides the preset's own limit (1600 pixels),
 * in pixels; 0 keeps the original dimensions.
 */
export const IMAGE_SIZES = [1200, 0] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** Maximum book sizes the interface offers, in megabytes (1 MB = 1,000,000 bytes). */
export const TARGET_SIZES = [50, 25, 15, 10, 5] as const;
export type TargetSize = (typeof TARGET_SIZES)[number];
