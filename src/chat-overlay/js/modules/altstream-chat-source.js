import { ChatSource } from './chat-source.js';
import { UIHelpers } from './ui-helpers.js';

export const ALTSTREAM_ORIGIN = 'https://altstream.online';
export const ALTSTREAM_MEDIA_HOSTS = new Set(['altstream.online', 'media.altstream.online']);
export const ALTSTREAM_TOKEN_PATTERN = /^as_bot_[A-Za-z0-9]{16,128}$/;
export const ALTSTREAM_CHANNEL_PATTERN = /^[a-z0-9_-]{1,64}$/;

// AltStream sends no response headers until its first keepalive ping.
// That took about 18 seconds for an offline channel on 2026-12-04.
const CONNECT_TIMEOUT_MS = 40000;
const STALL_TIMEOUT_MS = 45000;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30000;
const EMOTES_TTL_MS = 15 * 60 * 1000;
const MAX_AUTHOR_EMOTE_CHANNELS = 50;
const MAX_CONCURRENT_AUTHOR_FETCHES = 4;
const MAX_SEEN_IDS = 2000;
const TRIM_SEEN_IDS = 500;
const INLINE_EMOTE_RE = /:([A-Za-z0-9_-]{2,64}):/g;

const BADGE_PRIORITY = [
    'broadcaster',
    'staff',
    'moderator',
    'bot',
    'channelSubscriber',
    'altstreamSubscriber'
];

/**
 * Validate a candidate AltStream bot token shape without logging or storing invalid values.
 * @param {string} token
 * @returns {boolean}
 */
export function isValidBotToken(token) {
    return typeof token === 'string' && ALTSTREAM_TOKEN_PATTERN.test(token.trim());
}

/**
 * Resolve and allowlist an AltStream emote or sticker URL.
 * Relative `/...` paths are resolved against `https://altstream.online`.
 * Only HTTPS URLs on `altstream.online` or `media.altstream.online` are accepted.
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function resolveAltStreamMediaUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;

    // Reject protocol-relative URLs like //evil.com/...
    if (trimmed.startsWith('//')) return null;

    const candidate = trimmed.startsWith('/') ? `${ALTSTREAM_ORIGIN}${trimmed}` : trimmed;
    try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== 'https:') return null;
        if (!ALTSTREAM_MEDIA_HOSTS.has(parsed.hostname.toLowerCase())) return null;
        return parsed.href;
    } catch {
        return null;
    }
}

/**
 * Parse a channel username or altstream.online URL into a normalized lowercase login.
 * Rejects spoofed URLs whose hostname is not altstream.online / www.altstream.online.
 * @param {string} input
 * @returns {string}
 */
export function parseAltStreamChannel(input) {
    if (typeof input !== 'string') return '';
    let raw = input.trim();
    if (!raw) return '';

    const looksLikeUrl = /^https?:\/\//i.test(raw) || raw.includes('/');
    if (looksLikeUrl) {
        try {
            const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
            const host = url.hostname.toLowerCase();
            if (host !== 'altstream.online' && host !== 'www.altstream.online') {
                return '';
            }
            const firstSegment = url.pathname.split('/').filter(Boolean)[0] || '';
            raw = firstSegment;
        } catch {
            return '';
        }
    }

    if (raw.startsWith('@')) {
        raw = raw.slice(1);
    }

    const normalized = raw.trim().toLowerCase();
    return ALTSTREAM_CHANNEL_PATTERN.test(normalized) ? normalized : '';
}

function tokenStorageKey(sceneName = 'default') {
    return `altstreamBotToken-${sceneName || 'default'}`;
}

/**
 * Read the local-only AltStream bot token for a scene from localStorage.
 * Never persisted in scene configs or synced to Firestore.
 * @param {string} [sceneName='default']
 * @returns {string}
 */
export function getStoredBotToken(sceneName = 'default') {
    try {
        const val = localStorage.getItem(tokenStorageKey(sceneName));
        return typeof val === 'string' ? val.trim() : '';
    } catch {
        return '';
    }
}

/**
 * Persist a local-only AltStream bot token in localStorage and report status.
 * @param {string} [sceneName='default']
 * @param {string} [rawToken='']
 * @returns {{ status: 'empty' | 'saved' | 'invalid' | 'storage_error', token: string }}
 */
export function saveBotTokenResult(sceneName = 'default', rawToken = '') {
    const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!trimmed) return { status: 'empty', token: '' };
    if (!isValidBotToken(trimmed)) return { status: 'invalid', token: '' };
    try {
        localStorage.setItem(tokenStorageKey(sceneName), trimmed);
        return { status: 'saved', token: trimmed };
    } catch {
        return { status: 'storage_error', token: '' };
    }
}

/**
 * Persist a local-only AltStream bot token in localStorage.
 * Returns true if saved, false if empty, invalid, or storage failed.
 * @param {string} sceneName
 * @param {string} token
 * @returns {boolean}
 */
