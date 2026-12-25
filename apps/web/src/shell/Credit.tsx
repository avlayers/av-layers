import { feed } from '../core/feed.ts';
import { isDarkMap } from '../core/state.ts';
import { photoCredits } from '../map/photo.ts';

/** Attribution of the map and its data. */
export const Credit = () => (
  <button class="credit" data-look={isDarkMap() ? 'dark' : 'light'} data-act="show:sources" aria-label="Sources">
    © OSM
    {photoCredits().map(name => (
      <span key={name}>{name}</span>
    ))}
    {feed().invented && <b>Sample</b>}
  </button>
);
