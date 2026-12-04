import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AltStreamChatSource,
    parseAltStreamChannel,
    resolveAltStreamMediaUrl,
    getStoredBotToken,
    saveStoredBotToken,
    saveBotTokenResult,
    clearStoredBotToken,
    splitSSEDataObjects,
    normalizeAltStreamBadges,
    parseRetryAfterMs,
    isValidBotToken
} from '../altstream-chat-source.js';

function makeStreamBody(chunks) {
    const encoder = new TextEncoder();
    let idx = 0;
    return {
        getReader() {
            return {
                async read() {
                    if (idx < chunks.length) {
                        const value = encoder.encode(chunks[idx++]);
                        return { value, done: false };
                    }
                    return { value: undefined, done: true };
                },
                releaseLock() {}
            };
        }
    };
}

describe('AltStream helpers - URL parsing, media allowlist, token isolation', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('parses valid usernames, @handles, and altstream.online URLs', () => {
        expect(parseAltStreamChannel('Kyllier')).toBe('kyllier');
        expect(parseAltStreamChannel('@ParfaitFair')).toBe('parfaitfair');
        expect(parseAltStreamChannel('https://altstream.online/kyllier')).toBe('kyllier');
        expect(parseAltStreamChannel('https://www.altstream.online/ParfaitFair/chat')).toBe('parfaitfair');
    });

    it('rejects spoofed hostnames and invalid channel names', () => {
        expect(parseAltStreamChannel('https://altstream.online.attacker.com/kyllier')).toBe('');
        expect(parseAltStreamChannel('https://attacker-altstream.online/kyllier')).toBe('');
        expect(parseAltStreamChannel('https://evil.example/kyllier')).toBe('');
        expect(parseAltStreamChannel('bad channel!')).toBe('');
        expect(parseAltStreamChannel('')).toBe('');
    });

    it('resolves relative media URLs and enforces strict HTTPS host allowlist', () => {
        expect(resolveAltStreamMediaUrl('/api/media/stickers/abc.gif')).toBe(
            'https://altstream.online/api/media/stickers/abc.gif'
        );
        expect(resolveAltStreamMediaUrl('https://media.altstream.online/altstream-images/stickers/x.png')).toBe(
            'https://media.altstream.online/altstream-images/stickers/x.png'
        );
        expect(resolveAltStreamMediaUrl('https://altstream.online/stickers/y.webp')).toBe(
            'https://altstream.online/stickers/y.webp'
        );

        // Reject untrusted hosts, protocol-relative URLs, and non-HTTPS
        expect(resolveAltStreamMediaUrl('//evil.com/x.png')).toBeNull();
        expect(resolveAltStreamMediaUrl('http://altstream.online/x.png')).toBeNull();
        expect(resolveAltStreamMediaUrl('https://altstream.online.attacker.com/x.png')).toBeNull();
        expect(resolveAltStreamMediaUrl('https://evil.example/x.png')).toBeNull();
        expect(resolveAltStreamMediaUrl('javascript:alert(1)')).toBeNull();
    });

    it('stores bot tokens only in localStorage under altstreamBotToken-<scene> and validates shape', () => {
        const valid = 'as_bot_' + 'a1b2c3d4'.repeat(4);
        expect(isValidBotToken(valid)).toBe(true);
        expect(isValidBotToken('not_a_token')).toBe(false);

        expect(saveStoredBotToken('gaming', 'bad_token')).toBe(false);
        expect(getStoredBotToken('gaming')).toBe('');

        expect(saveStoredBotToken('gaming', valid)).toBe(true);
        expect(getStoredBotToken('gaming')).toBe(valid);
        expect(localStorage.getItem('altstreamBotToken-gaming')).toBe(valid);

        clearStoredBotToken('gaming');
        expect(getStoredBotToken('gaming')).toBe('');

        expect(saveBotTokenResult('gaming', '')).toEqual({ status: 'empty', token: '' });
        expect(saveBotTokenResult('gaming', 'bad')).toEqual({ status: 'invalid', token: '' });

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
            throw new Error('QuotaExceededError');
        });
        expect(saveBotTokenResult('gaming', valid)).toEqual({ status: 'storage_error', token: '' });
        setItemSpy.mockRestore();
    });

    it('parses Retry-After integer seconds and splits SSE data objects/arrays', () => {
        expect(parseRetryAfterMs('12')).toBe(12000);
        expect(parseRetryAfterMs('0')).toBe(0);
        expect(splitSSEDataObjects('{"type":"message"}')).toEqual([{ type: 'message' }]);
        expect(splitSSEDataObjects('[{"id":"1"},{"id":"2"}]')).toEqual([{ id: '1' }, { id: '2' }]);
        expect(splitSSEDataObjects('not json')).toEqual([]);
    });

    it('normalizes author badges and roles in priority order without duplicates', () => {
        const badges = normalizeAltStreamBadges({
            badges: ['moderator', 'channelSubscriber'],
            roles: { broadcaster: true, moderator: true, staff: false, isBot: false, channelSubscriber: true, altstreamSubscriber: true, follower: true }
        });
        expect(badges).toEqual(['broadcaster', 'moderator', 'channelSubscriber', 'altstreamSubscriber']);
    });
});

