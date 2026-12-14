/**
 * Chat Renderer Module
 * Handles rendering of chat messages and system messages to the DOM
 */

import { UIHelpers } from './ui-helpers.js';
import { EventRenderer } from './event-renderer.js';

const ENTRY_MS = 350;
const EXIT_MS = 400;

function motionDisabled(el) {
    if (typeof el.animate !== 'function') return true;
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * On load error, step an image through lower-resolution fallback URLs in order.
 * The handler unbinds before the last attempt: otherwise a failing final URL
 * re-fires onerror, which re-sets the same src and retries it in a tight loop.
 */
function setFallbackSrcs(img, fallbacks) {
    const queue = [...fallbacks];
    img.onerror = function () {
        const next = queue.shift();
        if (queue.length === 0) this.onerror = null;
        if (next) this.src = next;
    };
}

/** 3x -> 2x -> 1x fallbacks for BTTV/FFZ/7TV emote URLs; none if the URL isn't a 3x variant */
function thirdPartyFallbacks(url) {
    if (!url.includes('3x.webp')) return [];
    return [url.replace('3x.webp', '2x.webp'), url.replace('3x.webp', '1x.webp')];
}

const ALTSTREAM_MEDIA_HOSTS = new Set(['altstream.online', 'media.altstream.online']);

/**
 * Return a safe AltStream media URL, or null.
 * The function builds the result from a constant host in the allowlist,
 * so the origin of the result never comes from chat data.
 */
function safeAltStreamUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://')) return null;
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return null;
    const hostname = parsed.hostname.toLowerCase();
    for (const allowedHost of ALTSTREAM_MEDIA_HOSTS) {
        if (hostname === allowedHost) {
            return `https://${allowedHost}${parsed.pathname}${parsed.search}`;
        }
    }
    return null;
}

function isAllowedAltStreamUrl(rawUrl) {
    return safeAltStreamUrl(rawUrl) !== null;
}

const ALTSTREAM_BADGE_META = {
    broadcaster: { label: 'Broadcaster', short: 'HOST', cls: 'broadcaster' },
    staff: { label: 'Staff', short: 'STAFF', cls: 'staff' },
    moderator: { label: 'Moderator', short: 'MOD', cls: 'moderator' },
    bot: { label: 'Bot', short: 'BOT', cls: 'bot' },
    channelSubscriber: { label: 'Channel Supporter', short: 'SUB', cls: 'channel-sub' },
    altstreamSubscriber: { label: 'Platform Supporter', short: 'SUP', cls: 'platform-sub' }
};

export class ChatRenderer {
    constructor(config, scrollManager, badgeManager, pronounManager, cheermoteManager, thirdPartyEmoteManager = null) {
        this.config = config;
        this.scrollManager = scrollManager;
        this.badgeManager = badgeManager;
        this.pronounManager = pronounManager;
        this.cheermoteManager = cheermoteManager;
        this.thirdPartyEmoteManager = thirdPartyEmoteManager;
        this.chatMessages = document.getElementById('chat-messages');
        // Diagnostics are opt-in per overlay URL. Off by default so nothing can reach
        // a live stream; tests set this directly rather than faking the query string.
        this.debugMode = UIHelpers.getUrlParameter('debug') === '1';
        this.currentBroadcasterId = null;
        this.eventRenderer = new EventRenderer(this);
    }

    /**
     * Set the current broadcaster ID
     */
    setCurrentBroadcasterId(broadcasterId) {
        this.currentBroadcasterId = broadcasterId;
    }