export function saveStoredBotToken(sceneName = 'default', token = '') {
    return saveBotTokenResult(sceneName, token).status === 'saved';
}

/**
 * Clear any inline validation error on the AltStream bot token input.
 * @param {HTMLInputElement|null} tokenInput
 * @param {HTMLElement|null} errorEl
 */
export function clearAltStreamTokenError(tokenInput, errorEl) {
    if (errorEl) {
        errorEl.textContent = '';
        errorEl.hidden = true;
    }
    tokenInput?.removeAttribute('aria-invalid');
}

/**
 * Validate and persist a pending AltStream bot token from its input element,
 * updating inline validation feedback on failure.
 * @param {HTMLInputElement|null} tokenInput
 * @param {HTMLElement|null} errorEl
 * @param {HTMLDetailsElement|null} detailsEl
 * @param {string} [sceneName='default']
 * @returns {{ status: 'empty' | 'saved' | 'invalid' | 'storage_error', token: string }}
 */
export function persistAltStreamTokenInput(tokenInput, errorEl, detailsEl, sceneName = 'default') {
    const raw = tokenInput?.value || '';
    const result = saveBotTokenResult(sceneName, raw);
    if (result.status === 'saved') {
        clearAltStreamTokenError(tokenInput, errorEl);
        if (tokenInput) {
            tokenInput.value = '';
            tokenInput.placeholder = 'Saved in this browser';
        }
    } else if (result.status === 'empty') {
        clearAltStreamTokenError(tokenInput, errorEl);
    } else {
        const message = result.status === 'invalid'
            ? 'Bot token must start with as_bot_ and contain 16 to 128 letters or numbers.'
            : 'Could not save the token in this browser.';
        if (errorEl) {
            errorEl.textContent = message;
            errorEl.hidden = false;
        }
        tokenInput?.setAttribute('aria-invalid', 'true');
        if (detailsEl) detailsEl.open = true;
    }
    return result;
}

/**
 * Remove the local-only AltStream bot token for a scene.
 * @param {string} [sceneName='default']
 */
export function clearStoredBotToken(sceneName = 'default') {
    try {
        localStorage.removeItem(tokenStorageKey(sceneName));
    } catch {
        // Ignore storage restrictions
    }
}

/**
 * Parse an HTTP Retry-After header value into milliseconds.
 * @param {string|null} headerValue
 * @returns {number}
 */
export function parseRetryAfterMs(headerValue) {
    if (!headerValue || typeof headerValue !== 'string') return 0;
    const trimmed = headerValue.trim();
    if (!trimmed) return 0;
    if (/^\d+$/.test(trimmed)) {
        const secs = parseInt(trimmed, 10);
        return secs > 0 ? secs * 1000 : 0;
    }
    const targetMs = Date.parse(trimmed);
    if (!Number.isNaN(targetMs)) {
        const diff = targetMs - Date.now();
        return diff > 0 ? diff : 0;
    }
    return 0;
}

/**
 * Split an SSE `data` payload into valid JSON event objects (handles single object or array).
 * @param {string} data
 * @returns {Array<Object>}
 */
export function splitSSEDataObjects(data) {
    if (typeof data !== 'string') return [];
    const trimmed = data.trim();
    if (!trimmed) return [];
    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            return parsed.filter(item => item && typeof item === 'object' && !Array.isArray(item));
        }
        if (parsed && typeof parsed === 'object') {
            return [parsed];
        }
    } catch {
        // Ignore malformed non-JSON data blocks
    }
    return [];
}

/**
 * Normalize an AltStream author's badges and roles into an ordered, deduplicated badge list.
 * @param {Object} author
 * @returns {Array<string>}
 */
export function normalizeAltStreamBadges(author) {
    if (!author || typeof author !== 'object') return [];
    const found = new Set();

    if (Array.isArray(author.badges)) {
        for (const badge of author.badges) {
            if (typeof badge === 'string' && badge.trim()) {
                found.add(badge.trim());
            }
        }
    }

    const roles = author.roles && typeof author.roles === 'object' ? author.roles : {};
    if (roles.broadcaster) found.add('broadcaster');
    if (roles.staff) found.add('staff');
    if (roles.moderator) found.add('moderator');
    if (roles.isBot || author.isBot) found.add('bot');
    if (roles.channelSubscriber) found.add('channelSubscriber');
    if (roles.altstreamSubscriber) found.add('altstreamSubscriber');

    const ordered = [];
    for (const key of BADGE_PRIORITY) {
        if (found.has(key)) {
            ordered.push(key);
            found.delete(key);
        }
    }
    for (const extra of found) {
        ordered.push(extra);
    }
    return ordered;
}

