/** Books in one series, shared by the local server and the browser page. */
export const MAX_BOOKS = 20;

/**
 * Longest image side the interface offers besides the preset's own limit (1600 pixels),
 * in pixels; 0 keeps the original dimensions.
 */
export const IMAGE_SIZES = [1200, 0] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
