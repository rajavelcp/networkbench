// The Web Worker the route lookup runs in, as a full Internet table takes a moment to read.
import { errorResult, serve } from '../worker-client';
import { type LookupRequest, type LookupResult, lookupEngine } from './lookup';

serve<LookupRequest, LookupResult>(lookupEngine(), errorResult);