    /**
     * Add a system message to the chat
     */
    addSystemMessage(message, autoRemove = false, removeDelayMs = 3000) {
        // Never render diagnostics on stream. In window mode the message container is
        // the visible surface; in popup mode it is hidden, so the text was invisible
        // anyway. Behind ?debug=1 it renders into whichever container is actually shown.
        // Always log, so the console is a complete record whether or not debug is on.
        console.info('[overlay]', message);
        if (!this.debugMode) return;

        const { container, isPopup } = this._resolveTargetContainer();
        if (!container) {
            console.error("Chat messages container not found for system message.");
            return;
        }

        const messageElement = document.createElement('div');
        messageElement.className = isPopup ? 'popup-message system-message' : 'chat-message system-message';

        if (this.config.showTimestamps) {
            const now = new Date();
            const hours = now.getHours().toString().padStart(2, '0');
            const minutes = now.getMinutes().toString().padStart(2, '0');
            const tsSpan = document.createElement('span');
            tsSpan.className = 'timestamp';
            tsSpan.textContent = `${hours}:${minutes} `;
            messageElement.appendChild(tsSpan);
        }

        const contentSpan = document.createElement('span');
        contentSpan.className = 'message-content';
        contentSpan.textContent = message;
        messageElement.appendChild(contentSpan);

        this._finalizeAppend(messageElement, container, isPopup);

        // autoRemove / removeDelayMs are ignored. They existed so notices would not
        // linger on a live stream, but this code path now only runs under ?debug=1,
        // where a message that vanishes after three seconds hides the very thing you
        // opened debug to read. Window mode still caps the list via limitMessages();
        // popup mode expires items through handlePopupMessage, since stacked popups
        // would otherwise cover the chat. The parameters stay in the signature so the
        // ~24 call sites keep documenting which notices are transient.
    }

    renderSuperChat(data, targetContainer, currentScrollArea) {
        this.eventRenderer.renderSuperChat(data, targetContainer, currentScrollArea);
    }

    renderMembershipEvent(data, targetContainer, currentScrollArea) {
        this.eventRenderer.renderMembershipEvent(data, targetContainer, currentScrollArea);
    }

    /**
     * Render a Twitch native event (sub, resub, gift sub, raid, announcement, etc.)
     * Called from TwitchChatSource.handleUserNotice()
     */
    renderTwitchEvent(data) {
        this.eventRenderer.renderTwitchEvent(data);
    }

    /**
     * Render an AltStream stream event (tip, subscription, shop, redemption, raid_received, follow, shoutout)
     * Called from AltStreamChatSource
     */
    renderAltStreamEvent(data) {
        this.eventRenderer.renderAltStreamEvent(data);
    }

    /**
     * Build compact badge pills for AltStream author roles/badges.
     * @param {Array<string>} badges
     * @returns {HTMLElement|null}
     */
    _createAltStreamBadgeElement(badges) {
        if (!this.config.showBadges || !Array.isArray(badges) || badges.length === 0) return null;
        const container = document.createElement('span');
        container.className = 'badges';
        for (const rawBadge of badges) {
            if (typeof rawBadge !== 'string' || !rawBadge.trim()) continue;
            const key = rawBadge.trim();
            const meta = ALTSTREAM_BADGE_META[key];
            const pill = document.createElement('span');
            const safeSlug = (meta?.cls || key.toLowerCase().replace(/[^a-z0-9_-]/g, '-'));
            pill.className = `altstream-badge altstream-badge--${safeSlug}`;
            pill.textContent = meta ? meta.short : key.toUpperCase();
            pill.title = meta ? meta.label : key;
            pill.setAttribute('aria-label', meta ? meta.label : key);
            container.appendChild(pill);
        }
        return container.hasChildNodes() ? container : null;
    }

    /**
     * Remove every rendered message (window list and popups) that matches a predicate.
     * Matching reads dataset properties directly instead of building CSS selectors
     * from untrusted IDs.
     */
    _removeMessagesWhere(predicate) {
        if (this.chatMessages) {
            for (const el of Array.from(this.chatMessages.children)) {
                if (el !== this.scrollManager?.bottomSentinel && predicate(el)) {
                    el.remove();
                }
            }
            this.scrollManager?.ensureSentinelLast?.();
        }
        const popupMessages = document.getElementById('popup-messages');
        if (popupMessages) {
            for (const el of Array.from(popupMessages.children)) {
                if (predicate(el)) this.removePopup(el);
            }
        }
    }

    /**
     * Remove a specific message by platform and message ID (used for moderation delete events).
     */
    removeMessageById(platform, messageId) {
        if (!platform || messageId === undefined || messageId === null || String(messageId) === '') return;
        const targetId = String(messageId);
        this._removeMessagesWhere(el =>
            el.dataset?.platform === platform && el.dataset?.messageId === targetId);
    }

