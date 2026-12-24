// The Web Worker the link config checker runs in, so two long configurations never freeze the page.
import { errorResult, serve } from '../worker-client';
import { handle } from './report';

serve(handle, errorResult);
