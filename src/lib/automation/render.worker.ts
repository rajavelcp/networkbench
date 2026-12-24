// The Web Worker the playground renders in, so a slow template never freezes the page and a
// runaway one can be stopped (client.ts). Imports run in order: lockdown first.
import { lockdown } from './lockdown';
import { serve } from '../worker-client';
import { type RenderResult, render } from './render';

lockdown();

// render() reports template and variable problems itself; this is for anything unexpected.
serve(render, (message): RenderResult => ({ ok: false, format: 'yaml', error: { source: 'template', message } }));