describe('AltStreamChatSource - SSE ingestion, emotes, events, and auth', () => {
    let source;
    let mockConfigManager;
    let mockChatRenderer;

    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers();
        mockConfigManager = {
            config: {},
            updateConfig: vi.fn(),
            saveLastAltStreamChannelOnly: vi.fn()
        };
        mockChatRenderer = {
            addSystemMessage: vi.fn(),
            addChatMessage: vi.fn(),
            renderAltStreamEvent: vi.fn(),
            removeMessageById: vi.fn(),
            clearPlatformMessages: vi.fn()
        };
        source = new AltStreamChatSource(mockConfigManager, mockChatRenderer);
    });

    afterEach(() => {
        source.disconnect();
        vi.useRealTimers();
        vi.restoreAllMocks();
        delete global.fetch;
    });

    it('connects to SSE stream, parses chunked events, resolves emotes/stickers/pronouns/replies, and deduplicates replays', async () => {
        const sseChunk1 = ': ping\n\nid: evt-1\ndata: {"id":"m1","type":"message","author":{"displayName":"LatentLogic","channelName":"latentlogic","pronouns":"They/Him","color":"#10b981","roles":{"moderator":true},"badges":["moderator"]},"message":{"id":"m1","text":"hi :KyllieWave: :GlobalCool: :AuthorSpecial:"}}\n\n';
        const sseChunk2 = 'data: {"id":"m2","type":"reply","author":{"displayName":"Faye","channelName":"faye","color":"#a363b6"},"message":{"id":"m2","text":"","sticker":{"url":"/api/media/stickers/heart.png","name":"Heart"}},"reply":{"messageId":"m1","messageAuthorDisplayName":"LatentLogic"}}\n\n';
        const sseChunk3 = 'data: {"id":"m1","type":"message","author":{"displayName":"LatentLogic"},"message":{"id":"m1","text":"duplicate"}}\n\n';
        const sseChunk4 = 'data: {"id":"del-1","type":"delete","targetId":"m1"}\n\ndata: {"id":"clr-1","type":"clear"}\n\n';

        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v1/channels/kyllier/emotes')) {
                return {
                    ok: true,
                    json: async () => ({
                        data: { emotes: [{ name: 'KyllieWave', url: '/api/media/stickers/wave.gif' }] }
                    })
                };
            }
            if (url.includes('/api/stickers?emotesOnly=true')) {
                return {
                    ok: true,
                    json: async () => ({
                        stickers: [{ name: 'GlobalCool', url: 'https://media.altstream.online/altstream-images/stickers/cool.png' }]
                    })
                };
            }
            if (url.includes('/api/v1/channels/latentlogic/emotes')) {
                return {
                    ok: true,
                    json: async () => ({
                        data: { emotes: [{ name: 'AuthorSpecial', url: '/api/media/stickers/author.png' }] }
                    })
                };
            }
            if (url.includes('/api/v2/chat/stream')) {
                // Ensure emotes loaded before stream emits in this test
                await Promise.resolve();
                return {
                    ok: true,
                    status: 200,
                    body: makeStreamBody([sseChunk1.slice(0, 45), sseChunk1.slice(45), sseChunk2, sseChunk3, sseChunk4])
                };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('https://altstream.online/kyllier');

        expect(mockConfigManager.updateConfig).toHaveBeenCalledWith('lastAltStreamChannel', 'kyllier');
        expect(mockConfigManager.saveLastAltStreamChannelOnly).toHaveBeenCalledWith('kyllier', 'default');

        // Wait for async reader & lazy author fetch
        await vi.advanceTimersByTimeAsync(10);

        // Two unique chat messages rendered (duplicate m1 dropped)
        expect(mockChatRenderer.addChatMessage).toHaveBeenCalledTimes(2);

        const firstMsg = mockChatRenderer.addChatMessage.mock.calls[0][0];
        expect(firstMsg.platform).toBe('altstream');
        expect(firstMsg.username).toBe('LatentLogic');
        expect(firstMsg.pronouns).toBe('They/Him');
        expect(firstMsg.altstreamBadges).toEqual(['moderator']);
        expect(firstMsg.emotes).toEqual({
            'https://altstream.online/api/media/stickers/wave.gif': ['3-14'],
            'https://media.altstream.online/altstream-images/stickers/cool.png': ['16-27']
        });

        // Lazy fetch for latentlogic's emotes was triggered by unresolved :AuthorSpecial:
        expect(global.fetch).toHaveBeenCalledWith('https://altstream.online/api/v1/channels/latentlogic/emotes');

        // Sticker-only reply message
        const secondMsg = mockChatRenderer.addChatMessage.mock.calls[1][0];
        expect(secondMsg.message).toBe('');
        expect(secondMsg.sticker).toEqual({
            url: 'https://altstream.online/api/media/stickers/heart.png',
            name: 'Heart'
        });
        expect(secondMsg.reply).toEqual({
            messageId: 'm1',
            messageAuthorDisplayName: 'LatentLogic'
        });

        // Delete and clear forwarded with altstream platform
        expect(mockChatRenderer.removeMessageById).toHaveBeenCalledWith('altstream', 'm1');
        expect(mockChatRenderer.clearPlatformMessages).toHaveBeenCalledWith('altstream');
    });

    it('allows a delete event reusing the same id as a prior message', async () => {
        const chunk = 'data: {"id":"same-1","type":"message","author":{"displayName":"User"},"message":{"id":"same-1","text":"hi"}}\n\n'
            + 'data: {"id":"same-1","type":"delete","targetId":"same-1"}\n\n';

        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return { ok: true, status: 200, body: makeStreamBody([chunk]) };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        expect(mockChatRenderer.addChatMessage).toHaveBeenCalledTimes(1);
        expect(mockChatRenderer.removeMessageById).toHaveBeenCalledWith('altstream', 'same-1');
    });

    it('renders tip, subscription, shop, redemption, raid_received, and follow events as cards', async () => {
        const events = [
            { id: 'e1', type: 'tip', from: 'Donor', amount: 5, message: 'gg' },
            { id: 'e2', type: 'subscription', author: { displayName: 'SubUser' }, tierName: 'Gold' },
            { id: 'e3', type: 'shop', from: 'Buyer', itemName: 'Stickers', amount: '$10' },
            { id: 'e4', type: 'redemption', user: { displayName: 'Redeemer' }, rewardName: 'Hydrate', rewardCost: 250, userInput: 'drink!' },
            { id: 'e5', type: 'raid_received', raider: { displayName: 'Friend' }, viewers: 42 },
            { id: 'e6', type: 'follow', followedBy: { displayName: 'NewFollower' } }
        ];
        const sse = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');

        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return { ok: true, status: 200, body: makeStreamBody([sse]) };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        expect(mockChatRenderer.renderAltStreamEvent).toHaveBeenCalledTimes(6);
        const types = mockChatRenderer.renderAltStreamEvent.mock.calls.map(c => c[0].eventType);
        expect(types).toEqual(['tip', 'subscription', 'shop', 'redemption', 'raid_received', 'follow']);
        expect(mockChatRenderer.renderAltStreamEvent.mock.calls[5][0].text).toBe('NewFollower followed the channel!');
    });

    it('reads the nested detail of a live V2 redemption event', async () => {
        // Shape copied from a live GET /api/v2/chat response on 2026-12-04.
        const person = { id: 'u1', displayName: 'GirafaStev', channelName: 'girafastev', roles: {}, badges: [] };
        const event = {
            id: '2024794585',
            type: 'redemption',
            source: 'local',
            sentAt: 1796399627000,
            author: person,
            redemption: { id: '11671', rewardId: '504', from: person, rewardName: 'Check-in!', cost: 1, pointsName: 'Stardust' }
        };

        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return { ok: true, status: 200, body: makeStreamBody([`data: ${JSON.stringify(event)}\n\n`]) };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');

        expect(mockChatRenderer.renderAltStreamEvent).toHaveBeenCalledTimes(1);
        expect(mockChatRenderer.renderAltStreamEvent.mock.calls[0][0].text)
            .toBe('GirafaStev redeemed Check-in! (1 Stardust)!');
    });

    it('sends stored bot token in Authorization header (never URL) and transitions to auth_error on 401 without fast retries', async () => {
        const valid = 'as_bot_' + 'f0e1d2c3'.repeat(4);
        saveStoredBotToken('default', valid);
        const onChange = vi.fn();
        source.onConnectionChange(onChange);

        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return { ok: false, status: 401 };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('parfaitfair');

        const streamCall = global.fetch.mock.calls.find(([u]) => u.includes('/api/v2/chat/stream'));
        expect(streamCall[0]).toBe('https://altstream.online/api/v2/chat/stream?channel=parfaitfair');
        expect(streamCall[0]).not.toContain('token=');
        expect(streamCall[1].headers.Authorization).toBe(`Bearer ${valid}`);

        // AltStream's CORS preflight rejects any other non-safelisted header.
        const corsAllowed = new Set(['accept', 'authorization', 'last-event-id']);
        for (const name of Object.keys(streamCall[1].headers)) {
            expect(corsAllowed.has(name.toLowerCase())).toBe(true);
        }
        expect(onChange).toHaveBeenLastCalledWith(false, 'parfaitfair', 'auth_error', 0);

        // Should NOT schedule a retry loop on 401
        expect(source.reconnectTimeout).toBeNull();
    });

    it('survives global emotes endpoint failure gracefully and still displays chat', async () => {
        const sse = 'data: {"id":"m9","type":"message","author":{"displayName":"Viewer"},"message":{"id":"m9","text":"hello"}}\n\n';
        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/stickers')) {
                throw new Error('network error');
            }
            if (url.includes('/api/v2/chat/stream')) {
                return { ok: true, status: 200, body: makeStreamBody([sse]) };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        expect(mockChatRenderer.addChatMessage).toHaveBeenCalledTimes(1);
    });

    it('reconnects with Last-Event-ID on stall timeout', async () => {
        let streamAttempt = 0;
        global.fetch = vi.fn(async (url, opts) => {
            if (url.includes('/api/v2/chat/stream')) {
                streamAttempt++;
                if (streamAttempt === 1) {
                    // Emit one event, then stall forever until aborted
                    const encoder = new TextEncoder();
                    let sent = false;
                    return {
                        ok: true,
                        status: 200,
                        body: {
                            getReader() {
                                return {
                                    read() {
                                        if (!sent) {
                                            sent = true;
                                            return Promise.resolve({
                                                value: encoder.encode('id: r1\ndata: {"id":"r1","type":"message","author":{"displayName":"A"},"message":{"text":"hi"}}\n\n'),
                                                done: false
                                            });
                                        }
                                        return new Promise((_, reject) => {
                                            opts.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                                        });
                                    },
                                    releaseLock() {}
                                };
                            }
                        }
                    };
                }
                return { ok: true, status: 200, body: makeStreamBody([]) };
            }
            return { ok: false, status: 404 };
        });

        const connectPromise = source.connect('kyllier');
        await vi.advanceTimersByTimeAsync(10);
        expect(mockChatRenderer.addChatMessage).toHaveBeenCalledTimes(1);

        // Advance past 45s stall timeout + max 2s reconnect backoff
        await vi.advanceTimersByTimeAsync(48000);
        await connectPromise;

        const streamCalls = global.fetch.mock.calls.filter(([u]) => u.includes('/api/v2/chat/stream'));
        expect(streamCalls.length).toBeGreaterThanOrEqual(2);
        expect(streamCalls[1][1].headers['Last-Event-ID']).toBe('r1');
    });

    it('commits lastEventID only when a block completes, discards trailing EOF fragments, and honors empty id: reset', async () => {
        // Test 1: mid-block EOF after id: does not advance lastEventID
        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return {
                    ok: true,
                    status: 200,
                    body: makeStreamBody([
                        'id: ok-1\ndata: {"id":"m1","type":"message","author":{"displayName":"A"},"message":{"text":"hi"}}\n\n'
                        + 'id: partial-2\ndata: {"id":"m2"'
                    ])
                };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        expect(source.lastEventID).toBe('ok-1');
        source.disconnect();

        // Test 2: trailing unterminated id: fragment at EOF is discarded
        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return {
                    ok: true,
                    status: 200,
                    body: makeStreamBody([
                        'id: ok-2\ndata: {"id":"m2","type":"message","author":{"displayName":"A"},"message":{"text":"hi"}}\n\n'
                        + 'id: dangling-3'
                    ])
                };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        expect(source.lastEventID).toBe('ok-2');
        source.disconnect();

        // Test 3: explicit empty `id:` line resets lastEventID to '' even when JSON has obj.id
        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return {
                    ok: true,
                    status: 200,
                    body: makeStreamBody([
                        'id: ok-3\ndata: {"id":"m3","type":"message","author":{"displayName":"A"},"message":{"text":"hi"}}\n\n'
                        + 'id:\ndata: {"id":"m4","type":"message","author":{"displayName":"A"},"message":{"text":"reset"}}\n\n'
                    ])
                };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        expect(source.lastEventID).toBe('');
    });

    it('caps concurrent author emote fetches, uses LRU eviction past 50 authors, caches only 404s, and clears on disconnect', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const resolvers = [];

        global.fetch = vi.fn((url) => {
            if (url.includes('/api/v1/channels/author_')) {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                return new Promise((resolve) => {
                    resolvers.push(() => {
                        inFlight--;
                        resolve({ ok: true, json: async () => ({ data: { emotes: [] } }) });
                    });
                });
            }
            return Promise.resolve({ ok: false, status: 404 });
        });

        source.channel = 'kyllier';
        for (let i = 0; i < 10; i++) {
            source._fetchAuthorEmotes(`author_${i}`);
        }
        expect(maxInFlight).toBe(4);
        while (resolvers.length > 0) {
            resolvers.shift()();
        }
        await vi.advanceTimersByTimeAsync(1);

        // 429/500 are NOT cached; 404 IS cached
        global.fetch = vi.fn(async (url) => {
            if (url.includes('rate_limited')) return { ok: false, status: 429 };
            if (url.includes('not_found')) return { ok: false, status: 404 };
            return { ok: true, json: async () => ({ data: { emotes: [] } }) };
        });
        await source._fetchAuthorEmotes('rate_limited');
        expect(source.authorEmoteCache.has('rate_limited')).toBe(false);
        await source._fetchAuthorEmotes('not_found');
        expect(source.authorEmoteCache.has('not_found')).toBe(true);

        // LRU eviction keeps at most 50 entries and keeps recently accessed entries
        source.authorEmoteCache.clear();
        for (let i = 0; i < 50; i++) {
            source._setAuthorEmoteCache(`u_${i}`, new Map());
        }
        // Touch u_0 via _extractInlineEmotes so u_1 becomes oldest
        source._extractInlineEmotes('hello :missing:', 'u_0');
        source._setAuthorEmoteCache('u_50', new Map());
        expect(source.authorEmoteCache.size).toBe(50);
        expect(source.authorEmoteCache.has('u_0')).toBe(true);
        expect(source.authorEmoteCache.has('u_1')).toBe(false);

        source.disconnect();
        expect(source.authorEmoteCache.size).toBe(0);
    });

    it('keeps active stream alive and does not emit error when connect() is called with an invalid target while active', async () => {
        const onChange = vi.fn();
        source.onConnectionChange(onChange);

        let rejectRead;
        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return {
                    ok: true,
                    status: 200,
                    body: {
                        getReader() {
                            return {
                                read: () => new Promise((_, reject) => { rejectRead = reject; }),
                                releaseLock: () => {}
                            };
                        }
                    }
                };
            }
            return { ok: false, status: 404 };
        });

        const connectPromise = source.connect('kyllier');
        await vi.advanceTimersByTimeAsync(1);
        expect(source.isConnected()).toBe(true);

        await source.connect('https://altstream.online.attacker.com/evil');
        expect(source.isConnected()).toBe(true);
        expect(source.getCurrentTarget()).toBe('kyllier');
        expect(onChange).not.toHaveBeenCalledWith(false, '', 'error', 0);

        source.disconnect();
        rejectRead?.(new DOMException('Aborted', 'AbortError'));
        await connectPromise;
    });

    it('ignores a buffered reader.read() chunk that resolves after disconnect()', async () => {
        let resolveRead;
        const encoder = new TextEncoder();

        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v2/chat/stream')) {
                return {
                    ok: true,
                    status: 200,
                    body: {
                        getReader() {
                            return {
                                read: () => new Promise((resolve) => { resolveRead = resolve; }),
                                releaseLock: () => {}
                            };
                        }
                    }
                };
            }
            return { ok: false, status: 404 };
        });

        const connectPromise = source.connect('kyllier');
        await vi.advanceTimersByTimeAsync(1);

        source.disconnect();
        resolveRead({
            value: encoder.encode('id: stale\ndata: {"id":"stale","type":"message","author":{"displayName":"Ghost"},"message":{"text":"stale"}}\n\n'),
            done: false
        });
        await connectPromise;

        expect(mockChatRenderer.addChatMessage).not.toHaveBeenCalled();
        expect(source.lastEventID).toBe('');
        expect(source.stallTimeout).toBeNull();
    });

    it('does not re-fetch channel emotes on reconnect within EMOTES_TTL_MS', async () => {
        global.fetch = vi.fn(async (url) => {
            if (url.includes('/api/v1/channels/kyllier/emotes')) {
                return {
                    ok: true,
                    json: async () => ({
                        data: { emotes: [{ name: 'KyllieWave', url: '/api/media/stickers/wave.gif' }] }
                    })
                };
            }
            if (url.includes('/api/v2/chat/stream')) {
                return { ok: true, status: 200, body: makeStreamBody([]) };
            }
            return { ok: false, status: 404 };
        });

        await source.connect('kyllier');
        await source.connect('kyllier', { isRetry: true });

        const channelEmoteCalls = global.fetch.mock.calls.filter(([u]) => u.includes('/api/v1/channels/kyllier/emotes'));
        expect(channelEmoteCalls).toHaveLength(1);
    });
});