    /**
     * Remove all messages from one user on one platform (used for bans and timeouts).
     */
    removeMessagesByUser(platform, userId) {
        if (!platform || userId === undefined || userId === null || String(userId) === '') return;
        const targetId = String(userId);
        this._removeMessagesWhere(el =>
            el.dataset?.platform === platform && el.dataset?.userId === targetId);
    }

    /**
     * Remove all messages belonging to a specific platform (e.g. a moderator chat clear),
     * leaving messages from other platforms intact.
     */
    clearPlatformMessages(platform) {
        if (!platform) return;
        this._removeMessagesWhere(el => el.dataset?.platform === platform);
    }

    /**
     * Resolve the target container for appending messages (shared by all render methods)
     * @returns {{ container: HTMLElement|null, isPopup: boolean }}
     */
    _resolveTargetContainer() {
        const isPopup = this.config.chatMode === 'popup';
        if (isPopup) {
            return { container: document.getElementById('popup-messages'), isPopup };
        }
        return { container: this.chatMessages, isPopup };
    }

    /**
     * Append an item to the container and handle scroll/sentinel/popup behavior
     * @param {HTMLElement} itemContainer - The message element to append
     * @param {HTMLElement} container - The target container
     * @param {boolean} isPopup - Whether in popup mode
     */
    _finalizeAppend(itemContainer, container, isPopup) {
        container.appendChild(itemContainer);
        if (isPopup) {
            this.handlePopupMessage(itemContainer, container);
        } else {
            this._glideWindowEntry(itemContainer);
            this.scrollManager.ensureSentinelLast();
            this.limitMessages();
            if (this.scrollManager.autoFollow) {
                this.scrollManager.scrollToBottom();
            }
        }
    }

