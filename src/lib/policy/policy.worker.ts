// The Web Worker the route policy simulator runs in, so a long configuration or a costly AS-path
// expression never freezes the page. It reads the configuration and runs each route through the
// chosen route-map.
import { errorResult, serve } from '../worker-client';
import { handle } from './report';

serve(handle, errorResult);
