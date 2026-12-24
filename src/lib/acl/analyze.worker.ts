// The Web Worker the ACL analyzer runs in, so a long access list never freezes the page. It
// reads the configuration and analyzes every list it finds, or works out a cleaned-up copy of
// one list.
import { errorResult, serve } from '../worker-client';
import { handle } from './report';

serve(handle, errorResult);
