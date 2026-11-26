/*
 * calculator.js
 *
 * A tiny, safe arithmetic evaluator. It deliberately avoids eval()/Function()
 * so user input can never execute arbitrary JavaScript inside the Shell.
 *
 * Supported: + - * / % ^ ( ) decimals, unary signs, whitespace and a
 * trailing '='.
 */

function tokenize(expression) {
    const tokens = [];
    let i = 0;

    while (i < expression.length) {
        const char = expression[i];

        if (/\s/.test(char)) {
            i++;
            continue;
        }

        if (/[0-9.]/.test(char)) {
            let number = '';
            let dots = 0;

            while (i < expression.length && /[0-9.]/.test(expression[i])) {
                if (expression[i] === '.') {
                    dots++;
                    if (dots > 1)
                        return null;
                }
                number += expression[i++];
            }

            if (number === '.')
                return null;

            const value = Number.parseFloat(number);
            if (!Number.isFinite(value))
                return null;

            tokens.push({type: 'number', value});
            continue;
        }

        if ('+-*/^%()'.includes(char)) {
            tokens.push({type: 'operator', value: char});
            i++;
            continue;
        }

        return null;
    }

    return tokens;
}

function formatNumber(value) {
    if (Number.isInteger(value))
        return String(value);

    const magnitude = Math.abs(value);
    if (magnitude !== 0 && (magnitude >= 1e15 || magnitude < 1e-6))
        return value.toExponential(4);

    const rounded = Math.round((value + Number.EPSILON) * 1e9) / 1e9;
    return String(Number.parseFloat(rounded.toFixed(9)));
}

/**
 * Evaluate a simple arithmetic expression.
 *
 * @param {string} expression user input
 * @returns {string|null} the formatted result, or null when the input is not
 *   a valid expression
 */
export function evaluate(expression) {
    if (typeof expression !== 'string')
        return null;

    const raw = expression.trim();
    const input = raw.replace(/=+$/, '').trim();
    const trailingEquals = input !== raw;

    // Only treat the input as a calculation if it has at least one number and
    // one operator, or an explicit trailing '='. Plain numbers are left alone.
    if (!/[0-9]/.test(input) ||
        (!/[+\-*/^%()]/.test(input) && !trailingEquals))
        return null;

    const tokens = tokenize(input);
    if (!tokens || tokens.length === 0)
        return null;

    let position = 0;
    const peek = () => tokens[position];
    const take = () => tokens[position++];

    const parseExpression = () => {
        let value = parseTerm();

        while (peek()?.type === 'operator' && '+-'.includes(peek().value)) {
            const operator = take().value;
            const right = parseTerm();
            value = operator === '+' ? value + right : value - right;
        }

        return value;
    };

    const parseTerm = () => {
        let value = parseUnary();

        while (peek()?.type === 'operator' && '*/%'.includes(peek().value)) {
            const operator = take().value;
            const right = parseUnary();

            if ((operator === '/' || operator === '%') && right === 0)
                throw new Error('Division by zero');

            if (operator === '*')
                value *= right;
            else if (operator === '/')
                value /= right;
            else
                value %= right;
        }

        return value;
    };

    const parsePower = () => {
        const value = parsePrimary();

        // Right-associative, and tighter than unary minus: -2^2 means -(2^2).
        if (peek()?.type === 'operator' && peek().value === '^') {
            take();
            return Math.pow(value, parseUnary());
        }

        return value;
    };

    const parseUnary = () => {
        const token = peek();
        if (token?.type === 'operator' && '+-'.includes(token.value)) {
            take();
            const value = parseUnary();
            return token.value === '-' ? -value : value;
        }

        return parsePower();
    };

    const parsePrimary = () => {
        const token = take();
        if (!token)
            throw new Error('Unexpected end of expression');

        if (token.type === 'number')
            return token.value;

        if (token.type === 'operator' && token.value === '(') {
            const value = parseExpression();
            const closing = take();
            if (!closing || closing.type !== 'operator' || closing.value !== ')')
                throw new Error('Missing closing parenthesis');
            return value;
        }

        throw new Error(`Unexpected token: ${token.value}`);
    };

    try {
        const result = parseExpression();

        if (position !== tokens.length || !Number.isFinite(result))
            return null;

        return formatNumber(result);
    } catch (error) {
        return null;
    }
}
