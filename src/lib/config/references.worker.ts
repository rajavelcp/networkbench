// The Web Worker the config reference audit runs in, so a long configuration never freezes the
// page.
import { errorResult, serve } from '../worker-client';
import { handle } from './report';

serve(handle, errorResult);
