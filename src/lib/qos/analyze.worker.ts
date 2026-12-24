// The Web Worker the QoS policy analyzer runs in, so a large policy never freezes the page.
import { errorResult, serve } from '../worker-client';
import { handle } from './report';

serve(handle, errorResult);
