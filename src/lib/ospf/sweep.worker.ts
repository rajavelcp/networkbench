// The Web Worker the OSPF path and failure explainer's "every single failure" sweep runs in: one
// shortest-path calculation per link and router, which a large area makes slow enough to freeze
// the page.
import { errorResult, serve } from '../worker-client';
import { handleSweep } from './whatif3';

serve(handleSweep, errorResult);
