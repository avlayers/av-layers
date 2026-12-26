/** The choices of a number of days on the screen: `1d`, `3d`. */
export const daysOptions = (counts: readonly number[]) =>
  counts.map(count => ({
    value: String(count),
    show: `${count}d`,
    label: `${count} ${count === 1 ? 'day' : 'days'}`
  }));
