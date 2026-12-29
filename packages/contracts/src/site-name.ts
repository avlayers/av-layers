/** A general closure applies to every discipline. Other restrictions can still come from tags. */
export const closedSiteName = (name: string | null | undefined): boolean => /\b(?:closed|stengt for all flyving)\b/i.test(name ?? '');

const PARAGLIDING_EXCLUDED_NAME = /\b(?:no[\s-]*(?:pg|paragliding|paragliders?)|(?:hg|hang[\s-]*gliding|hang[\s-]*gliders?)[\s-]*only|(?:pg|paragliding|paragliders?)[\s-]*(?:prohibited|banned|forbidden|not[\s-]+allowed))\b/i;
/** Whether a launch title explicitly excludes paragliding (e.g. "(no PG)"). */
export const paraglidingExcludedName = (name: string | null | undefined): boolean => PARAGLIDING_EXCLUDED_NAME.test(name ?? '');
