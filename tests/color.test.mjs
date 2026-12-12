// Reading the SillyTavern theme's text colour to pick a light or dark panel.
import assert from 'node:assert/strict';
import { parseColor, textIsLight } from '../lib/color.js';

assert.deepEqual(parseColor('#fff'), [255, 255, 255]);
assert.deepEqual(parseColor(' #1C1F2E '), [28, 31, 46]);
assert.deepEqual(parseColor('#11223380'), [17, 34, 51]);
assert.deepEqual(parseColor('rgb(220, 220, 210)'), [220, 220, 210]);
assert.deepEqual(parseColor('rgba(10,20,30,0.9)'), [10, 20, 30]);
assert.deepEqual(parseColor('rgb(10 20 30 / 50%)'), [10, 20, 30]);
assert.equal(parseColor('red'), null);
assert.equal(parseColor(''), null);
assert.equal(parseColor('#12'), null);

assert.equal(textIsLight('rgb(220, 220, 210)'), true);   // SillyTavern's default dark theme
assert.equal(textIsLight('#1C1F2E'), false);             // a light theme
assert.equal(textIsLight('rgba(0, 0, 0, 1)'), false);
assert.equal(textIsLight(''), true);                     // unknown: assume the default dark theme
console.log('color ok');
