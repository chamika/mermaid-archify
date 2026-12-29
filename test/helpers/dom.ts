import { repairDom } from '../../src/node/happyDom';

// The test environment is happy-dom, with the same gaps the headless renderer repairs.
if (typeof window !== 'undefined') repairDom(window as unknown as Parameters<typeof repairDom>[0]);
