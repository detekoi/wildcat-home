/**
 * Configuration Manager Module
 * Handles loading, saving, and applying chat configuration
 */

import { UIHelpers } from './ui-helpers.js';
import { loadGoogleFont } from './google-font-loader.js';
import { sanitizeConfig, cssImageValue } from './config-guard.js';

// Bumped whenever a default changes in a way that would visibly alter an existing overlay.
// Stored configs without a version predate third-party emote support.
export const CONFIG_VERSION = 2;

/**
 * Migration ladder for configuration objects.
 * Accepts a raw loaded config (e.g. from localStorage or Firestore) and a base default config.
 * Returns an object { config: mergedConfig }.
 */
export function migrateConfig(loadedConfig, defaultConfig = null) {
    if (!loadedConfig || typeof loadedConfig !== 'object') {
        return { config: defaultConfig ? { ...defaultConfig } : {} };
    }

    const merged = defaultConfig ? { ...defaultConfig, ...loadedConfig } : { ...loadedConfig };

    const storedVersion = loadedConfig.configVersion ?? 0;
    if (storedVersion < CONFIG_VERSION) {
        // v2: third-party emotes ship on by default. For an overlay that predates
        // them, turning them on would swap text for images in a look the user already
        // tuned, so grandfather them off. Users find the setting via the docs and the
        // scene creator — the overlay itself never announces it.
        if (storedVersion < 2 && loadedConfig.thirdPartyEmotes === undefined) {
            merged.thirdPartyEmotes = false;
        }
        merged.configVersion = CONFIG_VERSION;
    }

    return { config: sanitizeConfig(merged, defaultConfig || {}) };
}

/**
 * Shared enter/exit transition helper for Chroma Key mode.
 * Stashes existing background opacity in preChromaKeyOpacity, forces #000000 + 0 opacity when enabled,
 * and restores stashed opacity when disabled.
 */
export function applyChromaKey(config, enabled) {
    if (!config || typeof config !== 'object') return;

    if (enabled) {
        if (!config.chromaKey && config.bgColorOpacity !== undefined && config.bgColorOpacity !== 0) {
            config.preChromaKeyOpacity = config.bgColorOpacity;
        }
        config.chromaKey = true;
        config.bgColor = '#00b140';
        config.bgColorOpacity = 0;
    } else {
        config.chromaKey = false;
        if (config.preChromaKeyOpacity !== undefined) {
            config.bgColorOpacity = config.preChromaKeyOpacity;
        }
    }
}

export class ConfigManager {
    constructor() {
        this.config = this.getDefaultConfig();
        this.lastAppliedThemeValue = 'default';
        this.currentFontIndex = 0;
        this.switchChatModeCallback = null;
    }

    /**
     * Set callback for switching chat mode
     */
    setSwitchChatModeCallback(callback) {
        this.switchChatModeCallback = callback;
    }

    /**
     * Get default configuration
     */
    getDefaultConfig() {
        return {
            configVersion: CONFIG_VERSION,
            chatMode: 'window',
            bgColor: '#121212',
            borderColor: '#9147ff',
            textColor: '#efeff1',
            usernameColor: '#9147ff',
            fontSize: 14,
            fontFamily: "'Inter', 'Helvetica Neue', Arial, sans-serif",
            fontWeight: 'normal',
            chatWidth: 95,
            chatHeight: 95,
            maxMessages: 50,
            showTimestamps: true,
            overrideUsernameColors: false,
            borderRadius: '8px',
            boxShadow: 'none',
            textShadow: 'none',
            popup: {
                direction: 'from-bottom',
                duration: 5,
                maxMessages: 3
            },
            theme: 'default',
            lastChannel: '',
            showPlatformBadges: true,
            showSuperChats: true,
            showMembershipEvents: true,
            showBadges: true,
            showPronouns: true,
            timestampColor: '#adadb8',
            pronounBadgeColor: '#adadb8',
            badgeCacheGlobalTTL: 12 * 60 * 60 * 1000,
            badgeCacheChannelTTL: 1 * 60 * 60 * 1000,
            badgeFallbackHide: true,
            cheermoteCacheTTL: 12 * 60 * 60 * 1000,
            thirdPartyEmotes: true,
            thirdPartyChannelEmotes: true,
            thirdPartyFilter7tvTwitchDisallowed: true,
            thirdPartyFilter7tvSexual: false,
            thirdPartyFilter7tvEpilepsy: true,
            thirdPartyFilter7tvEdgy: false,
            thirdPartyEmoteCacheGlobalTTL: 12 * 60 * 60 * 1000,
            thirdPartyEmoteCacheChannelTTL: 60 * 60 * 1000,
            enlargeSingleEmotes: false,
            bgColorOpacity: 0.8,
            bgImageOpacity: 0.55,
            topFade: false,
            hideCommands: false,
            chromaKey: false
        };
    }