// Event types whose fields sit at the top level of the event.
const FLAT_EVENT_TYPES = new Set(['message', 'reply', 'highlight', 'delete', 'clear', 'follow']);
// Extra names for the nested detail object, by event type.
const EVENT_DETAIL_ALIASES = {
    raid_received: ['raid', 'raidReceived']
};

/**
 * Lift the nested detail object of an AltStream alert event to the top level.
 * A live V2 `redemption` event holds its fields in `ev.redemption`
 * (`from`, `rewardName`, `cost`, `pointsName`). The V2 documentation has no
 * samples for the other alert types, so the same shape is assumed for them:
 * an object named after the type, or `data` as in V1.
 * Top-level `id`, `type` and `author` are kept.
 * @param {string} type
 * @param {Object} ev
 * @returns {Object}
 */
export function flattenAltStreamEvent(type, ev) {
    if (!ev || typeof ev !== 'object' || FLAT_EVENT_TYPES.has(type)) return ev;
    const keys = [type, ...(EVENT_DETAIL_ALIASES[type] || []), 'data'];
    for (const key of keys) {
        const detail = ev[key];
        if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
            const flat = { ...ev, ...detail, id: ev.id, type: ev.type };
            if (ev.author !== undefined) flat.author = ev.author;
            return flat;
        }
    }
    return ev;
}

function formatMoney(amount, currency) {
    if (amount === null || amount === undefined || amount === '') return '';
    const str = String(amount).trim();
    if (!str) return '';
    // If already has a currency symbol prefix, keep as-is
    if (/^[^0-9.-]/.test(str)) return str;
    if (currency && typeof currency === 'string') {
        const upper = currency.trim().toUpperCase();
        if (upper === 'USD') return `$${str}`;
        return `${upper} ${str}`;
    }
    return `$${str}`;
}

export class AltStreamChatSource extends ChatSource {
    constructor(configManager, chatRenderer) {
        super();
        this.configManager = configManager;
        this.chatRenderer = chatRenderer;
        this.channel = '';
        this.isConnecting = false;
        this.status = false;
        this.isExplicitDisconnect = false;
        this.abortController = null;
        this.reconnectTimeout = null;
        this.reconnectFailures = 0;
        this.connectTimeout = null;
        this.stallTimeout = null;
        this.lastEventID = '';
        this.seenIds = new Set();
        this._connectionSeq = 0;

        // Emote caches (lowercase emote name -> { name, url })
        this.channelEmotes = new Map();
        this.channelEmotesFetchedFor = '';
        this.channelEmotesFetchedAt = 0;
        this._channelEmotesPromise = null;
        this._channelEmotesPromiseFor = '';
        this.globalEmotes = new Map();
        this.globalEmotesFetchedAt = 0;
        this._globalEmotesPromise = null;
        this.authorEmoteCache = new Map(); // channel -> Map<lowerName, { name, url }> (LRU-ordered)
        this.pendingAuthorFetches = new Set();
    }

    _getSceneName() {
        try {
            return UIHelpers.getUrlParameter('scene') || 'default';
        } catch {
            return 'default';
        }
    }

    async connect(target, { isRetry = false, botToken = null } = {}) {
        const cleanChannel = parseAltStreamChannel(target);
        if (!cleanChannel) {
            this.chatRenderer?.addSystemMessage('Please enter a valid AltStream username or channel URL.', true);
            if (!this.isActive()) {
                this.emitConnectionChange(false, '', 'error');
            }
            return;
        }

        if (this.isConnecting && this.channel === cleanChannel) return;
        if (this.status && this.channel === cleanChannel && !isRetry) return;
        if (!isRetry) this.reconnectFailures = 0;

        const channelChanged = this.channel !== cleanChannel;
        this._clearTimers();
        this._abortCurrentStream();
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }

        if (channelChanged) {
            this.lastEventID = '';
            this.seenIds.clear();
            this.channelEmotes.clear();
            this.channelEmotesFetchedFor = '';
            this.channelEmotesFetchedAt = 0;
            this._channelEmotesPromise = null;
            this._channelEmotesPromiseFor = '';
            this.authorEmoteCache.clear();
            this.pendingAuthorFetches.clear();
        }

        const seq = ++this._connectionSeq;
        this.channel = cleanChannel;
        this.isExplicitDisconnect = false;
        this.isConnecting = true;
        this.status = false;

        this.chatRenderer?.addSystemMessage(`Connecting to AltStream: ${this.channel}...`, true);
        this.emitConnectionChange(false, this.channel, isRetry ? 'reconnecting' : 'connecting', this.reconnectFailures);

        const sceneName = this._getSceneName();
        this.configManager?.updateConfig('lastAltStreamChannel', this.channel);
        this.configManager?.saveLastAltStreamChannelOnly?.(this.channel, sceneName);

        // Kick off non-blocking emote loading
        this._fetchChannelEmotes(this.channel).catch(() => {});
        this._fetchGlobalEmotes().catch(() => {});

