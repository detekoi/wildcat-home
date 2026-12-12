import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as themeCarousel from '../../theme-carousel.js';
vi.mock('../../theme-carousel.js', () => ({
    mount: vi.fn().mockReturnValue({
        destroy: vi.fn(),
        refresh: vi.fn(),
        selectByValue: vi.fn(),
        highlightByValue: vi.fn()
    }),
    getAvailableThemes: () => [
        { name: 'Dark', value: 'dark' },
        { name: 'Light', value: 'light' }
    ],
    getAvailableFonts: () => [
        { name: 'Arial', value: 'Arial' }
    ],
    // Imported by creator-theme-controller for the "save settings as preset" path.
    // Vitest throws on access to any export the factory omits, so these must be
    // declared even when a given test never exercises that path.
    addThemeToCarousel: vi.fn((theme) => theme),
    updateThemeDetails: vi.fn(),
    // Called by theme-generator.js when the module loads.
    onCarouselReady: vi.fn(),
    recordActiveTheme: vi.fn(),
    availableFonts: [],
    availableThemes: [],
    currentThemeIndex: 0
}));
import { CreatorFormRenderer } from '../creator-form-renderer.js';
import { ConfigManager } from '../config-manager.js';

describe('CreatorFormRenderer - Range Slider Live Drag Updates', () => {
    let formRenderer;
    let configManager;
    let container;
    let previewIframe;
    let postMessageSpy;

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="formContainer"></div>
            <iframe id="previewIframe"></iframe>
            <div id="fontPickerMount"></div>
        `;

        container = document.getElementById('formContainer');
        previewIframe = document.getElementById('previewIframe');
        
        postMessageSpy = vi.fn();
        if (previewIframe.contentWindow) {
            previewIframe.contentWindow.postMessage = postMessageSpy;
        } else {
            Object.defineProperty(previewIframe, 'contentWindow', {
                value: { postMessage: postMessageSpy },
                writable: true,
                configurable: true
            });
        }

        configManager = new ConfigManager();
        formRenderer = new CreatorFormRenderer({
            configManager: configManager,
            previewIframe: previewIframe
        });
    });

    it('updates range slider display value and triggers live preview on input event during dragging', () => {
        formRenderer.renderSchemaForm(container);
        formRenderer.setupFormLivePreview();

        const rangeInput = document.getElementById('schema-input-fontSize');
        const valDisplay = document.getElementById('schema-val-fontSize');

        expect(rangeInput).not.toBeNull();
        expect(valDisplay).not.toBeNull();

        // Change range value and dispatch 'input' event (simulates dragging slider thumb)
        rangeInput.value = '24';
        rangeInput.dispatchEvent(new Event('input', { bubbles: true }));

        expect(valDisplay.textContent).toBe('24');
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'PREVIEW_CONFIG_UPDATE',
                config: expect.objectContaining({
                    fontSize: 24
                })
            }),
            window.location.origin
        );
    });

    it('updates scaled range slider display percentage on input event during dragging', () => {
        formRenderer.renderSchemaForm(container);
        formRenderer.setupFormLivePreview();

        const rangeInput = document.getElementById('schema-input-bgColorOpacity');
        const valDisplay = document.getElementById('schema-val-bgColorOpacity');

        expect(rangeInput).not.toBeNull();
        expect(valDisplay).not.toBeNull();

        rangeInput.value = '0.5';
        rangeInput.dispatchEvent(new Event('input', { bubbles: true }));

        expect(valDisplay.textContent).toBe('50%');
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'PREVIEW_CONFIG_UPDATE',
                config: expect.objectContaining({
                    bgColorOpacity: 0.5
                })
            }),
            window.location.origin
        );
    });

    it('also responds to change event when slider drag is released', () => {
        formRenderer.renderSchemaForm(container);
        formRenderer.setupFormLivePreview();

        const rangeInput = document.getElementById('schema-input-fontSize');
        const valDisplay = document.getElementById('schema-val-fontSize');

        rangeInput.value = '30';
        rangeInput.dispatchEvent(new Event('change', { bubbles: true }));

        expect(valDisplay.textContent).toBe('30');
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'PREVIEW_CONFIG_UPDATE',
                config: expect.objectContaining({
                    fontSize: 30
                })
            }),
            window.location.origin
        );
    });
});

// theme-carousel.js is owned by a concurrent agent, so these tests stub the
// themeCarousel.mount({ onApply, showDelete }) -> { destroy, refresh, selectByValue }
// contract rather than depending on the real implementation.
describe('CreatorFormRenderer - Theme Carousel Control', () => {
    let formRenderer;
    let configManager;
    let container;
    let previewIframe;
    let postMessageSpy;
    
    let capturedOnApply;
    beforeEach(() => { themeCarousel.mount.mockClear(); });
    let carouselController;

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="formContainer"></div>
            <iframe id="previewIframe"></iframe>
            <div id="fontPickerMount"></div>
        `;

        container = document.getElementById('formContainer');
        previewIframe = document.getElementById('previewIframe');

        postMessageSpy = vi.fn();
        Object.defineProperty(previewIframe, 'contentWindow', {
            value: { postMessage: postMessageSpy },
            writable: true,
            configurable: true
        });

        capturedOnApply = null;
        carouselController = {
            destroy: vi.fn(),
            refresh: vi.fn(),
            selectByValue: vi.fn(),
            highlightByValue: vi.fn()
        };
        themeCarousel.mount.mockImplementation((mountEl, opts) => {
            capturedOnApply = opts.onApply;
            return carouselController;
        });
        

        configManager = new ConfigManager();
        formRenderer = new CreatorFormRenderer({
            configManager,
            previewIframe
        });
    });

    afterEach(() => {
        delete window.themeCarousel;
    });

    it('renders an empty mount point and hands it to themeCarousel.mount()', () => {
        formRenderer.renderSchemaForm(container);

        const mountDiv = document.getElementById('schema-themecarousel-theme');
        expect(mountDiv).not.toBeNull();
        expect(mountDiv.children.length).toBe(0);

        expect(themeCarousel.mount).toHaveBeenCalledTimes(1);
        expect(themeCarousel.mount.mock.calls[0][0]).toBe(mountDiv);
        expect(typeof capturedOnApply).toBe('function');

        // No plain <select> is rendered for the theme control anymore.
        const themeValueHolder = document.getElementById('schema-input-theme');
        expect(themeValueHolder).not.toBeNull();
        expect(themeValueHolder.tagName).toBe('INPUT');
        expect(themeValueHolder.type).toBe('hidden');
        expect(document.querySelector('select#schema-input-theme')).toBeNull();
    });

    it('still renders the rest of the form when themeCarousel.mount throws', () => {
        themeCarousel.mount.mockImplementationOnce(() => { throw new Error('mount unavailable'); });
        formRenderer.renderSchemaForm(container);

        expect(document.getElementById('schema-themecarousel-theme')).not.toBeNull();
        expect(document.getElementById('schema-input-bgColor')).not.toBeNull();
    });

    it('onApply(theme) writes theme colors into the form via updateColorControl and updates the theme value', () => {
        formRenderer.renderSchemaForm(container);
        expect(typeof capturedOnApply).toBe('function');

        capturedOnApply({
            value: 'pink-theme',
            name: 'Pink',
            bgColor: '#ff00aa',
            borderColor: '#ff11bb',
            textColor: '#ffffff',
            usernameColor: '#123456',
            timestampColor: '#abcdef',
            pronounBadgeColor: '#654321',
            backgroundImage: 'data:image/png;base64,abc'
        });

        expect(document.getElementById('schema-input-bgColor').value.toLowerCase()).toBe('#ff00aa');
        expect(document.getElementById('schema-hex-bgColor').value).toBe('#FF00AA');
        expect(document.getElementById('schema-input-borderColor').value.toLowerCase()).toBe('#ff11bb');
        expect(document.getElementById('schema-input-textColor').value.toLowerCase()).toBe('#ffffff');
        expect(document.getElementById('schema-input-usernameColor').value.toLowerCase()).toBe('#123456');
        expect(document.getElementById('schema-input-timestampColor').value.toLowerCase()).toBe('#abcdef');
        expect(document.getElementById('schema-input-pronounBadgeColor').value.toLowerCase()).toBe('#654321');
        expect(document.getElementById('schema-input-theme').value).toBe('pink-theme');
        expect(formRenderer.bgImageHandler.currentBgImage).toBe('data:image/png;base64,abc');

        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'PREVIEW_CONFIG_UPDATE',
                config: expect.objectContaining({
                    theme: 'pink-theme',
                    bgColor: '#ff00aa'
                })
            }),
            window.location.origin
        );
    });

    it('populateForm() syncs the carousel selection via highlightByValue()', () => {
        formRenderer.renderSchemaForm(container);

        formRenderer.populateForm({
            id: 'scene-1',
            name: 'Test Scene',
            config: { theme: 'cyberpunk-theme' }
        }, {});

        expect(carouselController.highlightByValue).toHaveBeenCalledWith('cyberpunk-theme');
        expect(document.getElementById('schema-input-theme').value).toBe('cyberpunk-theme');
    });

    it('correctly handles transparent border color in applyThemeToForm and readFormConfig', () => {
        formRenderer.renderSchemaForm(container);
        expect(typeof capturedOnApply).toBe('function');

        capturedOnApply({
            value: 'transparent-theme',
            name: 'Transparent Dark',
            bgColor: 'rgba(0, 0, 0, 0)',
            bgColorOpacity: 0,
            borderColor: 'transparent',
            textColor: '#efeff1',
            usernameColor: '#00ffea'
        });

        expect(document.getElementById('schema-hex-borderColor').value).toBe('TRANSPARENT');
        
        const readConfig = formRenderer.readFormConfig();
        expect(readConfig.borderColor).toBe('transparent');

        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'PREVIEW_CONFIG_UPDATE',
                config: expect.objectContaining({
                    theme: 'transparent-theme',
                    borderColor: 'transparent'
                })
            }),
            window.location.origin
        );
    });

    it('validates hex string lengths in readFormConfig and rejects malformed hexes', () => {
        formRenderer.renderSchemaForm(container);
        const hexInput = document.getElementById('schema-hex-borderColor');
        const swatchInput = document.getElementById('schema-input-borderColor');
        swatchInput.value = '#9147ff';

        // Malformed 5-character hex should fall back to swatch value
        hexInput.value = '12345';
        expect(formRenderer.readFormConfig().borderColor).toBe('#9147ff');

        // Malformed 7-character hex (# + 6 digits is 7 chars total; 7 digits without # is invalid)
        hexInput.value = '1234567';
        expect(formRenderer.readFormConfig().borderColor).toBe('#9147ff');

        // Valid 6-character hex without #
        hexInput.value = '00ffea';
        expect(formRenderer.readFormConfig().borderColor).toBe('#00ffea');

        // Valid 8-character hex with #
        hexInput.value = '#00ffea80';
        expect(formRenderer.readFormConfig().borderColor).toBe('#00ffea80');
    });

    it('renders directional options (from-bottom, from-top, from-left, from-right) for popup animation direction', () => {
        formRenderer.renderSchemaForm(container);
        const dirSelect = document.getElementById('schema-popup-direction');
        expect(dirSelect).not.toBeNull();

        const options = Array.from(dirSelect.options).map(opt => ({ value: opt.value, label: opt.textContent.trim() }));
        expect(options).toEqual([
            { value: 'from-bottom', label: 'From bottom' },
            { value: 'from-top', label: 'From top' },
            { value: 'from-left', label: 'From left' },
            { value: 'from-right', label: 'From right' }
        ]);
    });
});


