// The Web Worker the config remediation runs in, so two long configurations never freeze the page.
import { errorResult, serve } from '../worker-client';
import { handle } from './remediate-job';

serve(handle, errorResult);
