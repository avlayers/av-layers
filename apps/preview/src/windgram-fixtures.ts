import './styles/index.css';
import './styles/windgram-fixtures.css';

// Non-blocking dynamic import keeps this auxiliary entry synchronous and immune to chunk-merge TLA deadlocks.
const host = document.getElementById('fixtures');
if (host) {
  void import('@av/windgram/fixtures')
    .then(({ mountWindgramFixtures }) => { mountWindgramFixtures(host); })
    .catch(() => { host.textContent = "Couldn't load examples: reload to try again"; });
}
