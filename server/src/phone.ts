/** International digits without "+", or null when the value is not one valid phone number. */
export function normalizePhone(value: unknown, countryCode = process.env.DEFAULT_COUNTRY_CODE || '91'): string | null {
    const input = String(value ?? '').trim();
    if (!/^[+\d\s().-]+$/.test(input)) return null;
    let digits = input.replace(/\D/g, '');
    if (input.startsWith('00')) digits = digits.slice(2);
    else if (!input.startsWith('+')) {
        if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
        if (digits.length === 10) digits = countryCode + digits;
    }
    return /^[1-9]\d{9,14}$/.test(digits) ? digits : null;
}
