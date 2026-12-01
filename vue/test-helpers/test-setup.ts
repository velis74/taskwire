import { afterEach } from 'vitest';

import { checkVueWarnings, recordVueWarnings } from './vue-warnings';

// a Vue warning fails the test that emits it, unless the test allows it with expectVueWarning; registered before the
// specs' own afterEach hooks, so it runs after them (hooks run in reverse order) and sees the warnings of unmounting
recordVueWarnings();
afterEach(checkVueWarnings);