    /**
     * Add a user message to the chat
     */
    addChatMessage(data) {
        try {
            const stickerUrl = data.sticker ? safeAltStreamUrl(data.sticker.url) : null;
            const hasSticker = stickerUrl !== null;
            const messageText = typeof data.message === 'string' ? data.message : '';
            if (!data.username) return;

            let targetContainer;
            let currentScrollArea;

            if (this.config.chatMode === 'popup') {
                targetContainer = document.getElementById('popup-messages');
                if (!targetContainer) { console.error('Popup messages container not found'); return; }
            } else { // window mode
                targetContainer = this.chatMessages;
                currentScrollArea = this.scrollManager.scrollArea;
                if (!targetContainer) { console.error('Chat messages container not found'); return; }
                if (!currentScrollArea) { console.error('Chat scroll area not found'); }
            }
            if (!targetContainer) { console.error('Target container could not be determined or found.'); return; }

            const eventType = data.eventType || 'chat';
            if (eventType === 'superchat' || eventType === 'supersticker') {
                // Undefined means "not configured yet", which predates the toggle — treat as on.
                if (this.config.showSuperChats !== false) {
                    this.renderSuperChat(data, targetContainer, currentScrollArea);
                }
                return;
            } else if (
                // yt-chat-proxy sends 'membership' for every liveChatMembershipItemRenderer
                eventType === 'membership' ||
                eventType === 'new-member' ||
                eventType === 'member-milestone' ||
                eventType === 'gift-purchase' ||
                eventType === 'gift-received'
            ) {
                if (this.config.showMembershipEvents !== false) {
                    this.renderMembershipEvent(data, targetContainer, currentScrollArea);
                }
                return;
            }

            // Only a plain chat message needs text. Super Stickers, Super Chats
            // without a comment, and new-member notices have none, and the
            // branches above already rendered them.
            if (!messageText && !hasSticker) return;

            if (this.config.hideCommands && messageText.trimStart().startsWith('!')) return;

            const shouldScroll = this.config.chatMode === 'window' && this.scrollManager.autoFollow;
            const messageElement = document.createElement('div');
            const platform = data.platform || 'twitch';
            messageElement.dataset.platform = platform;
            if (data.id !== undefined && data.id !== null && String(data.id) !== '') {
                messageElement.dataset.messageId = String(data.id);
            }
            if (data.userId !== undefined && data.userId !== null && String(data.userId) !== '') {
                messageElement.dataset.userId = String(data.userId);
            }

            if (this.config.chatMode === 'popup') {
                messageElement.className = 'popup-message';
                messageElement.classList.add(this.config.popup?.direction || 'from-bottom');
            } else {
                messageElement.className = 'chat-message';
            }
            if (data.isHighlighted) {
                messageElement.classList.add('highlighted-message');
            }

            if (data.reply && (data.reply.messageAuthorDisplayName || data.reply.messageAuthorChannelName)) {
                const replyAuthor = data.reply.messageAuthorDisplayName || data.reply.messageAuthorChannelName;
                const replyEl = document.createElement('div');
                replyEl.className = 'chat-reply-context';
                replyEl.textContent = `↩ Replying to @${replyAuthor}`;
                messageElement.appendChild(replyEl);
            }

            let timestamp = '';
            if (this.config.showTimestamps) {
                const now = new Date();
                timestamp = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')} `;
            }

            let userColor = data.color || UIHelpers.generateColorFromName(data.username);
            if (this.config.overrideUsernameColors) {
                userColor = this.config.usernameColor;
            }

            // Build node tree dynamically instead of via innerHTML
            const hasBits = !!(data.tags?.bits);
            const contentNodes = this.buildMessageContentDOM(messageText, data.emotes, hasBits, platform);
            const isSingleEmote = !hasSticker && this.checkSingleEmoteNodes(contentNodes);

            if (timestamp) {
                const tsSpan = document.createElement('span');
                tsSpan.className = 'timestamp';
                tsSpan.textContent = timestamp;
                messageElement.appendChild(tsSpan);
            }

            const showPlatformBadges = this.config.showPlatformBadges !== false;
            if (showPlatformBadges) {
                const pBadge = document.createElement('span');
                pBadge.className = `platform-badge platform-${platform}`;
                pBadge.setAttribute('aria-label', platform);
                messageElement.appendChild(pBadge);
            }

            const badgesEl = data.tags?.badges
                ? this.badgeManager.createBadgeElement(data.tags.badges, this.currentBroadcasterId)
                : (Array.isArray(data.altstreamBadges) ? this._createAltStreamBadgeElement(data.altstreamBadges) : null);
            if (badgesEl) messageElement.appendChild(badgesEl);

            if (this.config.showPronouns !== false) {
                if (typeof data.pronouns === 'string' && data.pronouns.trim()) {
                    const pSpan = document.createElement('span');
                    pSpan.className = 'pronoun-badge';
                    pSpan.textContent = data.pronouns.trim();
                    messageElement.appendChild(pSpan);
                } else if (platform === 'twitch') {
                    const cachedPronoun = this.pronounManager?.getPronounDisplay(data.username);
                    if (cachedPronoun) {
                        const pSpan = document.createElement('span');
                        pSpan.className = 'pronoun-badge';
                        pSpan.textContent = cachedPronoun;
                        messageElement.appendChild(pSpan);
                    } else if (this.pronounManager) {
                        const boxId = `msg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
                        const pStub = document.createElement('span');
                        pStub.className = 'pronoun-badge';
                        pStub.id = `pronoun-${boxId}`;
                        pStub.style.display = 'none';
                        messageElement.appendChild(pStub);

                        this.pronounManager.getUserPronoun(data.username).then(pronoun => {
                            if (pronoun) {
                                const el = document.getElementById(`pronoun-${boxId}`);
                                if (el) {
                                    el.textContent = pronoun;
                                    el.style.display = 'inline';
                                }
                            }
                        });
                    }
                }
            }

            const usernameSpan = document.createElement('span');
            usernameSpan.className = 'username';
            usernameSpan.style.color = userColor;
            usernameSpan.textContent = data.isAction ? `${data.username}` : `${data.username}:`;
            messageElement.appendChild(usernameSpan);

            const contentContainer = document.createElement('span');
            contentContainer.className = 'message-content';
            if (data.isAction) {
                contentContainer.classList.add('action-text');
                contentContainer.style.color = userColor;
            }
            contentContainer.appendChild(contentNodes);
            if (hasSticker) {
                const stickerImg = document.createElement('img');
                stickerImg.className = messageText.trim() ? 'chat-sticker' : 'chat-sticker chat-sticker--only';
                stickerImg.src = stickerUrl;
                stickerImg.alt = data.sticker.name || 'Sticker';
                stickerImg.title = data.sticker.name || 'Sticker';
                contentContainer.appendChild(stickerImg);
            }
            messageElement.appendChild(contentContainer);

            // Apply single-emote class if detected
            if (isSingleEmote) {
                messageElement.classList.add('single-emote-message');
            }

            targetContainer.appendChild(messageElement);

            if (this.config.chatMode !== 'popup') {
                this._glideWindowEntry(messageElement);
            }

            // After message added, listen for image loads to adjust scroll if needed
            if (this.config.chatMode !== 'popup' && currentScrollArea && this.scrollManager.isUserScrolledToBottom(currentScrollArea)) {
                const imgs = messageElement.querySelectorAll('img');
                imgs.forEach(img => {
                    if (!img.complete) {
                        img.addEventListener('load', () => this._glideOnContentGrowth(), { once: true });
                        img.addEventListener('error', () => this._glideOnContentGrowth(), { once: true });
                    }
                });
            }

            if (this.config.chatMode !== 'popup') {
                // Keep sentinel as the last element
                this.scrollManager.ensureSentinelLast();
            }

            if (this.config.chatMode === 'popup') {
                this.handlePopupMessage(messageElement, targetContainer);
            } else { // Window mode
                this.limitMessages();
                if (shouldScroll && currentScrollArea) {
                    this.scrollManager.scrollToBottom();
                }
            }
        } catch (error) {
            console.error('Error adding chat message:', error);
        }
    }

    /**
     * Build secure DOM fragment for message content parsing emotes and URLs
     */
    buildMessageContentDOM(message, emotes, hasBits = false, platform = 'twitch') {
        const frag = document.createDocumentFragment();

        let emotePositions = [];
        if (emotes && typeof emotes === 'object') {
            for (const emoteId in emotes) {
                if (!emotes.hasOwnProperty(emoteId)) continue;
                for (const pos of emotes[emoteId]) {
                    if (pos?.includes('-')) {
                        const [s, e] = pos.split('-');
                        const start = parseInt(s, 10);
                        const end = parseInt(e, 10);
                        if (!isNaN(start) && !isNaN(end) && start >= 0 && start <= end && end < message.length) {
                            emotePositions.push({ start, end, id: emoteId });
                        }
                    }
                }
            }
        }
        emotePositions.sort((a, b) => a.start - b.start);

        // Parse cheermotes if the message has bits and we have cheermote data
        let cheermotePositions = [];
        if (hasBits && this.cheermoteManager) {
            cheermotePositions = this.cheermoteManager.parseCheermotes(message);
        }

        // Native emote + cheermote occupied ranges for third-party emote exclusion
        const occupiedRanges = [
            ...emotePositions.map(e => ({ start: e.start, end: e.end })),
            ...cheermotePositions.map(c => ({ start: c.start, end: c.end }))
        ];

        // Parse third-party emotes (BTTV / FFZ / 7TV) if Twitch and enabled
        let thirdPartyPositions = [];
        if (platform === 'twitch' && this.config.thirdPartyEmotes !== false && this.thirdPartyEmoteManager) {
            thirdPartyPositions = this.thirdPartyEmoteManager.parseThirdPartyEmotes(message, occupiedRanges);
        }

        // Merge emote positions, cheermote positions, and third-party emote positions into a unified list
        const allPositions = [
            ...emotePositions.map(e => ({ ...e, type: 'emote' })),
            ...cheermotePositions.map(c => ({ ...c, type: 'cheermote' })),
            ...thirdPartyPositions.map(t => ({ ...t, type: 'thirdparty' }))
        ].sort((a, b) => a.start - b.start);

        // URL detection helper for text segments
        const urlRegex = /(\bhttps?:\/\/[^\s<]+)/g;
        const appendTextWithUrls = (text) => {
            if (!text) return;
            urlRegex.lastIndex = 0;
            let lastIdx = 0;
            let match;
            while ((match = urlRegex.exec(text)) !== null) {
                if (match.index > lastIdx) {
                    frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
                }
                try {
                    const validUrl = new URL(match[0]);
                    if (validUrl.protocol === 'http:' || validUrl.protocol === 'https:') {
                        const a = document.createElement('a');
                        a.href = validUrl.href;
                        a.target = '_blank';
                        a.rel = 'noopener noreferrer';
                        a.textContent = match[0]; // safe
                        frag.appendChild(a);
                    } else {
                        frag.appendChild(document.createTextNode(match[0]));
                    }
                } catch (e) {
                    frag.appendChild(document.createTextNode(match[0]));
                }
                lastIdx = urlRegex.lastIndex;
            }
            if (lastIdx < text.length) {
                frag.appendChild(document.createTextNode(text.slice(lastIdx)));
            }
        };

        if (allPositions.length === 0) {
            // No emotes or cheermotes — just parse URLs
            appendTextWithUrls(message);
        } else {
            let lastIndex = 0;
            let lastEmote = null; // { node: HTMLElement, end: number }

            for (const pos of allPositions) {
                // Skip if this position overlaps with a previous one
                if (pos.start < lastIndex) continue;

                // Check zero-width attach condition
                const isZeroWidthAttach = pos.type === 'thirdparty'
                    && pos.zeroWidth
                    && lastEmote
                    && pos.start === lastEmote.end + 2
                    && message[lastEmote.end + 1] === ' ';

                if (isZeroWidthAttach) {
                    // Attach zero-width emote to preceding emote (swallow separating space)
                    let stackNode;
                    if (lastEmote.node.classList && lastEmote.node.classList.contains('emote-stack')) {
                        stackNode = lastEmote.node;
                    } else {
                        stackNode = document.createElement('span');
                        stackNode.className = 'emote-stack';
                        frag.replaceChild(stackNode, lastEmote.node);
                        stackNode.appendChild(lastEmote.node);
                    }

                    const overlayImg = document.createElement('img');
                    overlayImg.className = 'emote emote-overlay';
                    overlayImg.src = pos.imageUrl;
                    overlayImg.alt = pos.code;
                    overlayImg.title = pos.code;
                    setFallbackSrcs(overlayImg, thirdPartyFallbacks(pos.imageUrl));
                    stackNode.appendChild(overlayImg);

                    lastEmote = { node: stackNode, end: pos.end };
                    lastIndex = pos.end + 1;
                    continue;
                }

                if (pos.start > lastIndex) {
                    const textChunk = message.slice(lastIndex, pos.start);
                    appendTextWithUrls(textChunk);
                    if (textChunk.length > 0) {
                        lastEmote = null;
                    }
                }

                if (pos.type === 'cheermote') {
                    // Render cheermote: animated image + colored bit amount
                    const wrapper = document.createElement('span');
                    wrapper.className = 'cheermote';

                    const img = document.createElement('img');
                    img.className = 'emote cheermote-img';
                    img.src = pos.imageUrl;
                    img.alt = pos.text;
                    img.title = `${pos.prefix} ${pos.bits}`;
                    wrapper.appendChild(img);

                    const bitsSpan = document.createElement('span');
                    bitsSpan.className = 'cheermote-bits';
                    bitsSpan.style.color = pos.color;
                    bitsSpan.textContent = pos.bits;
                    wrapper.appendChild(bitsSpan);

                    frag.appendChild(wrapper);
                    lastEmote = null; // Zero-width cannot attach to cheermotes
                    lastIndex = pos.end + 1;
                } else if (pos.type === 'thirdparty') {
                    const img = document.createElement('img');
                    img.className = 'emote third-party-emote';
                    img.src = pos.imageUrl;
                    img.alt = pos.code;
                    img.title = pos.code;
                    setFallbackSrcs(img, thirdPartyFallbacks(pos.imageUrl));
                    frag.appendChild(img);
                    lastEmote = { node: img, end: pos.end };
                    lastIndex = pos.end + 1;
                } else {
                    // Render native Twitch / YT / AltStream emote
                    const emoteCode = message.substring(pos.start, pos.end + 1);

                    let isYtEmoji = false;
                    const isAltStreamEmote = isAllowedAltStreamUrl(pos.id);
                    if (!isAltStreamEmote && pos.id.startsWith('http')) {
                        try {
                            const emoteUrl = new URL(pos.id);
                            const host = emoteUrl.hostname;
                            if (host === 'youtube.com' || host.endsWith('.youtube.com') ||
                                host === 'ytimg.com' || host.endsWith('.ytimg.com') ||
                                host === 'google.com' || host.endsWith('.google.com') ||
                                host === 'ggpht.com' || host.endsWith('.ggpht.com') ||
                                host === 'gstatic.com' || host.endsWith('.gstatic.com')) {
                                isYtEmoji = true;
                            }
                        } catch (e) {}
                    }

                    const img = document.createElement('img');
                    img.className = 'emote';
                    if (isYtEmoji) {
                        img.classList.add('yt-emoji');
                        img.src = pos.id;
                        img.alt = emoteCode;
                        img.title = emoteCode;
                        frag.appendChild(img);
                        lastEmote = null;
                    } else if (isAltStreamEmote) {
                        img.classList.add('altstream-emote');
                        img.src = pos.id;
                        img.alt = emoteCode;
                        img.title = emoteCode;
                        frag.appendChild(img);
                        lastEmote = null;
                    } else if (!pos.id.startsWith('http')) {
                        const baseUrl = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(pos.id)}/default/dark`;
                        img.src = `${baseUrl}/3.0`;
                        setFallbackSrcs(img, [`${baseUrl}/2.0`, `${baseUrl}/1.0`]);
                        img.alt = emoteCode;
                        img.title = emoteCode;
                        frag.appendChild(img);
                        lastEmote = { node: img, end: pos.end };
                    } else {
                        frag.appendChild(document.createTextNode(emoteCode));
                        lastEmote = null;
                    }
                    lastIndex = pos.end + 1;
                }
            }
            if (lastIndex < message.length) {
                appendTextWithUrls(message.slice(lastIndex));
            }
        }

        return frag;
    }

