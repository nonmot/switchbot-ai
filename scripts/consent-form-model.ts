// Policy-derived model of this consent form, not a native browser implementation.
// Only the two policies used by the Worker and same-origin form actions are modeled.
// https://fetch.spec.whatwg.org/#append-a-request-origin-header
export function modelConsentForm(
  documentUrl: URL,
  referrerPolicy: string | null,
  html: string,
) {
  const action = /<form method="post" action="([^"]+)"/.exec(html)?.[1];
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  if (!action || !handle) throw new Error('Expected the consent POST form');
  const actionUrl = new URL(action, documentUrl);
  if (actionUrl.origin !== documentUrl.origin)
    throw new Error('Only same-origin consent forms are modeled');
  if (referrerPolicy !== 'no-referrer' && referrerPolicy !== 'same-origin')
    throw new Error('Unsupported consent document referrer policy');
  return {
    actionUrl,
    handle,
    origin: referrerPolicy === 'no-referrer' ? 'null' : documentUrl.origin,
  };
}