        const token = typeof botToken === 'string' && botToken.trim()
            ? botToken.trim()
            : getStoredBotToken(sceneName);

        await this._openStream(seq, this.channel, token);
    }

    async _openStream(seq, channel, token) {
        const controller = new AbortController();
        this.abortController = controller;

        // AltStream's CORS preflight allows only Content-Type, Authorization,
        // X-Dock-Ticket and Last-Event-ID. Any other non-safelisted request
        // header (such as Cache-Control) makes the browser block the stream.
        const headers = {
            'Accept': 'text/event-stream'
        };
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }
        if (this.lastEventID) {
            headers['Last-Event-ID'] = this.lastEventID;
        }

        const isStale = () => seq !== this._connectionSeq || this.isExplicitDisconnect;
        let connectTimedOut = false;
        let stalledOut = false;
        this.connectTimeout = setTimeout(() => {
            if (isStale()) return;
            connectTimedOut = true;
            controller.abort();
        }, CONNECT_TIMEOUT_MS);

        const resetStallTimer = () => {
            if (isStale()) return;
            if (this.connectTimeout) {
                clearTimeout(this.connectTimeout);
                this.connectTimeout = null;
            }
            if (this.stallTimeout) clearTimeout(this.stallTimeout);
            this.stallTimeout = setTimeout(() => {
                if (isStale()) return;
                stalledOut = true;
                controller.abort();
            }, STALL_TIMEOUT_MS);
        };

        const streamUrl = `${ALTSTREAM_ORIGIN}/api/v2/chat/stream?channel=${encodeURIComponent(channel)}`;

        try {
            const response = await fetch(streamUrl, {
                method: 'GET',
                headers,
                cache: 'no-store',
                signal: controller.signal
            });

            if (seq !== this._connectionSeq || this.isExplicitDisconnect) return;

            if (!response.ok) {
                this._clearTimers();
                this.isConnecting = false;
                this.status = false;
                this.abortController = null;

                if (response.status === 401 || response.status === 403) {
                    this.chatRenderer?.addSystemMessage(
                        `AltStream: Login required for ${channel}. Add a bot token in Settings.`,
                        true
                    );
                    this.emitConnectionChange(false, channel, 'auth_error');
                    return;
                }

                if (response.status === 404) {
                    this.chatRenderer?.addSystemMessage(`AltStream channel "${channel}" was not found.`, true);
                    this.emitConnectionChange(false, channel, 'error');
                    return;
                }

                const retryAfterMs = response.status === 429
                    ? parseRetryAfterMs(response.headers?.get?.('Retry-After'))
                    : 0;
                this._scheduleReconnect(seq, retryAfterMs);
                return;
            }

            if (!response.body || typeof response.body.getReader !== 'function') {
                throw new Error('AltStream SSE stream response has no readable body');
            }

            // Stream opened
            this.isConnecting = false;
            this.status = true;
            this.reconnectFailures = 0;
            resetStallTimer();
            this.emitConnectionChange(true, channel, 'connected');
            this.chatRenderer?.addSystemMessage(`Connected to AltStream: ${channel}`, true);

            await this._readSSEStream(response.body, seq, resetStallTimer);

            if (seq !== this._connectionSeq || this.isExplicitDisconnect) return;

            // Stream closed cleanly by server -> reconnect
            this._clearTimers();
            this.status = false;
            this.abortController = null;
            this._scheduleReconnect(seq);
        } catch (err) {
            if (seq !== this._connectionSeq || this.isExplicitDisconnect) return;

            this._clearTimers();
            this.isConnecting = false;
            this.status = false;
            this.abortController = null;

            if (connectTimedOut) {
                console.warn('[AltStream] stream connect timed out; reconnecting');
            } else if (stalledOut) {
                console.warn('[AltStream] stream stalled (no keepalive); reconnecting');
            } else if (err?.name !== 'AbortError') {
                console.warn('[AltStream] stream error:', err?.message || err);
            }

            this._scheduleReconnect(seq);
        }
    }

    async _readSSEStream(body, seq, onLine) {
        const reader = body.getReader();
        const decoder = new TextDecoder('utf-8');
        const isStale = () => seq !== this._connectionSeq || this.isExplicitDisconnect;
        let buffer = '';
        let eventName = '';
        let eventId = '';
        let hasEventId = false;
        let dataLines = [];
        let firstLine = true;

        const dispatchBlock = () => {
            if (isStale()) return;
            if (dataLines.length === 0) {
                if (hasEventId) {
                    this.lastEventID = eventId;
                }
                eventName = '';
                eventId = '';
                hasEventId = false;
                return;
            }
            const data = dataLines.join('\n');
            const ev = {
                id: eventId,
                hasId: hasEventId,
                event: eventName,
                data
            };
            eventName = '';
            eventId = '';
            hasEventId = false;
            dataLines = [];
            this._handleSSEBlock(ev);
        };

        const processLine = (rawLine) => {
            if (isStale()) return;
            onLine();
            let line = rawLine;
            if (firstLine) {
                firstLine = false;
                if (line.charCodeAt(0) === 0xfeff) {
                    line = line.slice(1);
                }
            }
            if (line === '') {
                dispatchBlock();
                return;
            }
            if (line.startsWith(':')) {
                // Keepalive comment (e.g. ": ping")
                return;
            }
            const colonIdx = line.indexOf(':');
            let field;
            let value;
            if (colonIdx === -1) {
                field = line;
                value = '';
            } else {
                field = line.slice(0, colonIdx);
                value = line.slice(colonIdx + 1);
                if (value.startsWith(' ')) value = value.slice(1);
            }

            switch (field) {
                case 'event':
                    eventName = value;
                    break;
                case 'data':
                    dataLines.push(value);
                    break;
                case 'id':
                    if (!value.includes('\0')) {
                        eventId = value;
                        hasEventId = true;
                    }
                    break;
                default:
                    break;
            }
        };

        const drainLines = (final = false) => {
            if (isStale()) return;
            let start = 0;
            for (let i = 0; i < buffer.length && !isStale(); i++) {
                const ch = buffer[i];
                if (ch === '\n') {
                    processLine(buffer.slice(start, i));
                    start = i + 1;
                } else if (ch === '\r') {
                    if (i + 1 < buffer.length && buffer[i + 1] === '\n') {
                        processLine(buffer.slice(start, i));
                        i += 1;
                        start = i + 1;
                    } else if (i + 1 < buffer.length || final) {
                        processLine(buffer.slice(start, i));
                        start = i + 1;
                    } else {
                        // Wait for next chunk to distinguish \r vs \r\n
                        break;
                    }
                }
            }
            buffer = buffer.slice(start);
        };

        try {
            while (!isStale()) {
                const { value, done } = await reader.read();
                if (isStale()) break;
                if (done) {
                    buffer += decoder.decode();
                    drainLines(true);
                    // Spec: incomplete event at EOF without a terminating blank line
                    // is discarded; do not flush an unterminated trailing fragment.
                    break;
                }
                buffer += decoder.decode(value, { stream: true });
                drainLines(false);
            }
        } finally {
            try {
                reader.releaseLock();
            } catch {
                // Ignore
            }
        }
    }

    _handleSSEBlock(ev) {
        const objects = splitSSEDataObjects(ev.data);
        if (objects.length === 0) {
            if (ev.hasId) {
                this.lastEventID = ev.id;
            }
            return;
        }

        for (const obj of objects) {
            const type = typeof obj.type === 'string' && obj.type.trim()
                ? obj.type.trim()
                : (ev.event || 'unknown');

            const jsonId = obj.id !== undefined && obj.id !== null ? String(obj.id) : '';
            let id = jsonId;
            if (ev.id && objects.length === 1) {
                id = id || ev.id;
            }
            if (ev.hasId) {
                this.lastEventID = ev.id;
            } else if (jsonId) {
                this.lastEventID = jsonId;
            }

            if (id) {
                const dedupKey = `${type}\0${id}`;
                if (this.seenIds.has(dedupKey)) {
                    continue;
                }
                this.seenIds.add(dedupKey);
                if (this.seenIds.size > MAX_SEEN_IDS) {
                    const trimmed = [...this.seenIds].slice(TRIM_SEEN_IDS);
                    this.seenIds = new Set(trimmed);
                }
            }

            this._dispatchEvent(type, obj, id);
        }
    }

    _dispatchEvent(type, rawEvent, eventId) {
        const ev = flattenAltStreamEvent(type, rawEvent);
        const author = ev.author && typeof ev.author === 'object' ? ev.author : {};
        const authorChannel = typeof author.channelName === 'string' ? author.channelName.trim().toLowerCase() : '';

        switch (type) {
            case 'message':
            case 'reply':
            case 'highlight': {
                const username = author.displayName || author.channelName || 'Anonymous';
                const text = typeof ev.message?.text === 'string'
                    ? ev.message.text
                    : (typeof ev.text === 'string' ? ev.text : '');
                const stickerUrl = resolveAltStreamMediaUrl(ev.message?.sticker?.url || ev.sticker?.url);
                const sticker = stickerUrl
                    ? { url: stickerUrl, name: ev.message?.sticker?.name || ev.sticker?.name || 'Sticker' }
                    : null;

                if (!text && !sticker) return;

                const pronouns = typeof author.pronouns === 'string' && author.pronouns.trim()
                    ? author.pronouns.trim()
                    : null;
                const altstreamBadges = normalizeAltStreamBadges(author);
                const emotes = this._extractInlineEmotes(text, authorChannel);

                let reply = null;
                if (ev.reply && typeof ev.reply === 'object') {
                    const replyName = ev.reply.messageAuthorDisplayName || ev.reply.messageAuthorChannelName;
                    if (replyName) {
                        reply = {
                            messageId: ev.reply.messageId ? String(ev.reply.messageId) : '',
                            messageAuthorDisplayName: replyName
                        };
                    }
                }

                this.chatRenderer?.addChatMessage({
                    platform: 'altstream',
                    id: ev.message?.id ? String(ev.message.id) : (eventId || ''),
                    username,
                    message: text,
                    color: typeof author.color === 'string' && author.color ? author.color : null,
                    pronouns,
                    altstreamBadges,
                    emotes,
                    sticker,
                    reply,
                    isHighlighted: type === 'highlight' || !!ev.isHighlighted,
                    tags: {}
                });
                break;
            }

            case 'tip': {
                const name = ev.from?.displayName || (typeof ev.from === 'string' ? ev.from : '') || ev.supporterName || author.displayName || ev.username || 'Someone';
                const amount = ev.amountFormatted || formatMoney(ev.amount, ev.currency);
                const userMessage = typeof ev.message === 'string'
                    ? ev.message
                    : (typeof ev.message?.text === 'string' ? ev.message.text : '');
                const emotes = this._extractInlineEmotes(userMessage, authorChannel);
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'tip',
                    icon: 'heart',
                    text: `${name} tipped${amount ? ` ${amount}` : ' on Ko-fi'}!`,
                    userMessage,
                    emotes
                });
                break;
            }

            case 'subscription': {
                const name = author.displayName || ev.from?.displayName || (typeof ev.from === 'string' ? ev.from : '') || ev.subscriber?.displayName || ev.username || 'Someone';
                const tier = ev.tierName || ev.tier || ev.plan || '';
                const userMessage = typeof ev.message === 'string'
                    ? ev.message
                    : (typeof ev.message?.text === 'string' ? ev.message.text : '');
                const emotes = this._extractInlineEmotes(userMessage, authorChannel);
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'subscription',
                    icon: 'star',
                    text: `${name} subscribed${tier ? ` (${tier})` : ''}!`,
                    userMessage,
                    emotes
                });
                break;
            }

            case 'shop': {
                const name = ev.from?.displayName || (typeof ev.from === 'string' ? ev.from : '') || ev.buyerName || author.displayName || ev.username || 'Someone';
                const item = ev.itemName || ev.item || '';
                const amount = ev.amountFormatted || formatMoney(ev.amount, ev.currency);
                const userMessage = typeof ev.message === 'string'
                    ? ev.message
                    : (typeof ev.message?.text === 'string' ? ev.message.text : '');
                const emotes = this._extractInlineEmotes(userMessage, authorChannel);
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'shop',
                    icon: 'shopping-bag',
                    text: `${name} ordered${item ? ` ${item}` : ' from the shop'}${amount ? ` (${amount})` : ''}!`,
                    userMessage,
                    emotes
                });
                break;
            }

            case 'redemption': {
                const user = ev.from?.displayName || ev.from?.channelName || ev.user?.displayName || ev.user?.username || author.displayName || ev.username || 'Someone';
                const rewardName = ev.rewardName || ev.reward?.name || ev.reward?.title || 'a reward';
                const cost = ev.rewardCost ?? ev.cost ?? ev.reward?.cost;
                const pointsName = typeof ev.pointsName === 'string' && ev.pointsName.trim()
                    ? ev.pointsName.trim()
                    : 'pts';
                const userInput = typeof ev.userInput === 'string'
                    ? ev.userInput
                    : (typeof ev.message?.text === 'string' ? ev.message.text : '');
                const emotes = this._extractInlineEmotes(userInput, authorChannel);
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'redemption',
                    icon: 'sparkles',
                    text: `${user} redeemed ${rewardName}${cost !== undefined && cost !== null ? ` (${cost} ${pointsName})` : ''}!`,
                    userMessage: userInput,
                    emotes
                });
                break;
            }

            case 'raid_received': {
                const raider = ev.raider?.displayName || ev.raider?.channelName || ev.from?.displayName || (typeof ev.from === 'string' ? ev.from : '') || author.displayName || ev.username || 'Someone';
                const viewers = ev.viewers ?? ev.viewerCount ?? ev.partySize;
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'raid_received',
                    icon: 'swords',
                    text: `${raider} is raiding${viewers !== undefined && viewers !== null ? ` with ${viewers} viewers` : ''}!`,
                    userMessage: '',
                    emotes: null
                });
                break;
            }

            case 'follow': {
                const follower = ev.followedBy?.displayName || ev.followedBy?.channelName || author.displayName || ev.username || 'Someone';
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'follow',
                    icon: 'user-plus',
                    text: `${follower} followed the channel!`,
                    userMessage: '',
                    emotes: null
                });
                break;
            }

            case 'shoutout': {
                const target = ev.target?.displayName || ev.target?.channelName || ev.channelName || ev.username || '';
                const text = typeof ev.text === 'string' && ev.text
                    ? ev.text
                    : (typeof ev.message?.text === 'string' && ev.message.text
                        ? ev.message.text
                        : (target ? `Shoutout to ${target}!` : 'Channel shoutout!'));
                this.chatRenderer?.renderAltStreamEvent?.({
                    platform: 'altstream',
                    eventType: 'shoutout',
                    icon: 'megaphone',
                    text,
                    userMessage: '',
                    emotes: null
                });
                break;
            }

            case 'delete': {
                const targetId = ev.targetId || ev.messageId || ev.message?.id;
                if (targetId !== undefined && targetId !== null && String(targetId) !== '') {
                    this.chatRenderer?.removeMessageById?.('altstream', String(targetId));
                }
                break;
            }

            case 'clear': {
                this.chatRenderer?.clearPlatformMessages?.('altstream');
                break;
            }

            default:
                // Unknown event types are safely ignored
                break;
        }
    }

    _extractInlineEmotes(text, authorChannel = '') {
        if (typeof text !== 'string' || !text.includes(':')) return null;

        const emotes = {};
        let hasMatch = false;
        let hasUnresolved = false;

        let authorMap = null;
        if (authorChannel && this.authorEmoteCache.has(authorChannel)) {
            authorMap = this.authorEmoteCache.get(authorChannel);
            // Refresh LRU order on hit
            this.authorEmoteCache.delete(authorChannel);
            this.authorEmoteCache.set(authorChannel, authorMap);
        }
        INLINE_EMOTE_RE.lastIndex = 0;
        let match;
        while ((match = INLINE_EMOTE_RE.exec(text)) !== null) {
            const lowerName = match[1].toLowerCase();
            const entry = this.channelEmotes.get(lowerName)
                || (authorMap && authorMap.get(lowerName))
                || this.globalEmotes.get(lowerName);

            if (entry && entry.url) {
                const start = match.index;
                const end = match.index + match[0].length - 1;
                if (!emotes[entry.url]) emotes[entry.url] = [];
                emotes[entry.url].push(`${start}-${end}`);
                hasMatch = true;
            } else {
                hasUnresolved = true;
            }
        }

        if (hasUnresolved && authorChannel && ALTSTREAM_CHANNEL_PATTERN.test(authorChannel)) {
            this._fetchAuthorEmotes(authorChannel).catch(() => {});
        }

        return hasMatch ? emotes : null;
    }

    async _fetchChannelEmotes(channel) {
        if (!channel) return;
        if (this.channelEmotesFetchedFor === channel && (Date.now() - this.channelEmotesFetchedAt) < EMOTES_TTL_MS) {
            return;
        }
        if (this._channelEmotesPromise && this._channelEmotesPromiseFor === channel) {
            return this._channelEmotesPromise;
        }

        const seq = this._connectionSeq;
        this._channelEmotesPromiseFor = channel;
        this._channelEmotesPromise = (async () => {
            try {
                const resp = await fetch(`${ALTSTREAM_ORIGIN}/api/v1/channels/${encodeURIComponent(channel)}/emotes`);
                if (!resp.ok) return;
                const json = await resp.json();
                if (seq !== this._connectionSeq || this.channel !== channel) return;
                const list = Array.isArray(json?.data?.emotes)
                    ? json.data.emotes
                    : (Array.isArray(json?.emotes) ? json.emotes : []);
                this.channelEmotes = this._indexEmoteList(list);
                this.channelEmotesFetchedFor = channel;
                this.channelEmotesFetchedAt = Date.now();
            } catch (err) {
                console.warn('[AltStream] Failed to fetch channel emotes:', err?.message || err);
            } finally {
                if (this._channelEmotesPromiseFor === channel) {
                    this._channelEmotesPromise = null;
                    this._channelEmotesPromiseFor = '';
                }
            }
        })();

        return this._channelEmotesPromise;
    }

    async _fetchGlobalEmotes() {
        if (this.globalEmotes.size > 0 && (Date.now() - this.globalEmotesFetchedAt) < EMOTES_TTL_MS) {
            return;
        }
        if (this._globalEmotesPromise) return this._globalEmotesPromise;

        this._globalEmotesPromise = (async () => {
            try {
                const resp = await fetch(`${ALTSTREAM_ORIGIN}/api/stickers?emotesOnly=true`);
                if (!resp.ok) return;
                const json = await resp.json();
                const list = Array.isArray(json?.stickers) ? json.stickers : [];
                const map = this._indexEmoteList(list);
                this.globalEmotes = map;
                this.globalEmotesFetchedAt = Date.now();
            } catch (err) {
                console.warn('[AltStream] Failed to fetch global emotes:', err?.message || err);
            } finally {
                this._globalEmotesPromise = null;
            }
        })();

        return this._globalEmotesPromise;
    }

    _setAuthorEmoteCache(authorChannel, map) {
        if (this.authorEmoteCache.has(authorChannel)) {
            this.authorEmoteCache.delete(authorChannel);
        }
        this.authorEmoteCache.set(authorChannel, map);
        while (this.authorEmoteCache.size > MAX_AUTHOR_EMOTE_CHANNELS) {
            const oldestKey = this.authorEmoteCache.keys().next().value;
            this.authorEmoteCache.delete(oldestKey);
        }
    }

    async _fetchAuthorEmotes(authorChannel) {
        if (!authorChannel || authorChannel === this.channel) return;
        if (this.authorEmoteCache.has(authorChannel) || this.pendingAuthorFetches.has(authorChannel)) return;
        if (this.pendingAuthorFetches.size >= MAX_CONCURRENT_AUTHOR_FETCHES) return;

        const seq = this._connectionSeq;
        this.pendingAuthorFetches.add(authorChannel);
        try {
            const resp = await fetch(`${ALTSTREAM_ORIGIN}/api/v1/channels/${encodeURIComponent(authorChannel)}/emotes`);
            if (seq !== this._connectionSeq || this.isExplicitDisconnect) return;
            if (!resp.ok) {
                // Only negative-cache permanent 404s; allow retry on transient 429/5xx
                if (resp.status === 404) {
                    this._setAuthorEmoteCache(authorChannel, new Map());
                }
                return;
            }
            const json = await resp.json();
            if (seq !== this._connectionSeq || this.isExplicitDisconnect) return;
            const list = Array.isArray(json?.data?.emotes)
                ? json.data.emotes
                : (Array.isArray(json?.emotes) ? json.emotes : []);
            this._setAuthorEmoteCache(authorChannel, this._indexEmoteList(list));
        } catch {
            // Do not permanently cache transient failures; allow later retry
        } finally {
            this.pendingAuthorFetches.delete(authorChannel);
        }
    }

    _indexEmoteList(list) {
        const map = new Map();
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const name = typeof item.name === 'string' ? item.name.trim() : '';
            const url = resolveAltStreamMediaUrl(item.url);
            if (!name || !url) continue;
            const lower = name.toLowerCase();
            if (!map.has(lower)) {
                map.set(lower, { name, url });
            }
        }
        return map;
    }

    _scheduleReconnect(seq, minDelayMs = 0) {
        if (seq !== this._connectionSeq || this.isExplicitDisconnect || !this.channel) return;
        this.reconnectFailures += 1;
        const base = Math.min(RECONNECT_MIN_MS * Math.pow(2, this.reconnectFailures - 1), RECONNECT_MAX_MS);
        const jittered = Math.round(base * (0.5 + Math.random() * 0.5));
        const delay = Math.max(jittered, minDelayMs);

        if (this.reconnectFailures >= 3) {
            this.chatRenderer?.addSystemMessage(
                `AltStream reconnecting... (attempt ${this.reconnectFailures})`,
                true
            );
        }

        this.emitConnectionChange(false, this.channel, 'reconnecting', this.reconnectFailures);
        this.reconnectTimeout = setTimeout(() => {
            this.reconnectTimeout = null;
            if (seq === this._connectionSeq && !this.isExplicitDisconnect && this.channel) {
                this.connect(this.channel, { isRetry: true });
            }
        }, delay);
    }

    _clearTimers() {
        if (this.connectTimeout) {
            clearTimeout(this.connectTimeout);
            this.connectTimeout = null;
        }
        if (this.stallTimeout) {
            clearTimeout(this.stallTimeout);
            this.stallTimeout = null;
        }
    }

    _abortCurrentStream() {
        const controller = this.abortController;
        this.abortController = null;
        if (controller) {
            try {
                controller.abort();
            } catch {
                // Ignore
            }
        }
    }

    disconnect() {
        this.isExplicitDisconnect = true;
        this._connectionSeq += 1;
        this.isConnecting = false;
        this.status = false;
        this._clearTimers();
        this._abortCurrentStream();
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        this.reconnectFailures = 0;
        this.channel = '';
        this.lastEventID = '';
        this.channelEmotes.clear();
        this.channelEmotesFetchedFor = '';
        this.channelEmotesFetchedAt = 0;
        this._channelEmotesPromise = null;
        this._channelEmotesPromiseFor = '';
        this.authorEmoteCache.clear();
        this.pendingAuthorFetches.clear();
        this.emitConnectionChange(false, '', 'disconnected');
    }

    isConnected() { return this.status; }
    isActive() { return this.status || this.isConnecting || this.abortController !== null || this.reconnectTimeout !== null; }
    getCurrentTarget() { return this.channel; }
}
