import { createProxy } from '../_lib/proxy.js';

// Owns every /api/* request, so unknown paths end as JSON instead of index.html.
export const onRequest = createProxy();
