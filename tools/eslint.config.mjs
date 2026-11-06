// Bugs only, no style: this is what a broken extension looks like before it reaches GNOME Shell.
import {createRequire} from 'node:module';
const require = createRequire(`${process.env.BAPIRLO_DEV}/`);
const globals = require('globals');

export default [{
    // eval snippets sent to the test shell: bare code, not modules
    ignores: ['round*/test/helpers.js'],
},
{
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        globals: {
            ...globals.es2024,
            global: 'readonly', log: 'readonly', logError: 'readonly', print: 'readonly', printerr: 'readonly',
            imports: 'readonly', console: 'readonly', TextDecoder: 'readonly', TextEncoder: 'readonly',
            setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
            _: 'readonly', ngettext: 'readonly', C_: 'readonly', pkg: 'readonly',
        },
    },
    rules: {
        'no-undef': 'error', 'no-dupe-keys': 'error', 'no-dupe-args': 'error', 'no-dupe-class-members': 'error',
        'no-const-assign': 'error', 'no-class-assign': 'error', 'no-func-assign': 'error', 'no-import-assign': 'error',
        'no-redeclare': 'error', 'no-unreachable': 'error', 'no-self-assign': 'error', 'no-unsafe-finally': 'error',
        'getter-return': 'error', 'use-isnan': 'error', 'valid-typeof': 'error', 'no-duplicate-case': 'error',
        'no-this-before-super': 'error', 'constructor-super': 'error', 'no-unsafe-negation': 'error',
        'no-async-promise-executor': 'error', 'require-yield': 'error',
    },
},
{
    // pages and browser add-ons, not GNOME Shell: they run with a browser's globals
    files: ['greeter/**', 'apps/**', 'studio/*.js', 'writer/**', 'build/**', 'whats-new/**'],
    languageOptions: {
        sourceType: 'script',
        globals: {...globals.browser, $: 'readonly', lightdm: 'readonly', user_pref: 'readonly', chrome: 'readonly',
            greeter_config: 'readonly', theme_utils: 'readonly', Chart: 'readonly'},
    },
},
{
    // the greeter's scripts share one page: their cross-file names aren't undefined
    files: ['greeter/**'],
    rules: {'no-undef': 'off', 'no-redeclare': 'off'},
},
{
    files: ['**/*.mjs'],
    languageOptions: {globals: {...globals.node}},
}];
