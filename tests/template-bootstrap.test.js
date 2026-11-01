import { describe, expect, jest, test } from '@jest/globals';

const compile = jest.fn(content => data => content.replace('{{value}}', data.value));
const sanitize = jest.fn(content => `sanitized:${content}`);
const applyLocale = jest.fn(content => `localized:${content}`);
jest.unstable_mockModule('../public/lib.js', () => ({ Handlebars: { compile }, DOMPurify: { sanitize } }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ applyLocale }));
const { primeTemplateCache, renderTemplateAsync, takePreloadedTemplate } = await import('../public/scripts/templates.js');

describe('bootstrap templates', () => {
    test('relative and root-relative extension paths share a template without bypassing sanitization/localization', async () => {
        primeTemplateCache({ '/scripts/extensions/fixture/settings.html': '<div>{{value}}</div>' });
        expect(await renderTemplateAsync('scripts/extensions/fixture/settings.html', { value: 'first' }, true, true, true))
            .toBe('localized:sanitized:<div>first</div>');
        expect(await renderTemplateAsync('/scripts/extensions/fixture/settings.html', { value: 'second' }, true, true, true))
            .toBe('localized:sanitized:<div>second</div>');
        expect(compile).toHaveBeenCalledTimes(1);
        expect(sanitize).toHaveBeenCalledTimes(2);
        expect(applyLocale).toHaveBeenCalledTimes(2);
    });

    test('raw Quick Reply template is consumed once; third-party HTML is never seeded', () => {
        primeTemplateCache({ '/scripts/extensions/quick-reply/html/settings.html': '<div>QR</div>', '/scripts/extensions/third-party/private/settings.html': 'ignore' });
        expect(takePreloadedTemplate('/scripts/extensions/quick-reply/html/settings.html')).toBe('<div>QR</div>');
        expect(takePreloadedTemplate('/scripts/extensions/quick-reply/html/settings.html')).toBeUndefined();
        expect(takePreloadedTemplate('/scripts/extensions/third-party/private/settings.html')).toBeUndefined();
    });
});
