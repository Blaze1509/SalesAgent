import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
export default [
  { ignores: ['dist/**', 'build-api/**', 'data/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
];
