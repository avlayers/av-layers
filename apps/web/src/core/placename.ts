/** Names of places from a link, a file or the pilot. */
const MAX_LENGTH = 60;
export const placeName = (text: string): string => text.trim().slice(0, MAX_LENGTH);
/** The name of a place without one. v1 deletes places without a name. */
export const UNNAMED = 'Dropped pin';
