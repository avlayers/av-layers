/** Bytes, as people read them. */
const MB = 1_000_000;
export const megabytes = (bytes: number): number => Math.round(bytes / MB);
export const sizeText = (bytes: number): string => `${megabytes(bytes)} MB`;
