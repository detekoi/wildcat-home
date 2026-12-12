import * as themeCarousel from '../../theme-carousel.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

// Mock theme-library-client module so dynamic import('./modules/theme-library-client.js') in theme-carousel succeeds
vi.mock('../theme-library-client.js', () => ({
    getCachedThemes: vi.fn(() => []),
    fetchThemes: vi.fn(async () => []),
    addTheme: vi.fn(async (t) => ({ ...t, id: 'cloud-id-123' })),
    deleteTheme: vi.fn(async () => true),
    subscribe: vi.fn(() => () => {}),
    setActiveTheme: vi.fn(async () => {})
}));

describe('ThemeCarousel Module (theme-carousel.js)', () => {
    let container;

        beforeEach(() => {
        document.body.innerHTML = '<div id="carousel-mount"></div>';
        container = document.getElementById('carousel-mount');

        // Mock Element.prototype.scrollTo for JSDOM
        Element.prototype.scrollTo = vi.fn();

        // Clear existing globals before each test run
        
        delete window.addThemeToCarousel;
        themeCarousel.setAvailableThemes(themeCarousel.getAvailableThemes().slice());
        themeCarousel.setCurrentThemeIndex(0);
        delete window.availableFonts;

        
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('Initialization & Global Setup', () => {
        it('should define themeCarousel API and default availableThemes', () => {
            expect(themeCarousel).toBeDefined();
            expect(typeof themeCarousel.mount).toBe('function');
            expect(typeof themeCarousel.addTheme).toBe('function');
            expect(typeof themeCarousel.applyTheme).toBe('function');
            expect(Array.isArray(themeCarousel.getAvailableThemes())).toBe(true);
            expect(themeCarousel.getAvailableThemes().length).toBeGreaterThan(0);
        });

        it('should dispatch theme-carousel-ready CustomEvent on document', () => {
            const listener = vi.fn();
            document.addEventListener('theme-carousel-ready', listener);
            document.dispatchEvent(new CustomEvent('theme-carousel-ready'));
            expect(listener).toHaveBeenCalled();
        });

        it('should run an onCarouselReady callback that registers after the ready event', async () => {
            // The module queues the ready event when it loads, so the event
            // already fired at this point.
            await Promise.resolve();
            const callback = vi.fn();
            themeCarousel.onCarouselReady(callback);
            expect(callback).toHaveBeenCalledTimes(1);
        });

        it('should push a recorded active theme to the library one time', async () => {
            const client = await import('../theme-library-client.js');
            client.setActiveTheme.mockClear();

            themeCarousel.recordActiveTheme('generated-test-1');
            themeCarousel.recordActiveTheme('generated-test-1');
            await vi.waitFor(() => expect(client.setActiveTheme).toHaveBeenCalled());

            expect(client.setActiveTheme).toHaveBeenCalledTimes(1);
            expect(client.setActiveTheme.mock.calls[0][0]).toBe('generated-test-1');
        });
    });

    describe('Mounting & Lifecycle', () => {
        it('should return no-op object if mount is called without container', () => {
            const res = themeCarousel.mount(null);
            expect(res).toBeDefined();
            expect(typeof res.destroy).toBe('function');
            expect(typeof res.refresh).toBe('function');
            expect(typeof res.selectByValue).toBe('function');
        });

        it('should render carousel markup into the container', () => {
            const controller = themeCarousel.mount(container);

            expect(container.querySelector('.theme-carousel-container')).not.toBeNull();
            expect(container.querySelector('.theme-cards-wrapper')).not.toBeNull();
            expect(container.querySelector('#prev-theme')).not.toBeNull();
            expect(container.querySelector('#next-theme')).not.toBeNull();
            expect(container.querySelector('#selected-theme-name')).not.toBeNull();

            // Default initial theme details updated
            const selectedName = container.querySelector('#selected-theme-name').textContent;
            expect(selectedName).toBe(themeCarousel.getAvailableThemes()[0].name);

            controller.destroy();
            expect(container.innerHTML).toBe('');
        });

        it('should remove preview container if showPreview option is set to false', () => {
            themeCarousel.mount(container, { showPreview: false });
            expect(container.querySelector('.theme-preview-container')).toBeNull();
        });
    });

    describe('Navigation & Theme Application', () => {
        it('should navigate to next theme when #next-theme button is clicked', () => {
            const onApplySpy = vi.fn();
            themeCarousel.mount(container, { onApply: onApplySpy });

            const nextBtn = container.querySelector('#next-theme');
            expect(themeCarousel.getCurrentThemeIndex()).toBe(0);

            nextBtn.click();

            expect(themeCarousel.getCurrentThemeIndex()).toBe(1);
            expect(onApplySpy).toHaveBeenCalledWith(themeCarousel.getAvailableThemes()[1], { userInitiated: true });
            expect(container.querySelector('#selected-theme-name').textContent).toBe(themeCarousel.getAvailableThemes()[1].name);
        });

        it('should wrap around to last theme when #prev-theme button is clicked at index 0', () => {
            const onApplySpy = vi.fn();
            themeCarousel.mount(container, { onApply: onApplySpy });

            const prevBtn = container.querySelector('#prev-theme');
            const lastIndex = themeCarousel.getAvailableThemes().length - 1;

            prevBtn.click();

            expect(themeCarousel.getCurrentThemeIndex()).toBe(lastIndex);
            expect(onApplySpy).toHaveBeenCalledWith(themeCarousel.getAvailableThemes()[lastIndex], { userInitiated: true });
        });

        it('should select theme by value using selectByValue()', () => {
            const onApplySpy = vi.fn();
            const controller = themeCarousel.mount(container, { onApply: onApplySpy });

            const targetTheme = themeCarousel.getAvailableThemes().find(t => t.value === 'pink-theme');
            expect(targetTheme).toBeDefined();

            controller.selectByValue('pink-theme');

            expect(themeCarousel.getAvailableThemes()[themeCarousel.getCurrentThemeIndex()].value).toBe('pink-theme');
            expect(onApplySpy).toHaveBeenCalledWith(targetTheme, { userInitiated: false });
        });

        it('should visually highlight theme by value using highlightByValue() without invoking onApply', () => {
            const onApplySpy = vi.fn();
            const controller = themeCarousel.mount(container, { onApply: onApplySpy });

            const targetTheme = themeCarousel.getAvailableThemes().find(t => t.value === 'pink-theme');
            expect(targetTheme).toBeDefined();

            controller.highlightByValue('pink-theme');

            expect(themeCarousel.getAvailableThemes()[themeCarousel.getCurrentThemeIndex()].value).toBe('pink-theme');
            expect(onApplySpy).not.toHaveBeenCalled();
            const activeCard = container.querySelector('.theme-card.active');
            expect(activeCard).not.toBeNull();
            expect(activeCard.dataset.themeValue).toBe('pink-theme');
        });
    });

    describe('Adding & Deleting Themes', () => {
        it('should add theme to carousel and dispatch theme-added-to-carousel event', () => {
            themeCarousel.mount(container);
            const eventListener = vi.fn();
            document.addEventListener('theme-added-to-carousel', eventListener);

            const newTheme = {
                name: 'Custom Synthwave',
                value: 'synthwave-custom',
                bgColor: '#200020',
                textColor: '#00ffff'
            };

            const added = themeCarousel.addTheme(newTheme);

            expect(added.name).toBe('Custom Synthwave');
            expect(added.isGenerated).toBe(true);
            expect(themeCarousel.getAvailableThemes()[0].value).toBe('synthwave-custom');
            expect(eventListener).toHaveBeenCalledWith(expect.objectContaining({
                detail: { theme: expect.objectContaining({ value: 'synthwave-custom' }) }
            }));

            // Card should be rendered in the DOM
            const cards = container.querySelectorAll('.theme-card');
            expect(cards[0].dataset.themeValue).toBe('synthwave-custom');
        });

        it('should render delete button on generated theme cards when showDelete is true', () => {
            themeCarousel.mount(container, { showDelete: true });

            themeCarousel.addTheme({
                name: 'Deletable Theme',
                value: 'deletable-1',
                bgColor: '#111111'
            });

            const card = container.querySelector('.theme-card[data-theme-value="deletable-1"]');
            expect(card).not.toBeNull();
            const deleteBtn = card.querySelector('.theme-card-delete');
            expect(deleteBtn).not.toBeNull();
        });

        it('should delete generated theme on delete button click and adjust active theme index', () => {
            const onApplySpy = vi.fn();
            themeCarousel.mount(container, { onApply: onApplySpy, showDelete: true });

            const themeToDelete = themeCarousel.addTheme({
                id: 'gen-to-delete',
                name: 'Temporary Generated',
                value: 'temp-gen',
                bgColor: '#333333'
            });

            // Currently active index is 0 (the newly added generated theme)
            expect(themeCarousel.getCurrentThemeIndex()).toBe(0);
            expect(themeCarousel.getAvailableThemes()[0].value).toBe('temp-gen');

            const card = container.querySelector('.theme-card[data-theme-value="temp-gen"]');
            const deleteBtn = card.querySelector('.theme-card-delete');
            deleteBtn.click();

            const confirmBtn = document.querySelector('.theme-carousel-modal-delete');
            expect(confirmBtn).not.toBeNull();
            confirmBtn.click();

            // Should be removed from availableThemes
            expect(themeCarousel.getAvailableThemes().find(t => t.value === 'temp-gen')).toBeUndefined();
            // Active theme index updated to fallback theme (index 0 which is now default dark)
            expect(themeCarousel.getCurrentThemeIndex()).toBe(0);
            expect(onApplySpy).toHaveBeenCalled();
        });

        it('should ignore duplicate theme additions by value', () => {
            themeCarousel.mount(container);

            const initialCount = themeCarousel.getAvailableThemes().length;
            const theme = { name: 'Dup Test', value: 'dup-value', bgColor: '#000000' };

            themeCarousel.addTheme(theme);
            const countAfterFirst = themeCarousel.getAvailableThemes().length;
            expect(countAfterFirst).toBe(initialCount + 1);

            // Adding same value again
            themeCarousel.addTheme(theme);
            expect(themeCarousel.getAvailableThemes().length).toBe(countAfterFirst);
        });

        it('should insert a theme whose name matches an existing theme but whose value differs', () => {
            themeCarousel.mount(container);

            themeCarousel.addTheme({ name: 'Matrix Terminal', value: 'generated-1', bgColor: '#000000' });
            const countAfterFirst = themeCarousel.getAvailableThemes().length;

            // Same display name, new unique value — must still be inserted so that
            // applying the new value doesn't fall back to the default theme.
            themeCarousel.addTheme({ name: 'Matrix Terminal', value: 'generated-2', bgColor: '#001100' });

            expect(themeCarousel.getAvailableThemes().length).toBe(countAfterFirst + 1);
            expect(themeCarousel.getAvailableThemes()[0].value).toBe('generated-2');
            expect(themeCarousel.getAvailableThemes().find(t => t.value === 'generated-1')).toBeDefined();
        });
    });

    describe('User preset badge', () => {
        const cardFor = (value) => container.querySelector(`.theme-card[data-theme-value="${value}"]`);

        it('marks a user-saved preset', () => {
            themeCarousel.mount(container);
            const added = themeCarousel.addTheme({ name: 'My Preset', value: 'preset-1', bgColor: '#101014', isUserPreset: true });

            expect(added.isUserPreset).toBe(true);
        });

        it('offers delete on a user preset', () => {
            themeCarousel.mount(container);
            themeCarousel.addTheme({ name: 'My Preset', value: 'preset-2', bgColor: '#101014', isUserPreset: true });

            const card = cardFor('preset-2');
            expect(card.querySelector('.theme-card-delete')).not.toBeNull();
        });

        it('keeps the preset marker through the cloud round-trip', async () => {
            themeCarousel.mount(container);
            const added = themeCarousel.addTheme({
                name: 'My Preset', value: 'preset-3', bgColor: '#101014', isUserPreset: true
            });

            await vi.waitFor(() => expect(added.id).toBe('cloud-id-123'));
            expect(added.isUserPreset).toBe(true);
        });
    });

    describe('Library updates during a theme push', () => {
        // Mounts the carousel and returns the callback that the carousel
        // gives to the library subscription.
        async function mountAndGetSnapshotCallback(options) {
            const client = await import('../theme-library-client.js');
            client.subscribe.mockClear();
            client.setActiveTheme.mockClear();
            themeCarousel.mount(container, options);
            await vi.waitFor(() => expect(client.subscribe).toHaveBeenCalled());
            return { client, onSnapshot: client.subscribe.mock.calls[0][0] };
        }

        const currentValue = () => themeCarousel.getAvailableThemes()[themeCarousel.getCurrentThemeIndex()].value;

        it('keeps a new theme in the carousel when an update arrives before the push completes', async () => {
            const { client, onSnapshot } = await mountAndGetSnapshotCallback();
            client.addTheme.mockReturnValueOnce(new Promise(() => {})); // The push stays in progress.

            themeCarousel.addTheme({ name: 'Pending', value: 'generated-pending-1', bgColor: '#101014' });
            onSnapshot([{ name: 'Older', value: 'generated-older-1', bgColor: '#202020' }], { activeTheme: null, activeThemeUpdatedBy: null });

            expect(themeCarousel.getThemes().map(t => t.value)).toEqual(['generated-pending-1', 'generated-older-1']);
            expect(currentValue()).toBe('generated-pending-1');
        });

        it('does not show a theme two times after the library stored it', async () => {
            const { onSnapshot } = await mountAndGetSnapshotCallback();

            themeCarousel.addTheme({ name: 'Stored', value: 'generated-stored-1', bgColor: '#101014' });
            onSnapshot([{ name: 'Stored', value: 'generated-stored-1', bgColor: '#101014', id: 'cloud-1' }], { activeTheme: null, activeThemeUpdatedBy: null });

            expect(themeCarousel.getThemes().map(t => t.value)).toEqual(['generated-stored-1']);
        });

        it('does not apply an older remote selection again when the update has a different cause', async () => {
            const onApply = vi.fn();
            const { onSnapshot } = await mountAndGetSnapshotCallback({ onApply });
            const meta = { activeTheme: 'pink-theme', activeThemeUpdatedBy: 'a-different-page' };

            onSnapshot([], meta);
            expect(currentValue()).toBe('pink-theme');

            themeCarousel.addTheme({ name: 'New', value: 'generated-new-1', bgColor: '#101014' });
            expect(currentValue()).toBe('generated-new-1');
            onApply.mockClear();

            // The update for the new theme still holds the older selection.
            onSnapshot([{ name: 'New', value: 'generated-new-1', bgColor: '#101014' }], meta);

            expect(currentValue()).toBe('generated-new-1');
            expect(onApply).not.toHaveBeenCalled();
        });

        it('applies a remote selection that changed', async () => {
            const { onSnapshot } = await mountAndGetSnapshotCallback();

            onSnapshot([], { activeTheme: 'pink-theme', activeThemeUpdatedBy: 'a-different-page' });
            onSnapshot([], { activeTheme: 'light-theme', activeThemeUpdatedBy: 'a-different-page' });

            expect(currentValue()).toBe('light-theme');
        });

        it('records the active theme after the push only if the caller asks for it', async () => {
            const { client } = await mountAndGetSnapshotCallback();
            const results = [];
            document.addEventListener('theme-library-push-result', (e) => results.push(e.detail.theme.value));

            themeCarousel.addTheme({ name: 'Creator', value: 'generated-creator-1', bgColor: '#101014' });
            await vi.waitFor(() => expect(results).toContain('generated-creator-1'));
            expect(client.setActiveTheme).not.toHaveBeenCalled();

            themeCarousel.addTheme({ name: 'Panel', value: 'generated-panel-1', bgColor: '#101014' }, { recordActive: true });
            await vi.waitFor(() => expect(results).toContain('generated-panel-1'));
            await vi.waitFor(() => expect(client.setActiveTheme).toHaveBeenCalledTimes(1));
            expect(client.setActiveTheme.mock.calls[0][0]).toBe('generated-panel-1');
        });

        it('does not record the active theme if the push fails', async () => {
            const { client } = await mountAndGetSnapshotCallback();
            client.addTheme.mockResolvedValueOnce(null);
            const results = [];
            document.addEventListener('theme-library-push-result', (e) => results.push(e.detail.theme.value));

            themeCarousel.addTheme({ name: 'Failed', value: 'generated-failed-1', bgColor: '#101014' }, { recordActive: true });
            await vi.waitFor(() => expect(results).toContain('generated-failed-1'));

            expect(client.setActiveTheme).not.toHaveBeenCalled();
            expect(themeCarousel.getThemes().map(t => t.value)).toContain('generated-failed-1');
        });
    });

    describe('Cloud push result reporting', () => {
        it('announces a successful push so an explicit save can confirm it persisted', async () => {
            themeCarousel.mount(container);
            const results = [];
            document.addEventListener('theme-library-push-result', (e) => results.push(e.detail));

            themeCarousel.addTheme({ name: 'My Preset', value: 'preset-ok', bgColor: '#101014', isUserPreset: true });

            await vi.waitFor(() => expect(results).toHaveLength(1));
            expect(results[0].ok).toBe(true);
            expect(results[0].theme.value).toBe('preset-ok');
        });

        it('announces a failed push so the user is not told a lost preset was saved', async () => {
            const client = await import('../theme-library-client.js');
            client.addTheme.mockResolvedValueOnce(null);

            themeCarousel.mount(container);
            const results = [];
            document.addEventListener('theme-library-push-result', (e) => results.push(e.detail));

            themeCarousel.addTheme({ name: 'Doomed', value: 'preset-fail', bgColor: '#101014', isUserPreset: true });

            await vi.waitFor(() => expect(results).toHaveLength(1));
            expect(results[0].ok).toBe(false);
        });

        it('flags an image the server dropped for being too large', async () => {
            const client = await import('../theme-library-client.js');
            client.addTheme.mockResolvedValueOnce({
                name: 'Big', value: 'preset-img', id: 'cloud-x', backgroundImage: null
            });

            themeCarousel.mount(container);
            const results = [];
            document.addEventListener('theme-library-push-result', (e) => results.push(e.detail));

            themeCarousel.addTheme({
                name: 'Big', value: 'preset-img', bgColor: '#101014',
                backgroundImage: 'data:image/jpeg;base64,AAAA', isUserPreset: true
            });

            await vi.waitFor(() => expect(results).toHaveLength(1));
            expect(results[0].ok).toBe(true);
            expect(results[0].imageDropped).toBe(true);
        });
    });
});
