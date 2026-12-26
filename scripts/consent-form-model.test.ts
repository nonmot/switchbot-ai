import { expect, it } from 'vitest';
import { modelConsentForm } from './consent-form-model.js';

const documentUrl = new URL('https://issuer.invalid/authorize?fixture=query');
const html =
  '<form method="post" action="/authorize"><input name="handle" value="fixture-handle"></form>';

it.each([
  ['no-referrer', 'null'],
  ['same-origin', documentUrl.origin],
])('models %s consent form Origin as %s', (policy, origin) => {
  expect(modelConsentForm(documentUrl, policy, html)).toEqual({
    actionUrl: new URL('/authorize', documentUrl),
    handle: 'fixture-handle',
    origin,
  });
});

it.each([null, '', 'unsafe-url'])('rejects unmodeled policy %s', (policy) => {
  expect(() => modelConsentForm(documentUrl, policy, html)).toThrow(
    'Unsupported',
  );
});

it('rejects forms outside the narrow consent model', () => {
  expect(() => modelConsentForm(documentUrl, 'same-origin', '')).toThrow(
    'Expected',
  );
  expect(() =>
    modelConsentForm(
      documentUrl,
      'same-origin',
      html.replace('/authorize', 'https://foreign.invalid/authorize'),
    ),
  ).toThrow('Only same-origin');
});
