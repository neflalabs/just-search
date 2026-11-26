import assert from 'node:assert/strict';
import test from 'node:test';

import {evaluate} from '../calculator.js';

test('calculator evaluates supported expressions', () => {
    const cases = [
        ['(12+8)*3', '60'],
        ['2^3^2', '512'],
        ['-2^2', '-4'],
        ['2^-2', '0.25'],
        ['(-2)^2', '4'],
        ['2=', '2'],
        ['2+2=', '4'],
        ['1/0', null],
        ['3%0', null],
        ['1.2.3', null],
        ['abc', null],
        ['2', null],
    ];

    for (const [input, expected] of cases)
        assert.equal(evaluate(input), expected, input);
});