    /**
     * Apply configuration to CSS variables and DOM
     */
    applyConfiguration(cfg) {
        if (!cfg) {
            console.error("applyConfiguration called with invalid config");
            return;
        }

        // Every config source ends up here (sync, proxy, postMessage preview,
        // localStorage). Sanitized in place so callers holding `cfg` keep the
        // same object that becomes this.config.
        const sanitized = sanitizeConfig(cfg, this.getDefaultConfig());
        for (const key of Object.keys(cfg)) {
            if (!(key in sanitized)) delete cfg[key];
        }
        Object.assign(cfg, sanitized);

        if (cfg.theme) this.lastAppliedThemeValue = cfg.theme;

        const baseBgColor = cfg.bgColor || '#121212';
        const bgOpacity = cfg.bgColorOpacity ?? 0.85;
        let finalRgbaColor;

        try {
            finalRgbaColor = UIHelpers.hexToRgba(baseBgColor, bgOpacity);
        } catch (e) {
            console.error(`[applyConfiguration] Error converting hex ${baseBgColor} with opacity ${bgOpacity}:`, e);
            finalRgbaColor = `rgba(18, 18, 18, ${bgOpacity.toFixed(2)})`;
        }

        const rootStyle = document.documentElement.style;
        rootStyle.setProperty('--chat-bg-color', finalRgbaColor);
        rootStyle.setProperty('--chat-border-color', cfg.borderColor || '#444444');
        rootStyle.setProperty('--chat-text-color', cfg.textColor || '#efeff1');
        rootStyle.setProperty('--username-color', cfg.usernameColor || '#9147ff');
        rootStyle.setProperty('--timestamp-color', cfg.timestampColor || '#adadb8');
        rootStyle.setProperty('--pronoun-badge-color', (cfg.pronounBadgeColor && cfg.pronounBadgeColor !== 'timestamp') ? cfg.pronounBadgeColor : 'var(--timestamp-color)');
        rootStyle.setProperty('--font-size', `${cfg.fontSize || 14}px`);
        rootStyle.setProperty('--font-family', cfg.fontFamily || "'Inter', 'Helvetica Neue', Arial, sans-serif");
        // A CSS variable alone can't render a web font this document never loaded.
        // Configs arriving from outside (creator live-preview postMessage, Firestore
        // scene sync) carry the Google Font name in googleFontFamily — inject its
        // stylesheet here or the browser silently falls back to whatever font
        // happens to be loaded already.
        if (cfg.googleFontFamily) {
            loadGoogleFont(cfg.googleFontFamily);
        }
        rootStyle.setProperty('--font-weight', cfg.fontWeight || 'normal');
        rootStyle.setProperty('--chat-width', `${cfg.chatWidth || 95}%`);
        rootStyle.setProperty('--chat-height', `${cfg.chatHeight || 95}%`);
        rootStyle.setProperty('--chat-border-radius', UIHelpers.getBorderRadiusValue(cfg.borderRadius || '8px'));
        rootStyle.setProperty('--chat-box-shadow', UIHelpers.getBoxShadowValue(cfg.boxShadow || 'none'));
        rootStyle.setProperty('--chat-text-shadow', UIHelpers.getTextShadowValue(cfg.textShadow || 'none'));

        const bgImageURL = cssImageValue(cfg.bgImage);
        rootStyle.setProperty('--chat-bg-image', bgImageURL);
        rootStyle.setProperty('--chat-bg-image-opacity', cfg.bgImageOpacity ?? 0.55);

        // Set popup styles
        rootStyle.setProperty('--popup-bg-color', finalRgbaColor);
        rootStyle.setProperty('--popup-border-color', cfg.borderColor || '#444444');
        rootStyle.setProperty('--popup-text-color', cfg.textColor || '#efeff1');
        rootStyle.setProperty('--popup-username-color', cfg.usernameColor || '#9147ff');
        rootStyle.setProperty('--popup-bg-image', bgImageURL);
        rootStyle.setProperty('--popup-bg-image-opacity', cfg.bgImageOpacity ?? 0.55);

        const themePreview = document.getElementById('theme-preview');
        if (themePreview) themePreview.style.fontSize = `${cfg.fontSize || 14}px`;

        // Apply theme classes
        const rootClassList = document.documentElement.classList;
        const themeClasses = ['light-theme', 'natural-theme', 'transparent-theme', 'pink-theme', 'cyberpunk-theme'];
        Array.from(rootClassList).forEach(cls => {
            if (cls.endsWith('-theme') && !themeClasses.includes(cls)) {
                themeClasses.push(cls);
            }
        });
        rootClassList.remove(...themeClasses);
        if (cfg.theme && cfg.theme !== 'default') rootClassList.add(cfg.theme);
        rootClassList.toggle('override-username-colors', !!cfg.overrideUsernameColors);
        rootClassList.toggle('hide-timestamps', !cfg.showTimestamps);

        // Toggle top-fade class on body
        document.body.classList.toggle('top-fade', !!cfg.topFade);

        // Toggle chroma-key class on body
        document.body.classList.toggle('chroma-key', !!cfg.chromaKey);

        // Apply chat mode if callback is set
        if (this.switchChatModeCallback && typeof this.switchChatModeCallback === 'function') {
            this.switchChatModeCallback(cfg.chatMode || 'window', true);
        }

        this.config = cfg;
    }

