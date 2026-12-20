import { AIRSPACE_TAG } from './airspace-release';

/** Source row shared by map and launch settings. */
export function AirspaceCredit() {
  if (!AIRSPACE_TAG) return null;
  const date = /^airspace-(\d{4}-\d{2}-\d{2})-\d+$/.exec(AIRSPACE_TAG)?.[1];
  return <>
    <dt>Airspace</dt>
    <dd>
      <a href="https://www.openaip.net/" target="_blank" rel="noopener noreferrer">openAIP</a> (CC BY-NC 4.0)
      {date && <>, <time>{date}</time></>}
    </dd>
  </>;
}
