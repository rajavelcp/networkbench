// The Web Worker the config sanitizer runs in. It is served with a policy that allows no network
// access at all (public/_headers), so what is pasted cannot leave it but to the page.
import { errorResult, serve } from '../worker-client';
import { type SanitizeRequest, type SanitizeResult, Sanitizer, handleWith } from './sanitize';

const sanitizer = new Sanitizer();
serve<SanitizeRequest, SanitizeResult>((request) => handleWith(sanitizer, request), errorResult);
