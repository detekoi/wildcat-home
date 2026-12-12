import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../scene-sync-manager.js', () => ({
    getProxyBaseUrl: vi.fn(() => 'https://mock-proxy.example.com')
}));

const carousel = vi.hoisted(() => ({
    themes: [],
    readyCallback: null
}));

vi.mock('../../theme-carousel.js', () => ({
    addTheme: vi.fn((theme) => {
        carousel.themes.unshift(theme);
        return theme;
    }),
    getThemes: vi.fn(() => carousel.themes),
    availableThemes: [],
    currentThemeIndex: 0,
    setCurrentThemeIndex: vi.fn(),
    updateThemeDetails: vi.fn(),
    scrollToThemeCard: vi.fn(),
    onCarouselReady: vi.fn((callback) => { carousel.readyCallback = callback; })
}));

const THEME_DATA = {
    theme_name: 'Cozy Cabin',
    background_color: 'rgba(40, 30, 20, 0.8)',
    border_color: '#aa7744',
    text_color: '#ffffff',
    username_color: '#ffcc88',
    border_radius: 'Subtle',
    box_shadow: 'Soft'
};

const PANEL_HTML = `
    <input type="text" id="theme-prompt">
    <button id="generate-theme-btn">Generate Theme</button>
    <div id="theme-loading-indicator" style="display: none;"><div id="loading-status"></div></div>
    <input type="checkbox" id="generate-bg-image">
    <div id="theme-generation-error" role="alert"></div>
    <div id="generated-theme-result" style="display: none;"><span id="generated-theme-name"></span></div>
`;

function jsonResponse(status, body) {
    return { status, ok: status >= 200 && status < 300, statusText: '', json: async () => body, text: async () => JSON.stringify(body) };
}

const retryResponse = (withThemeData = true) => jsonResponse(202, {
    retry: true,
    message: 'No background image was generated. Retrying...',
    ...(withThemeData ? { themeData: THEME_DATA, includesThemeData: true } : {})
});

const finalResponse = () => jsonResponse(200, { themeData: THEME_DATA, backgroundImage: null });

function sentAttempts() {
    return global.fetch.mock.calls.map(([, options]) => JSON.parse(options.body).attempt);
}

