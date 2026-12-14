// Marks dist/cjs as CommonJS so Node loads the require() build correctly
// even though the package root is "type": "module".
import { writeFileSync } from 'node:fs';

writeFileSync('dist/cjs/package.json', JSON.stringify({ type: 'commonjs' }, null, 2) + '\n');