    /**
     * Load saved configuration from localStorage.
     *
     * The scene-keyed entry wins when present: it's the one every local save path
     * writes (settings panel, generated-theme auto-save, last-channel), so
     * preferring the token key here would silently revert saves that never made
     * it to Firestore. The token key is the fresh-machine fallback — it's the
     * only entry that exists when a `?sync=` URL is opened on a browser that has
     * never rendered this scene.
     */
    loadSavedConfig(sceneName = 'default', syncToken = null) {
        try {
            let savedConfig = localStorage.getItem(`chatConfig-${sceneName}`);
            if (!savedConfig && syncToken) {
                savedConfig = localStorage.getItem(`chatConfig_sync_${syncToken}`);
            }
            if (savedConfig) {
                const loadedConfig = JSON.parse(savedConfig);
                const defaultConfigForMerge = this.getDefaultConfig();
                const migrationResult = migrateConfig(loadedConfig, defaultConfigForMerge);
                this.config = migrationResult.config;
                const storedVersion = loadedConfig.configVersion ?? 0;
                if (storedVersion < CONFIG_VERSION) {
                    this.saveConfig(sceneName);
                }
            }
            return this.config;
        } catch (e) {
            console.error("Error loading or parsing configuration:", e);
            this.config = this.getDefaultConfig();
            return this.config;
        }
    }

    /**
     * Save configuration to localStorage
     */
    saveConfig(sceneName = 'default') {
        try {
            localStorage.setItem(`chatConfig-${sceneName}`, JSON.stringify(this.config));
            return true;
        } catch (error) {
            console.error("Error saving configuration:", error);
            return false;
        }
    }

    /**
     * Save only the last channel
     */
    saveLastChannelOnly(channelToSave, sceneName = 'default') {
        if (!channelToSave) {
            console.warn("[saveLastChannelOnly] Attempted to save empty channel.");
            return;
        }
        try {
            const configKey = `chatConfig-${sceneName}`;
            let currentFullConfig = {};
            try {
                const saved = localStorage.getItem(configKey);
                if (saved) currentFullConfig = JSON.parse(saved);
            } catch (parseError) {
                console.error("[saveLastChannelOnly] Error parsing existing config:", parseError);
            }

            currentFullConfig.lastChannel = channelToSave;
            currentFullConfig.lastTwitchChannel = channelToSave;
            localStorage.setItem(configKey, JSON.stringify(currentFullConfig));
            this.config.lastChannel = channelToSave;
            this.config.lastTwitchChannel = channelToSave;
        } catch (storageError) {
            console.error("[saveLastChannelOnly] Error saving lastChannel:", storageError);
        }
    }

    /**
     * Save only the last YouTube target
     */
    saveLastYouTubeTargetOnly(targetToSave, sceneName = 'default') {
        if (!targetToSave) {
            console.warn("[saveLastYouTubeTargetOnly] Attempted to save empty target.");
            return;
        }
        try {
            const configKey = `chatConfig-${sceneName}`;
            let currentFullConfig = {};
            try {
                const saved = localStorage.getItem(configKey);
                if (saved) currentFullConfig = JSON.parse(saved);
            } catch (parseError) {
                console.error("[saveLastYouTubeTargetOnly] Error parsing existing config:", parseError);
            }

            currentFullConfig.lastYouTubeTarget = targetToSave;
            localStorage.setItem(configKey, JSON.stringify(currentFullConfig));
            this.config.lastYouTubeTarget = targetToSave;
        } catch (storageError) {
            console.error("[saveLastYouTubeTargetOnly] Error saving lastYouTubeTarget:", storageError);
        }
    }

    /**
     * Save only the last AltStream channel
     */
    saveLastAltStreamChannelOnly(channelToSave, sceneName = 'default') {
        if (!channelToSave) {
            console.warn("[saveLastAltStreamChannelOnly] Attempted to save empty channel.");
            return;
        }
        try {
            const configKey = `chatConfig-${sceneName}`;
            let currentFullConfig = {};
            try {
                const saved = localStorage.getItem(configKey);
                if (saved) currentFullConfig = JSON.parse(saved);
            } catch (parseError) {
                console.error("[saveLastAltStreamChannelOnly] Error parsing existing config:", parseError);
            }

            currentFullConfig.lastAltStreamChannel = channelToSave;
            localStorage.setItem(configKey, JSON.stringify(currentFullConfig));
            this.config.lastAltStreamChannel = channelToSave;
        } catch (storageError) {
            console.error("[saveLastAltStreamChannelOnly] Error saving lastAltStreamChannel:", storageError);
        }
    }

    /**
     * Update a single config value
     */
    updateConfig(key, value) {
        this.config[key] = value;
    }

    /**
     * Get config value
     */
    getConfig(key) {
        return key ? this.config[key] : this.config;
    }

    /**
     * Reset to default configuration
     */
    resetToDefaults() {
        this.config = this.getDefaultConfig();
        this.applyConfiguration(this.config);
    }
}
