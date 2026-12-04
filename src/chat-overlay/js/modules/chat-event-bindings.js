import { UIHelpers } from './ui-helpers.js';
import { applyChromaKey } from './config-manager.js';
import { persistAltStreamTokenInput, clearAltStreamTokenError, clearStoredBotToken } from './altstream-chat-source.js';

export function bindSettingsEvents(domRefs, managers) {
    const {
        bgColorInput, bgColorHex, bgOpacityInput, bgOpacityValue, borderColorInput, borderColorHex,
        textColorInput, textColorHex, usernameColorInput, usernameColorHex,
        timestampColorInput, timestampColorHex, pronounBadgeColorInput, pronounBadgeColorHex,
        overrideUsernameColorsInput,
        bgImageOpacityInput, bgImageOpacityValue, borderRadiusPresets,
        boxShadowPresets, textShadowPresets, fontWeightPresets,
        fontSizeSlider, fontSizeValue, chatWidthInput, chatWidthValue,
        chatHeightInput, chatHeightValue, maxMessagesInput, showTimestampsInput,
        themePreview, chatWrapper, showBadgesToggle, showPronounsToggle,
        enlargeSingleEmotesToggle, thirdPartyEmotesToggle, thirdPartyChannelEmotesToggle, thirdPartyFilter7tvTwitchDisallowedToggle, thirdPartyFilter7tvSexualToggle, thirdPartyFilter7tvEpilepsyToggle, thirdPartyFilter7tvEdgyToggle, configPanel, twitchChannelForm, youtubeChannelForm, altstreamChannelForm,
        twitchDisconnectBtn, youtubeDisconnectBtn, altstreamDisconnectBtn, twitchChannelInput, youtubeChannelInput, altstreamChannelInput, altstreamTokenInput, altstreamTokenClearBtn, altstreamTokenError, altstreamTokenDetails,
        initialConnectionPrompt, initialTwitchInput, initialYoutubeInput, initialAltStreamInput, initialConnectBtn, openSettingsFromPromptBtn,
        twitchConnectBtn, youtubeConnectBtn, altstreamConnectBtn, settingsBtn, popupSettingsBtn, saveConfigBtn, cancelConfigBtn, resetConfigBtn,
        saveThemePresetBtn
    } = domRefs;

    const { configManager, themeManager, chatRenderer, chatConnection, thirdPartyEmoteManager, settingsPanel, switchChatMode, updateModeSpecificSettingsVisibility } = managers;

    // --- UI EVENT HANDLERS ---

    // Helper to update a swatch div's background color
    function setSwatchColor(swatch, color) {
        if (swatch) swatch.style.backgroundColor = color;
    }

    // Background color + opacity
    function updateBgColor(passedColor) {
        if (!bgColorHex || !bgOpacityInput) return;
        let hexColor = passedColor || bgColorHex.value.trim();
        if (!hexColor.startsWith('#')) hexColor = '#' + hexColor;
        
        // Allow opacity to update even if color is invalid, but don't flash black
        const isValidHex = /^#[0-9A-F]{6}$/i.test(hexColor) || /^#[0-9A-F]{3}$/i.test(hexColor);
        const opacity = parseInt(bgOpacityInput.value) / 100;
        if (bgOpacityValue) bgOpacityValue.textContent = `${Math.round(opacity * 100)}%`;
        
        if (isValidHex) {
            const rgbaColorForCSS = UIHelpers.hexToRgba(hexColor, opacity);
            document.documentElement.style.setProperty('--chat-bg-color', rgbaColorForCSS);
            document.documentElement.style.setProperty('--popup-bg-color', rgbaColorForCSS);
            setSwatchColor(bgColorInput, hexColor);
            themeManager.updateThemePreview();
        }
    }
    bgOpacityInput?.addEventListener('input', () => updateBgColor());
    syncHexInputAndSwatch(bgColorInput, bgColorHex, updateBgColor);

    // Background image opacity
    function updateBgImageOpacity() {
        if (!bgImageOpacityInput) return;
        const opacity = parseInt(bgImageOpacityInput.value) / 100;
        document.documentElement.style.setProperty('--chat-bg-image-opacity', opacity);
        document.documentElement.style.setProperty('--popup-bg-image-opacity', opacity);
        if (bgImageOpacityValue) bgImageOpacityValue.textContent = `${bgImageOpacityInput.value}%`;
        themeManager.updateThemePreview();
    }
    if (bgImageOpacityInput) bgImageOpacityInput.addEventListener('input', updateBgImageOpacity);

    // Color preset button click handlers
    document.querySelectorAll('.color-btn').forEach(button => {
        const color = button.getAttribute('data-color');
        if (color && color !== 'chroma-key' && color !== 'timestamp') button.style.backgroundColor = color;

        if (color === 'transparent' || color === 'timestamp' || ['#ffffff', '#ffdeec', '#f5f2e6'].includes(color)) {
            button.style.border = color === 'timestamp' ? '1px dashed #888' : '1px solid #888';
        }
        if (['#000000', '#121212', '#1a1a1a', '#0c0c28', '#4e3629'].includes(color)) {
            button.style.color = 'white';
        } else if (color !== 'chroma-key') {
            button.style.color = 'black';
        }

        button.addEventListener('click', (e) => {
            const color = e.target.getAttribute('data-color');
            const target = e.target.getAttribute('data-target');
            if (!target || !color) return;

            document.querySelectorAll(`.color-btn[data-target="${target}"]`).forEach(btn => btn.classList.remove('active'));
            e.target.classList.add('active');

            switch (target) {
                case 'bg':
                    if (color === 'chroma-key') {
                        // Sync the live (possibly unsaved) slider value into config before
                        // stashing it, so applyChromaKey doesn't stash a stale saved opacity.
                        if (bgOpacityInput) {
                            configManager.config.bgColorOpacity = parseInt(bgOpacityInput.value) / 100;
                        }
                        applyChromaKey(configManager.config, true);
                        document.body.classList.add('chroma-key');
                        setSwatchColor(bgColorInput, '#00b140');
                        if (bgColorHex) bgColorHex.value = '#00B140';
                        if (bgOpacityInput) bgOpacityInput.value = 0;
                    } else {
                        const wasChromaKey = !!configManager.config.chromaKey;
                        document.body.classList.remove('chroma-key');
                        applyChromaKey(configManager.config, false);
                        if (color === 'transparent') {
                            setSwatchColor(bgColorInput, '#000000');
                            if (bgColorHex) bgColorHex.value = '#000000';
                            if (bgOpacityInput) bgOpacityInput.value = 0;
                        } else {
                            setSwatchColor(bgColorInput, color);
                            if (bgColorHex) bgColorHex.value = color.toUpperCase();
                            if (wasChromaKey || (bgOpacityInput && parseInt(bgOpacityInput.value) === 0)) {
                                const restoredOpacity = configManager.config.bgColorOpacity;
                                if (bgOpacityInput) bgOpacityInput.value = Math.round(restoredOpacity * 100);
                            }
                        }
                    }
                    updateBgColor();
                    break;
                case 'border':
                    if (color === 'transparent') {
                        document.documentElement.style.setProperty('--chat-border-color', 'transparent');
                        document.documentElement.style.setProperty('--popup-border-color', 'transparent');
                        if (borderColorHex) borderColorHex.value = 'TRANSPARENT';
                        setSwatchColor(borderColorInput, 'transparent');
                    } else {
                        setSwatchColor(borderColorInput, color);
                        if (borderColorHex) borderColorHex.value = color.toUpperCase();
                        document.documentElement.style.setProperty('--chat-border-color', color);
                        document.documentElement.style.setProperty('--popup-border-color', color);
                    }
                    break;
                case 'text':
                    setSwatchColor(textColorInput, color);
                    if (textColorHex) textColorHex.value = color.toUpperCase();
                    document.documentElement.style.setProperty('--chat-text-color', color);
                    document.documentElement.style.setProperty('--popup-text-color', color);
                    break;
                case 'username':
                    setSwatchColor(usernameColorInput, color);
                    if (usernameColorHex) usernameColorHex.value = color.toUpperCase();
                    document.documentElement.style.setProperty('--username-color', color);
                    document.documentElement.style.setProperty('--popup-username-color', color);
                    break;
                case 'timestamp':
                    setSwatchColor(timestampColorInput, color);
                    if (timestampColorHex) timestampColorHex.value = color.toUpperCase();
                    document.documentElement.style.setProperty('--timestamp-color', color);
                    // If pronoun badge color is linked, update its display color too
                    const linkedPronounBtn = document.querySelector('.color-btn[data-target="pronounBadge"][data-color="timestamp"]');
                    if (linkedPronounBtn && linkedPronounBtn.classList.contains('active')) {
                        document.documentElement.style.setProperty('--pronoun-badge-color', 'var(--timestamp-color)');
                        setSwatchColor(pronounBadgeColorInput, color);
                    }
                    break;
                case 'pronounBadge':
                    if (color === 'timestamp') {
                        setSwatchColor(pronounBadgeColorInput, timestampColorHex?.value || '#adadb8');
                        if (pronounBadgeColorHex) pronounBadgeColorHex.value = 'TIMESTAMP';
                        document.documentElement.style.setProperty('--pronoun-badge-color', 'var(--timestamp-color)');
                    } else {
                        setSwatchColor(pronounBadgeColorInput, color);
                        if (pronounBadgeColorHex) pronounBadgeColorHex.value = color.toUpperCase();
                        document.documentElement.style.setProperty('--pronoun-badge-color', color);
                    }
                    break;
            }
            themeManager.updateColorPreviews();
        });
    });

    // Helper to sync hex text input with color swatch and apply color changes
    function syncHexInputAndSwatch(swatchEl, hexInput, updateFn) {
        if (!hexInput) return;

        // Sync text input to swatch on input
        hexInput.addEventListener('input', () => {
            let value = hexInput.value.trim();
            if (!value.startsWith('#')) {
                value = '#' + value;
            }
            // Validate hex format
            if (/^#[0-9A-F]{6}$/i.test(value) || /^#[0-9A-F]{3}$/i.test(value)) {
                setSwatchColor(swatchEl, value);
                updateFn(value);
            }
        });
    }

    // Direct color input handlers (wired up using sync helper)
    syncHexInputAndSwatch(borderColorInput, borderColorHex, (color) => {
        document.documentElement.style.setProperty('--chat-border-color', color);
        document.documentElement.style.setProperty('--popup-border-color', color);
        themeManager.updateColorPreviews();
        themeManager.updateThemePreview();
    });

    syncHexInputAndSwatch(textColorInput, textColorHex, (color) => {
        document.documentElement.style.setProperty('--chat-text-color', color);
        document.documentElement.style.setProperty('--popup-text-color', color);
        themeManager.updateColorPreviews();
        themeManager.updateThemePreview();
    });

    syncHexInputAndSwatch(usernameColorInput, usernameColorHex, (color) => {
        document.documentElement.style.setProperty('--username-color', color);
        document.documentElement.style.setProperty('--popup-username-color', color);
        themeManager.updateColorPreviews();
        themeManager.updateThemePreview();
    });

    syncHexInputAndSwatch(timestampColorInput, timestampColorHex, (color) => {
        document.documentElement.style.setProperty('--timestamp-color', color);
        // If pronoun badge color is linked, update its display color too
        const pronounBtn = document.querySelector('.color-btn[data-target="pronounBadge"][data-color="timestamp"]');
        if (pronounBtn && pronounBtn.classList.contains('active')) {
            document.documentElement.style.setProperty('--pronoun-badge-color', 'var(--timestamp-color)');
            setSwatchColor(pronounBadgeColorInput, color);
        }
        themeManager.updateColorPreviews();
        themeManager.updateThemePreview();
    });

    syncHexInputAndSwatch(pronounBadgeColorInput, pronounBadgeColorHex, (color) => {
        document.documentElement.style.setProperty('--pronoun-badge-color', color);
        // Remove active state from "Same as TS" if custom color input is used
        const pronounBtn = document.querySelector('.color-btn[data-target="pronounBadge"][data-color="timestamp"]');
        if (pronounBtn) pronounBtn.classList.remove('active');
        themeManager.updateColorPreviews();
        themeManager.updateThemePreview();
    });

    // Font size slider
    fontSizeSlider?.addEventListener('input', () => {
        const value = fontSizeSlider.value;
        if (fontSizeValue) fontSizeValue.textContent = `${value}px`;
        document.documentElement.style.setProperty('--font-size', `${value}px`);
        configManager.updateConfig('fontSize', parseInt(value, 10));
        themeManager.updateThemePreview();
    });

    // Chat width/height sliders
    chatWidthInput?.addEventListener('input', () => {
        const value = chatWidthInput.value;
        if (chatWidthValue) chatWidthValue.textContent = `${value}%`;
        document.documentElement.style.setProperty('--chat-width', `${value}%`);
    });
    chatHeightInput?.addEventListener('input', () => {
        const value = chatHeightInput.value;
        if (chatHeightValue) chatHeightValue.textContent = `${value}%`;
        document.documentElement.style.setProperty('--chat-height', `${value}%`);
    });

    // Border radius presets
    function applyBorderRadius(value) {
        const cssValue = UIHelpers.getBorderRadiusValue(value);
        if (!cssValue) return;
        document.documentElement.style.setProperty('--chat-border-radius', cssValue);
        configManager.updateConfig('borderRadius', value);
        UIHelpers.highlightBorderRadiusButton(cssValue, borderRadiusPresets);
        themeManager.updateThemePreview();
    }
    borderRadiusPresets?.querySelectorAll('.preset-btn')
        .forEach(btn => btn.addEventListener('click', () => applyBorderRadius(btn.dataset.value)));

    // Box shadow presets
    function applyBoxShadow(preset) {
        const cssValue = UIHelpers.getBoxShadowValue(preset);
        if (!cssValue) return;
        document.documentElement.style.setProperty('--chat-box-shadow', cssValue);
        configManager.updateConfig('boxShadow', preset);
        UIHelpers.highlightBoxShadowButton(preset, boxShadowPresets);
        themeManager.updateThemePreview();
    }
    boxShadowPresets?.querySelectorAll('.preset-btn')
        .forEach(btn => btn.addEventListener('click', () => applyBoxShadow(btn.dataset.value)));

    // Text shadow presets
    function applyTextShadow(preset) {
        const cssValue = UIHelpers.getTextShadowValue(preset);
        if (!cssValue) return;
        document.documentElement.style.setProperty('--chat-text-shadow', cssValue);
        configManager.updateConfig('textShadow', preset);
        UIHelpers.highlightTextShadowButton(preset, textShadowPresets);
        themeManager.updateThemePreview();
    }
    textShadowPresets?.querySelectorAll('.preset-btn')
        .forEach(btn => btn.addEventListener('click', () => applyTextShadow(btn.dataset.value)));

    // Font weight presets
    function applyFontWeight(value) {
        document.documentElement.style.setProperty('--font-weight', value);
        configManager.updateConfig('fontWeight', value);
        UIHelpers.highlightFontWeightButton(value, fontWeightPresets);
        themeManager.updateThemePreview();
    }
    fontWeightPresets?.querySelectorAll('.preset-btn')
        .forEach(btn => btn.addEventListener('click', () => applyFontWeight(btn.dataset.value)));

    // Chat mode radios
    document.querySelectorAll('input[name="chat-mode"]').forEach(input => {
        input.addEventListener('change', (e) => {
            if (e.target.checked) {
                if (switchChatMode) switchChatMode(e.target.value, false);
                if (updateModeSpecificSettingsVisibility) updateModeSpecificSettingsVisibility(e.target.value);
            }
        });
    });

    // Popup animation direction
    document.querySelectorAll('input[name="popup-direction"]').forEach(input => {
        input.addEventListener('change', (e) => {
            if (e.target.checked) {
                if (configManager.config.popup) configManager.updateConfig('popup', { ...configManager.config.popup, direction: e.target.value });
                if (configManager.config.chatMode === 'popup') {
                    const popupMessages = document.getElementById('popup-messages');
                    if (popupMessages && configManager.config.popup) {
                        const direction = configManager.config.popup.direction || 'from-bottom';
                        const position = { top: 'auto', bottom: '10px' };
                        if (['from-top', 'from-left', 'from-right'].includes(direction)) {
                            position.top = '10px'; position.bottom = 'auto';
                        }
                        popupMessages.removeAttribute('style');
                        popupMessages.style.top = position.top;
                        popupMessages.style.bottom = position.bottom;
                    }
                }
            }
        });
    });

    // Popup duration slider
    document.getElementById('popup-duration')?.addEventListener('input', (e) => {
        if (configManager.config.popup) {
            configManager.updateConfig('popup', { ...configManager.config.popup, duration: parseInt(e.target.value) });
        }
        const valueDisplay = document.getElementById('popup-duration-value');
        if (valueDisplay && configManager.config.popup) valueDisplay.textContent = `${configManager.config.popup.duration}s`;
    });

    // Popup max messages
    document.getElementById('popup-max-messages')?.addEventListener('change', (e) => {
        if (configManager.config.popup) {
            configManager.updateConfig('popup', { ...configManager.config.popup, maxMessages: parseInt(e.target.value) });
        }
    });

    // Window mode max messages
    maxMessagesInput?.addEventListener('input', (e) => {
        const value = parseInt(e.target.value);
        if (!isNaN(value) && value >= 1) {
            configManager.updateConfig('maxMessages', value);
            chatRenderer.config = configManager.config;
            if (configManager.config.chatMode === 'window') {
                chatRenderer.limitMessages();
            }
        }
    });

    // Username color override toggle
    overrideUsernameColorsInput?.addEventListener('change', () => {
        const isChecked = overrideUsernameColorsInput.checked;
        configManager.updateConfig('overrideUsernameColors', isChecked);
        chatRenderer.config = configManager.config;
        document.documentElement.classList.toggle('override-username-colors', isChecked);
        themeManager.updateThemePreview();
    });

    // Badge toggle
    const showPlatformBadgesToggle = document.getElementById('show-platform-badges-toggle');
    if (showPlatformBadgesToggle) {
        showPlatformBadgesToggle.addEventListener('change', () => {
            configManager.updateConfig('showPlatformBadges', showPlatformBadgesToggle.checked);
            chatRenderer.config = configManager.config;
        });
    }

    // Hide commands toggle
    const hideCommandsToggle = document.getElementById('hide-commands-toggle');
    if (hideCommandsToggle) {
        hideCommandsToggle.addEventListener('change', () => {
            configManager.updateConfig('hideCommands', hideCommandsToggle.checked);
            chatRenderer.config = configManager.config;
        });
    }

    if (showBadgesToggle) {
        showBadgesToggle.addEventListener('change', () => themeManager.updateThemePreview());
    }

    // Pronoun toggle
    if (showPronounsToggle) {
        showPronounsToggle.addEventListener('change', () => {
            configManager.updateConfig('showPronouns', showPronounsToggle.checked);
            chatRenderer.config = configManager.config;
            themeManager.updateThemePreview();
        });
    }

    // Third-party emotes toggle
    if (thirdPartyEmotesToggle) {
        thirdPartyEmotesToggle.addEventListener('change', () => {
            const checked = thirdPartyEmotesToggle.checked;
            configManager.updateConfig('thirdPartyEmotes', checked);
            chatRenderer.config = configManager.config;
            thirdPartyEmoteManager.config = configManager.config;
            if (checked) {
                thirdPartyEmoteManager.fetchGlobalEmotes().catch(err => console.warn('Failed to fetch global third-party emotes:', err));
                if (chatConnection && chatConnection.currentBroadcasterId) {
                    thirdPartyEmoteManager.fetchChannelEmotes(chatConnection.currentBroadcasterId).catch(err => console.warn('Failed to fetch channel third-party emotes:', err));
                }
            }
        });
    }

    // Sub-toggles for third-party emotes
    [
        { el: thirdPartyChannelEmotesToggle, key: 'thirdPartyChannelEmotes' },
        { el: thirdPartyFilter7tvTwitchDisallowedToggle, key: 'thirdPartyFilter7tvTwitchDisallowed' },
        { el: thirdPartyFilter7tvSexualToggle, key: 'thirdPartyFilter7tvSexual' },
        { el: thirdPartyFilter7tvEpilepsyToggle, key: 'thirdPartyFilter7tvEpilepsy' },
        { el: thirdPartyFilter7tvEdgyToggle, key: 'thirdPartyFilter7tvEdgy' }
    ].forEach(({ el, key }) => {
        if (el) {
            el.addEventListener('change', () => {
                configManager.updateConfig(key, el.checked);
                thirdPartyEmoteManager.config = configManager.config;
                
                if (!configManager.config.thirdPartyEmotes) return;

                if (key === 'thirdPartyChannelEmotes') {
                    if (el.checked) {
                        if (chatConnection && chatConnection.currentBroadcasterId) {
                            thirdPartyEmoteManager.fetchChannelEmotes(chatConnection.currentBroadcasterId).catch(err => console.warn('Failed to fetch channel third-party emotes:', err));
                        }
                    } else {
                        thirdPartyEmoteManager.clearChannelEmotes();
                    }
                } else if (key.startsWith('thirdPartyFilter7tv')) {
                    // For 7TV content filters, we must clear the cache so the next fetch applies the new filter
                    thirdPartyEmoteManager.clear7tvCache();
                    thirdPartyEmoteManager._fetchOne('seventv', null).catch(err => console.warn('Failed to fetch global 7TV emotes:', err));
                    if (chatConnection && chatConnection.currentBroadcasterId) {
                        thirdPartyEmoteManager._fetchOne('seventv', chatConnection.currentBroadcasterId).catch(err => console.warn('Failed to fetch channel 7TV emotes:', err));
                    }
                }
            });
        }
    });

    // --- SETTINGS PANEL BUTTON HANDLERS ---

    if (settingsBtn && !settingsBtn.dataset.listenerAttached) {
        settingsBtn.addEventListener('click', (e) => { e?.preventDefault(); settingsPanel.openSettingsPanel(); });
        settingsBtn.dataset.listenerAttached = 'true';
    }
    if (popupSettingsBtn && !popupSettingsBtn.dataset.listenerAttached) {
        popupSettingsBtn.addEventListener('click', (e) => { e?.preventDefault(); e?.stopPropagation(); settingsPanel.openSettingsPanel(); });
        popupSettingsBtn.dataset.listenerAttached = 'true';
    }

    if (saveThemePresetBtn && !saveThemePresetBtn.dataset.listenerAttached) {
        saveThemePresetBtn.addEventListener('click', (e) => { e?.preventDefault(); settingsPanel.saveCurrentSettingsAsPreset(); });
        saveThemePresetBtn.dataset.listenerAttached = 'true';
    }

    if (saveConfigBtn && !saveConfigBtn.dataset.listenerAttached) {
        saveConfigBtn.addEventListener('click', (e) => { e?.preventDefault(); settingsPanel.saveConfiguration(); });
        saveConfigBtn.dataset.listenerAttached = 'true';
    }

    if (cancelConfigBtn && !cancelConfigBtn.dataset.listenerAttached) {
        cancelConfigBtn.addEventListener('click', () => settingsPanel.closeConfigPanel(true));
        cancelConfigBtn.dataset.listenerAttached = 'true';
    }

    if (resetConfigBtn && !resetConfigBtn.dataset.listenerAttached) {
        resetConfigBtn.addEventListener('click', () => {
            settingsPanel.applyDefaultSettings();
            configManager.applyConfiguration(configManager.config);
            settingsPanel.updateConfigPanelFromConfig();
            chatRenderer.addSystemMessage("Settings reset to default.");
        });
        resetConfigBtn.dataset.listenerAttached = 'true';
    }

    // --- CONNECTION HANDLERS ---

    function persistPendingAltStreamToken() {
        const sceneName = UIHelpers.getUrlParameter('scene') || 'default';
        return persistAltStreamTokenInput(altstreamTokenInput, altstreamTokenError, altstreamTokenDetails, sceneName);
    }

    function connectToChat() {
        const twitchTarget = twitchChannelInput?.value || initialTwitchInput?.value || '';
        const ytTarget = youtubeChannelInput?.value || initialYoutubeInput?.value || '';
        const altstreamTarget = altstreamChannelInput?.value || initialAltStreamInput?.value || '';

        if (!twitchTarget && !ytTarget && !altstreamTarget) {
            chatRenderer.addSystemMessage('Please enter a Twitch, YouTube, or AltStream channel');
            return;
        }
        if (twitchTarget && !chatConnection.twitch.isActive()) chatConnection.connectTwitch(twitchTarget);
        if (ytTarget && !chatConnection.youtube.isActive()) chatConnection.connectYouTube(ytTarget);
        if (altstreamTarget && !chatConnection.altstream.isActive()) {
            const tokenResult = persistPendingAltStreamToken();
            if (tokenResult.status === 'invalid' || tokenResult.status === 'storage_error') return;
            chatConnection.connectAltStream(
                altstreamTarget,
                tokenResult.status === 'saved' ? { botToken: tokenResult.token } : undefined
            );
        }
    }

    // Initial connection prompt handlers
    if (initialConnectBtn) {
        const syncInitialInputs = () => {
            if (twitchChannelInput && initialTwitchInput) twitchChannelInput.value = initialTwitchInput.value;
            if (youtubeChannelInput && initialYoutubeInput) youtubeChannelInput.value = initialYoutubeInput.value;
            if (altstreamChannelInput && initialAltStreamInput) altstreamChannelInput.value = initialAltStreamInput.value;
        };
        initialConnectBtn.addEventListener('click', () => {
            syncInitialInputs();
            connectToChat();
        });
        const checkEnter = (e) => {
            if (e.key === 'Enter') {
                syncInitialInputs();
                connectToChat();
            }
        };
        initialTwitchInput?.addEventListener('keypress', checkEnter);
        initialYoutubeInput?.addEventListener('keypress', checkEnter);
        initialAltStreamInput?.addEventListener('keypress', checkEnter);
    }

    if (openSettingsFromPromptBtn && configPanel) {
        openSettingsFromPromptBtn.addEventListener('click', () => {
            settingsPanel.openSettingsPanel();
            if (initialTwitchInput?.value && twitchChannelInput) twitchChannelInput.value = initialTwitchInput.value;
            if (initialYoutubeInput?.value && youtubeChannelInput) youtubeChannelInput.value = initialYoutubeInput.value;
            if (initialAltStreamInput?.value && altstreamChannelInput) altstreamChannelInput.value = initialAltStreamInput.value;
        });
    }

    // Connect buttons in settings panel
    if (twitchConnectBtn && twitchChannelInput) {
        if (!twitchConnectBtn.dataset.listenerAttachedPanel) {
            twitchConnectBtn.addEventListener('click', () => chatConnection.connectTwitch(twitchChannelInput.value));
            twitchConnectBtn.dataset.listenerAttachedPanel = 'true';
        }
        twitchChannelInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                chatConnection.connectTwitch(twitchChannelInput.value);
            }
        });
        twitchChannelInput.addEventListener('input', () => {
            if (initialTwitchInput) initialTwitchInput.value = twitchChannelInput.value;
        });
    }
    
    if (youtubeConnectBtn && youtubeChannelInput) {
        if (!youtubeConnectBtn.dataset.listenerAttachedPanel) {
            youtubeConnectBtn.addEventListener('click', () => chatConnection.connectYouTube(youtubeChannelInput.value));
            youtubeConnectBtn.dataset.listenerAttachedPanel = 'true';
        }
        youtubeChannelInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                chatConnection.connectYouTube(youtubeChannelInput.value);
            }
        });
        youtubeChannelInput.addEventListener('input', () => {
            if (initialYoutubeInput) initialYoutubeInput.value = youtubeChannelInput.value;
        });
    }

    const connectAltStreamFromPanel = () => {
        const tokenResult = persistPendingAltStreamToken();
        if (tokenResult.status === 'invalid' || tokenResult.status === 'storage_error') return;
        chatConnection.connectAltStream(
            altstreamChannelInput.value,
            tokenResult.status === 'saved' ? { botToken: tokenResult.token } : undefined
        );
    };

    if (altstreamConnectBtn && altstreamChannelInput) {
        if (!altstreamConnectBtn.dataset.listenerAttachedPanel) {
            altstreamConnectBtn.addEventListener('click', connectAltStreamFromPanel);
            altstreamConnectBtn.dataset.listenerAttachedPanel = 'true';
        }
        altstreamChannelInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                connectAltStreamFromPanel();
            }
        });
        altstreamChannelInput.addEventListener('input', () => {
            if (initialAltStreamInput) initialAltStreamInput.value = altstreamChannelInput.value;
        });
    }

    if (altstreamTokenInput) {
        altstreamTokenInput.addEventListener('input', () => {
            clearAltStreamTokenError(altstreamTokenInput, altstreamTokenError);
        });
        altstreamTokenInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                if (altstreamChannelInput?.value?.trim()) {
                    connectAltStreamFromPanel();
                } else {
                    persistPendingAltStreamToken();
                }
            }
        });
    }

    if (altstreamTokenClearBtn) {
        altstreamTokenClearBtn.addEventListener('click', () => {
            const sceneName = UIHelpers.getUrlParameter('scene') || 'default';
            clearStoredBotToken(sceneName);
            clearAltStreamTokenError(altstreamTokenInput, altstreamTokenError);
            if (altstreamTokenInput) {
                altstreamTokenInput.value = '';
                altstreamTokenInput.placeholder = 'as_bot_...';
            }
            chatRenderer.addSystemMessage('AltStream bot token cleared from this browser.', true);
        });
    }

    if (twitchDisconnectBtn) twitchDisconnectBtn.addEventListener('click', () => chatConnection.disconnectTwitch());
    if (youtubeDisconnectBtn) youtubeDisconnectBtn.addEventListener('click', () => chatConnection.disconnectYouTube());
    if (altstreamDisconnectBtn) altstreamDisconnectBtn.addEventListener('click', () => chatConnection.disconnectAltStream());

}