describe('Theme generator (theme-generator.js)', () => {
    let generator;
    let carouselModule;

    beforeEach(async () => {
        vi.resetModules();
        vi.useFakeTimers();
        carousel.themes = [];
        carousel.readyCallback = null;
        document.body.innerHTML = PANEL_HTML;
        global.fetch = vi.fn();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});

        carouselModule = await import('../../theme-carousel.js');
        Object.values(carouselModule).forEach(value => {
            if (vi.isMockFunction(value)) value.mockClear();
        });
        generator = await import('../../theme-generator.js');
    });

    afterEach(() => {
        delete window.addSystemMessage;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('generateThemeApi', () => {
        it('returns a color-only theme when the proxy stops its image retries', async () => {
            global.fetch
                .mockResolvedValueOnce(retryResponse())
                .mockResolvedValueOnce(retryResponse())
                .mockResolvedValueOnce(retryResponse())
                .mockResolvedValueOnce(finalResponse());

            const promise = generator.generateThemeApi({ prompt: 'cabin', generateImage: true });
            await vi.runAllTimersAsync();
            const result = await promise;

            expect(sentAttempts()).toEqual([0, 1, 2, 3]);
            expect(result.themeData.theme_name).toBe('Cozy Cabin');
            expect(result.compressedImage).toBeNull();
        });

        it('does not add a theme to the carousel', async () => {
            global.fetch
                .mockResolvedValueOnce(retryResponse())
                .mockResolvedValueOnce(finalResponse());

            const promise = generator.generateThemeApi({ prompt: 'cabin', generateImage: true });
            await vi.runAllTimersAsync();
            await promise;

            expect(carouselModule.addTheme).not.toHaveBeenCalled();
        });

        it('stops after three failed requests', async () => {
            global.fetch.mockRejectedValue(new Error('network down'));

            const promise = generator.generateThemeApi({ prompt: 'cabin' });
            const assertion = expect(promise).rejects.toThrow('network down');
            await vi.runAllTimersAsync();
            await assertion;

            expect(global.fetch).toHaveBeenCalledTimes(3);
        });

        it('returns the earlier theme data if the final requests fail', async () => {
            global.fetch
                .mockResolvedValueOnce(retryResponse())
                .mockRejectedValue(new Error('network down'));

            const promise = generator.generateThemeApi({ prompt: 'cabin', generateImage: true });
            await vi.runAllTimersAsync();
            const result = await promise;

            expect(global.fetch).toHaveBeenCalledTimes(4);
            expect(result.themeData.theme_name).toBe('Cozy Cabin');
            expect(result.compressedImage).toBeNull();
        });

        it('stops if the proxy asks for a retry after the final attempt', async () => {
            global.fetch.mockResolvedValue(retryResponse(false));

            const promise = generator.generateThemeApi({ prompt: 'cabin' });
            const assertion = expect(promise).rejects.toThrow('did not return a theme');
            await vi.runAllTimersAsync();
            await assertion;

            expect(sentAttempts()).toEqual([0, 1, 2, 3]);
        });
    });

    describe('processAndAddTheme', () => {
        it('does not record the active theme by default (scene creator path)', () => {
            const added = generator.processAndAddTheme(THEME_DATA, null);

            expect(added).not.toBeNull();
            expect(carouselModule.addTheme).toHaveBeenCalledWith(expect.any(Object), { recordActive: false });
        });

        it('uses the preset helpers when the proxy sends no CSS values', () => {
            const added = generator.processAndAddTheme(THEME_DATA, null);

            expect(added.borderRadiusValue).toBe('8px');
            expect(added.boxShadowValue).toContain('rgba');
        });
    });

    describe('Configuration panel', () => {
        const button = () => document.getElementById('generate-theme-btn');
        const promptInput = () => document.getElementById('theme-prompt');
        const errorText = () => document.getElementById('theme-generation-error').textContent;
        const pressEnter = () => promptInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

        beforeEach(() => {
            carousel.readyCallback();
        });

        it('shows an error in the panel if the prompt is empty', () => {
            button().click();

            expect(errorText()).toContain('Enter a game');
            expect(global.fetch).not.toHaveBeenCalled();
        });

        it('adds one theme when the proxy sends theme data with each retry', async () => {
            global.fetch
                .mockResolvedValueOnce(retryResponse())
                .mockResolvedValueOnce(retryResponse())
                .mockResolvedValueOnce(finalResponse());
            promptInput().value = 'cabin';

            button().click();
            await vi.runAllTimersAsync();

            expect(carouselModule.addTheme).toHaveBeenCalledTimes(1);
            expect(carouselModule.addTheme).toHaveBeenCalledWith(expect.any(Object), { recordActive: true });
            expect(document.getElementById('generated-theme-name').textContent).toBe('Cozy Cabin');
            expect(button().disabled).toBe(false);
        });

        it('ignores the Enter key and the button during a generation', async () => {
            global.fetch.mockResolvedValue(finalResponse());
            promptInput().value = 'cabin';

            pressEnter();
            pressEnter();
            button().click();
            await vi.runAllTimersAsync();

            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(carouselModule.addTheme).toHaveBeenCalledTimes(1);
        });

        it('shows the error in the panel and does not use alert() when a generation fails', async () => {
            const alertSpy = vi.fn();
            window.alert = alertSpy;
            window.addSystemMessage = vi.fn();
            global.fetch.mockRejectedValue(new Error('network down'));
            promptInput().value = 'cabin';

            button().click();
            await vi.runAllTimersAsync();

            expect(errorText()).toContain('network down');
            expect(alertSpy).not.toHaveBeenCalled();
            expect(window.addSystemMessage).toHaveBeenCalled();
            expect(button().disabled).toBe(false);
        });

        it('shows an error and not "Done!" if the theme was not added', async () => {
            carouselModule.addTheme.mockImplementationOnce(() => { throw new Error('carousel broke'); });
            global.fetch.mockResolvedValue(finalResponse());
            promptInput().value = 'cabin';

            button().click();
            await vi.runAllTimersAsync();

            expect(errorText()).toContain('was not added');
            expect(document.getElementById('loading-status').textContent).not.toBe('Done!');
            expect(document.getElementById('generated-theme-result').style.display).toBe('none');
        });
    });
});