    /**
     * Check if message content nodes contain only a single emote
     */
    checkSingleEmoteNodes(frag) {
        if (!this.config.enlargeSingleEmotes) return false;
        let hasOneEmote = false;
        let hasText = false;
        for (const child of frag.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
                if (child.textContent.trim() !== '') hasText = true;
            } else if (child.nodeName.toLowerCase() === 'img' && child.classList.contains('emote')) {
                if (hasOneEmote) return false;
                hasOneEmote = true;
            } else if (child.nodeName.toLowerCase() === 'span' && child.classList.contains('emote-stack')) {
                if (hasOneEmote) return false;
                const children = Array.from(child.childNodes);
                if (children.length === 0 || !children.every(c => c.nodeName.toLowerCase() === 'img' && c.classList.contains('emote'))) {
                    return false;
                }
                hasOneEmote = true;
            } else {
                return false;
            }
        }
        return hasOneEmote && !hasText;
    }

    /**
     * Handle popup message animation and removal
     */
    handlePopupMessage(messageElement, targetContainer) {
        void messageElement.offsetWidth; // Force reflow for transition
        this._animatePopupEntry(messageElement);
        messageElement.classList.add('visible');

        // Limit popup messages
        const popupMsgs = Array.from(targetContainer.querySelectorAll('.popup-message:not([data-removing])'));
        const maxMessages = this.config.popup?.maxMessages;
        if (popupMsgs.length > maxMessages && maxMessages > 0) {
            try {
                const removeCount = popupMsgs.length - maxMessages;
                for (let i = 0; i < removeCount; i++) {
                    this.removePopup(popupMsgs[i]);
                }
            } catch (err) { console.error('Error removing excess popup messages:', err); }
        }

        // Auto-remove timer
        const duration = (this.config.popup?.duration || 5) * 1000;
        if (duration > 0 && duration < 60000) { // Validate duration
            messageElement._expiryTimer = setTimeout(() => this.removePopup(messageElement), duration);
        }
    }

    _animatePopupEntry(el) {
        if (motionDisabled(el)) return;
        const h = el.offsetHeight;
        if (!h) return;

        el.style.overflow = 'hidden';
        const anim = el.animate([
            { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', offset: 0 }
        ], { duration: ENTRY_MS, easing: 'ease-out' });

        const onFinish = () => {
            el.style.overflow = '';
        };

        anim.onfinish = onFinish;
        anim.oncancel = onFinish;
    }

    /**
     * Glide the whole window-mode message list when new content pushes it up.
     * Animating the newcomer's height forces layout + scroll re-pinning every
     * frame (visible jitter); instead, pin the scroller to the bottom once,
     * offset the list downward by the added height, and let the compositor
     * animate the offset back to zero.
     */
    _glideWindowBy(offsetPx) {
        const container = this.chatMessages;
        const scroller = this.scrollManager?.scrollArea;
        if (!container || !scroller || !offsetPx) return false;
        if (motionDisabled(container)) return false;

        // Pin scroll and apply the offset in the same synchronous block so no
        // intermediate state is ever painted
        this.scrollManager.setScrollTop(scroller, scroller.scrollHeight);

        let start = offsetPx;
        if (this._glideAnim) {
            // A glide is already running (message burst): continue from the
            // list's current visual offset instead of snapping
            const current = getComputedStyle(container).transform;
            if (current && current !== 'none') {
                try { start += new DOMMatrixReadOnly(current).m42; } catch (e) { /* keep start */ }
            }
            this._glideAnim.cancel();
        }

        const anim = container.animate([
            { transform: `translateY(${start}px)` },
            { transform: 'translateY(0px)' }
        ], { duration: ENTRY_MS, easing: 'ease-out' });

        const clear = () => { if (this._glideAnim === anim) this._glideAnim = null; };
        anim.onfinish = clear;
        anim.oncancel = clear;
        this._glideAnim = anim;
        return true;
    }

    _glideWindowEntry(el) {
        if (this.config.chatMode === 'popup') return;
        if (!this.scrollManager?.autoFollow) return;
        const marginBottom = parseFloat(getComputedStyle(el).marginBottom) || 0;
        this._glideWindowBy(el.offsetHeight + marginBottom);
    }

    /**
     * Late content growth (e.g. an emote image finishing its load) pushes the
     * pinned scroll away from the bottom; glide over the gap instead of the
     * instant re-pin jump.
     */
    _glideOnContentGrowth() {
        if (this.config.chatMode === 'popup' || !this.scrollManager?.autoFollow) return;
        const scroller = this.scrollManager.scrollArea;
        if (!scroller) return;
        const gap = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
        if (!(gap > 1 && this._glideWindowBy(gap))) {
            this.scrollManager.stickToBottomSoon();
        }
    }

    removePopup(el) {
        if (el.dataset.removing) return;
        el.dataset.removing = 'true';

        if (el._expiryTimer) {
            clearTimeout(el._expiryTimer);
            el._expiryTimer = null;
        }

        el.classList.remove('visible');
        void el.offsetWidth; // Force reflow
        el.classList.add('removing');

        if (motionDisabled(el)) {
            if (el.parentNode) el.remove();
            return;
        }

        el.style.overflow = 'hidden';
        const anim = el.animate([
            { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' }
        ], { duration: EXIT_MS, easing: 'ease-out', fill: 'forwards' });

        const finish = () => {
            if (el.parentNode) el.remove();
        };

        anim.onfinish = finish;
        anim.oncancel = finish;
        setTimeout(finish, EXIT_MS + 100);
    }

    /**
     * Limit the number of messages displayed in window mode
     */
    limitMessages() {
        if (!this.chatMessages) return;
        const max = this.config.maxMessages || 50;

        const scroller = this.scrollManager.scrollArea;
        const wasAtBottom = this.scrollManager.isUserScrolledToBottom(scroller);
        let distanceFromBottom = 0;
        if (scroller) {
            distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        }

        // Collect non-pinned, non-sentinel children to consider for removal
        const pinnedSelector = '.superchat-message';
        const candidates = Array.from(this.chatMessages.children)
            .filter(el => el !== this.scrollManager.bottomSentinel)
            .filter(el => !el.matches(pinnedSelector));

        while (candidates.length > max) {
            const oldest = candidates.shift();
            oldest.remove();
        }

        // Keep sentinel last
        this.scrollManager.ensureSentinelLast();

        // Restore scroll on next frame after layout settles
        if (scroller) {
            requestAnimationFrame(() => {
                if (wasAtBottom && this.scrollManager.autoFollow) {
                    this.scrollManager.setScrollTop(scroller, scroller.scrollHeight);
                } else {
                    this.scrollManager.setScrollTop(scroller, Math.max(0, scroller.scrollHeight - scroller.clientHeight - distanceFromBottom));
                }
            });
        }
    }

    /**
     * Clear all messages
     */
    clearMessages() {
        if (this.chatMessages) {
            while (this.chatMessages.firstChild) {
                this.chatMessages.removeChild(this.chatMessages.firstChild);
            }
            this.scrollManager.ensureSentinelLast();
        }
    }
}