describe('CreatorFormRenderer - Background Image Upload', () => {
    let formRenderer;
    let configManager;
    let container;
    let previewIframe;
    let postMessageSpy;

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="formContainer"></div>
            <iframe id="previewIframe"></iframe>
            <div id="fontPickerMount"></div>
        `;

        container = document.getElementById('formContainer');
        previewIframe = document.getElementById('previewIframe');

        postMessageSpy = vi.fn();
        Object.defineProperty(previewIframe, 'contentWindow', {
            value: { postMessage: postMessageSpy },
            writable: true,
            configurable: true
        });

        configManager = new ConfigManager();
        formRenderer = new CreatorFormRenderer({
            configManager: configManager,
            previewIframe: previewIframe
        });
    });

    it('renders the upload controls alongside the Background Color swatch', () => {
        formRenderer.renderSchemaForm(container);

        // Regression: bgColor uses the 'color' control, whose branch returns early.
        // The upload box has to be appended from inside that branch or it never renders.
        expect(document.getElementById('schema-input-bgColor')).not.toBeNull();
        expect(document.getElementById('creatorBgFile')).not.toBeNull();
        expect(document.getElementById('creatorBgClear')).not.toBeNull();
        expect(document.getElementById('creatorBgPreview').textContent).toBe('No background image set');
    });

    it('readFormConfig() emits bgImage as a data URL so the proxy can upload it to GCS', () => {
        formRenderer.renderSchemaForm(container);
        formRenderer.bgImageHandler.currentBgImage = 'data:image/jpeg;base64,AAAA';

        expect(formRenderer.readFormConfig().bgImage).toBe('data:image/jpeg;base64,AAAA');
    });

    it('Clear Image writes bgImage: null instead of omitting the key', () => {
        formRenderer.renderSchemaForm(container);
        formRenderer.bgImageHandler.currentBgImage = 'data:image/jpeg;base64,AAAA';

        document.getElementById('creatorBgClear').dispatchEvent(new Event('click', { bubbles: true }));

        const config = formRenderer.readFormConfig();
        // Omitting the key left the old image in the saved instance and on the server.
        expect('bgImage' in config).toBe(true);
        expect(config.bgImage).toBeNull();
        expect(document.getElementById('creatorBgPreview').textContent).toBe('No background image set');
    });

    it('carries the uploaded background image into a saved preset', async () => {
        // The whole point of saving a preset from the creator: a look built around a
        // specific uploaded image has to survive as one unit.
        const { buildThemeFromConfig } = await import('../theme-preset-builder.js');

        formRenderer.renderSchemaForm(container);
        formRenderer.bgImageHandler.currentBgImage = 'data:image/jpeg;base64,AAAA';

        const theme = buildThemeFromConfig(formRenderer.readFormConfig(), { name: 'With Image' });

        expect(theme.backgroundImage).toBe('data:image/jpeg;base64,AAAA');
        expect(theme.isUserPreset).toBe(true);
    });
});

describe('CreatorFormRenderer - Save Preset control', () => {
    let formRenderer;
    let container;

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="formContainer"></div>
            <iframe id="previewIframe"></iframe>
            <div id="fontPickerMount"></div>
        `;
        container = document.getElementById('formContainer');

        const previewIframe = document.getElementById('previewIframe');
        Object.defineProperty(previewIframe, 'contentWindow', {
            value: { postMessage: vi.fn() }, writable: true, configurable: true
        });

        formRenderer = new CreatorFormRenderer({
            configManager: new ConfigManager(),
            previewIframe
        });
    });

    it('renders the save-preset button beside the theme carousel', () => {
        formRenderer.renderSchemaForm(container);

        expect(document.getElementById('creatorSavePresetBtn')).not.toBeNull();
        expect(document.getElementById('creatorPresetStatus')).not.toBeNull();
    });

    it('does not save when the name prompt is cancelled', async () => {
        const modal = await import('../theme-name-modal.js');
        const carousel = await import('../../theme-carousel.js');
        vi.spyOn(modal, 'promptForThemeName').mockResolvedValue(null);
        carousel.addThemeToCarousel.mockClear();

        formRenderer.renderSchemaForm(container);
        await formRenderer.themeController.saveCurrentSettingsAsPreset();

        expect(carousel.addThemeToCarousel).not.toHaveBeenCalled();
    });

    it('adds a badged preset to the carousel when a name is given', async () => {
        const modal = await import('../theme-name-modal.js');
        const carousel = await import('../../theme-carousel.js');
        vi.spyOn(modal, 'promptForThemeName').mockResolvedValue('Cozy Night');
        carousel.addThemeToCarousel.mockClear();

        formRenderer.renderSchemaForm(container);
        await formRenderer.themeController.saveCurrentSettingsAsPreset();

        expect(carousel.addThemeToCarousel).toHaveBeenCalledTimes(1);
        const theme = carousel.addThemeToCarousel.mock.calls[0][0];
        expect(theme.name).toBe('Cozy Night');
        expect(theme.isUserPreset).toBe(true);
        expect(document.getElementById('schema-input-theme').value).toBe(theme.value);
    });

    it('populates and reads creatorAltStreamChannel as lastAltStreamChannel when includeChannel is true', () => {
        document.body.innerHTML += `
            <input type="text" id="creatorTwitchChannel">
            <input type="text" id="creatorYoutubeTarget">
            <input type="text" id="creatorAltStreamChannel">
        `;
        const domRefs = {
            creatorTwitchChannel: document.getElementById('creatorTwitchChannel'),
            creatorYoutubeTarget: document.getElementById('creatorYoutubeTarget'),
            creatorAltStreamChannel: document.getElementById('creatorAltStreamChannel')
        };

        formRenderer.renderSchemaForm(container);
        formRenderer.populateForm({
            id: 'scene-as',
            name: 'AltStream Scene',
            config: { lastAltStreamChannel: 'kyllier' }
        }, domRefs);

        expect(domRefs.creatorAltStreamChannel.value).toBe('kyllier');

        domRefs.creatorAltStreamChannel.value = 'parfaitfair';
        const read = formRenderer.readFormConfig({}, domRefs, { includeChannel: true });
        expect(read.lastAltStreamChannel).toBe('parfaitfair');

        domRefs.creatorAltStreamChannel.value = '';
        const cleared = formRenderer.readFormConfig({ lastAltStreamChannel: 'parfaitfair' }, domRefs, { includeChannel: true });
        expect(cleared.lastAltStreamChannel).toBe('');
    });
});
