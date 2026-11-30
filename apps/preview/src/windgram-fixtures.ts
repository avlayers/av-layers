// Windgram fixtures page entry: the gallery loads lazily so this entry chunk stays small.
import './styles/tokens.css';
import './styles/windgram-fixtures.css';

const { mountWindgramFixtures } = await import('@av/windgram/fixtures');
mountWindgramFixtures(document.getElementById('fixtures')!);
