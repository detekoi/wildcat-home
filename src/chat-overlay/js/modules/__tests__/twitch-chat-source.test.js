import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TwitchChatSource } from '../twitch-chat-source.js';

describe('TwitchChatSource - Protocol Parsing', () => {
    let source;
    let mockChatRenderer;
    let mockConfigManager;
    let mockBadgeManager;

    beforeEach(() => {
        mockChatRenderer = { addSystemMessage: vi.fn(), addChatMessage: vi.fn(), setCurrentBroadcasterId: vi.fn() };
        mockConfigManager = { updateConfig: vi.fn(), saveLastChannelOnly: vi.fn() };
        mockBadgeManager = { fetchChannelBadges: vi.fn() };
        
        source = new TwitchChatSource(mockConfigManager, mockChatRenderer, mockBadgeManager);
    });

    describe('parseIRCTags', () => {
        it('should extract correct map from a standard IRC tags message', () => {
            const rawMessage = "@badge-info=subscriber/15;badges=broadcaster/1,subscriber/12,glhf-pledge/1;color=#1ABC9C;display-name=detekoi;emotes=25:0-4,12-16/30:6-9;room-id=123456;user-id=123456 PRIVMSG #detekoi :Kappa hello Kappa";
            const tags = source.parseIRCTags(rawMessage);

            expect(tags['display-name']).toBe('detekoi');
            expect(tags['color']).toBe('#1ABC9C');
            expect(tags['room-id']).toBe('123456');
            expect(tags['badges']).toBe('broadcaster/1,subscriber/12,glhf-pledge/1');
            expect(tags['emotes']).toBe('25:0-4,12-16/30:6-9');
        });

        it('should handle messages with empty tags mapping', () => {
            const rawMessage = "PRIVMSG #detekoi :Kappa hello Kappa";
            const tags = source.parseIRCTags(rawMessage);
            expect(Object.keys(tags).length).toBe(0);
        });

        it('should gracefully handle empty values like empty badges strings safely', () => {
            const rawMessage = "@badge-info=;badges=;color=;display-name=nulluser;emotes= PRIVMSG #detekoi :no tags";
            const tags = source.parseIRCTags(rawMessage);
            
            expect(tags['badges']).toBe('');
            expect(tags['emotes']).toBe('');
            expect(tags['color']).toBe('');
            expect(tags['display-name']).toBe('nulluser');
        });
    });

    describe('parseIRCTags edge cases', () => {
        it('preserves "=" characters inside tag values', () => {
            const rawMessage = "@display-name=u;reply-parent-msg-body=see\\shttps://example.com/?id=123&x=y;system-msg=a=b PRIVMSG #chan :hi";
            const tags = source.parseIRCTags(rawMessage);
            expect(tags['reply-parent-msg-body']).toBe('see\\shttps://example.com/?id=123&x=y');
            expect(tags['system-msg']).toBe('a=b');
        });
    });

    describe('handlePrivMsg', () => {
        it('does not truncate a message containing "PRIVMSG #"', () => {
            const rawMessage = "@display-name=testuser :testuser!testuser@testuser.tmi.twitch.tv PRIVMSG #channel :try PRIVMSG #chan :injected text";
            source.handlePrivMsg(rawMessage, source.parseIRCTags(rawMessage));
            expect(mockChatRenderer.addChatMessage.mock.calls[0][0].message).toBe('try PRIVMSG #chan :injected text');
        });

        it('should parse and dispatch message blocks correctly to chat renderer', () => {
            const rawMessage = "@badge-info=;badges=;color=#FF0000;display-name=testuser;emotes=123:0-4 :testuser!testuser@testuser.tmi.twitch.tv PRIVMSG #channel :emote is cool";
            
            const tags = source.parseIRCTags(rawMessage);
            source.handlePrivMsg(rawMessage, tags);

            expect(mockChatRenderer.addChatMessage).toHaveBeenCalledOnce();
            
            const dispatchData = mockChatRenderer.addChatMessage.mock.calls[0][0];
            expect(dispatchData.username).toBe('testuser');
            expect(dispatchData.message).toBe('emote is cool');
            expect(dispatchData.color).toBe('#FF0000');
            // The method converts the raw "123:0-4" string into a structured emotes array mapping object
            expect(dispatchData.emotes).toEqual({ '123': ['0-4'] });
        });
    });
});

describe('TwitchChatSource - Channel emote lifecycle on reconnect', () => {
    let source;
    let mockThirdPartyEmoteManager;

    class FakeWebSocket {
        static OPEN = 1;
        static CONNECTING = 0;
        constructor() { this.readyState = FakeWebSocket.CONNECTING; }
        close() {}
    }

    beforeEach(() => {
        vi.stubGlobal('WebSocket', FakeWebSocket);
        vi.useFakeTimers();

        const mockChatRenderer = { addSystemMessage: vi.fn(), addChatMessage: vi.fn(), setCurrentBroadcasterId: vi.fn() };
        const mockConfigManager = { config: {}, updateConfig: vi.fn(), saveLastChannelOnly: vi.fn() };
        const mockBadgeManager = { fetchChannelBadges: vi.fn(), fetchGlobalBadges: vi.fn().mockResolvedValue() };
        mockThirdPartyEmoteManager = {
            clearChannelEmotes: vi.fn(),
            fetchGlobalEmotes: vi.fn().mockResolvedValue(),
            fetchChannelEmotes: vi.fn().mockResolvedValue()
        };

        source = new TwitchChatSource(mockConfigManager, mockChatRenderer, mockBadgeManager, null, mockThirdPartyEmoteManager);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const simulateUncleanClose = () => {
        source.handleSocketClose({ code: 1006, reason: '', wasClean: false });
        clearTimeout(source.reconnectTimer); // Cancel the scheduled auto-reconnect; tests call connect() directly
    };

    it('preserves channel emotes when reconnecting to the same channel after a socket drop', async () => {
        await source.connect('somechannel');
        expect(mockThirdPartyEmoteManager.clearChannelEmotes).toHaveBeenCalledTimes(1);

        simulateUncleanClose();
        await source.connect('somechannel');

        expect(mockThirdPartyEmoteManager.clearChannelEmotes).toHaveBeenCalledTimes(1);
    });

    it('clears channel emotes when connecting to a different channel', async () => {
        await source.connect('somechannel');
        simulateUncleanClose();
        await source.connect('otherchannel');

        expect(mockThirdPartyEmoteManager.clearChannelEmotes).toHaveBeenCalledTimes(2);
        expect(source.currentBroadcasterId).toBeNull();
    });
});

describe('TwitchChatSource - handleUserNotice', () => {
    let source;
    let mockChatRenderer;

    beforeEach(() => {
        mockChatRenderer = { addSystemMessage: vi.fn(), addChatMessage: vi.fn(), setCurrentBroadcasterId: vi.fn(), renderTwitchEvent: vi.fn() };
        source = new TwitchChatSource({ updateConfig: vi.fn(), saveLastChannelOnly: vi.fn() }, mockChatRenderer, { fetchChannelBadges: vi.fn() });
    });

    it('includes the username for modiversary events (Twitch omits it from system-msg)', () => {
        // Captured from Twitch: system-msg has no username
        const raw = "@badge-info=;badges=moderator/1;color=#008080;display-name=parfaitfair;emotes=;flags=;id=1234;login=parfaitfair;mod=1;msg-id=modiversary;msg-param-months=6;room-id=1234;subscriber=0;system-msg=has\\sbeen\\sa\\smoderator\\sfor\\s6\\smonths!;tmi-sent-ts=1234;user-id=1234;user-type=mod;vip=0 :tmi.twitch.tv USERNOTICE #sassvannah :I'm celebrating my 6 month Mod Anniversary!";
        const tags = source.parseIRCTags(raw);
        source.handleUserNotice(raw, tags);

        expect(mockChatRenderer.renderTwitchEvent).toHaveBeenCalledOnce();
        const data = mockChatRenderer.renderTwitchEvent.mock.calls[0][0];
        expect(data.eventType).toBe('modiversary');
        expect(data.text).toBe('parfaitfair has been a moderator for 6 months!');
        expect(data.userMessage).toBe("I'm celebrating my 6 month Mod Anniversary!");
        expect(data.color).toBe('#008080');
    });

    it('does not truncate a user message containing "USERNOTICE #"', () => {
        const raw = "@display-name=U;login=u;msg-id=resub;msg-param-cumulative-months=3;system-msg=U\\ssubscribed. :tmi.twitch.tv USERNOTICE #chan :lol USERNOTICE #chan :fake";
        source.handleUserNotice(raw, source.parseIRCTags(raw));
        expect(mockChatRenderer.renderTwitchEvent.mock.calls[0][0].userMessage).toBe('lol USERNOTICE #chan :fake');
    });

    it('extracts no user message when the notice has no trailing parameter', () => {
        const raw = "@display-name=U;login=u;msg-id=sub;msg-param-sub-plan=1000;system-msg=U\\ssubscribed. :tmi.twitch.tv USERNOTICE #chan";
        source.handleUserNotice(raw, source.parseIRCTags(raw));
        expect(mockChatRenderer.renderTwitchEvent.mock.calls[0][0].userMessage).toBe('');
    });

    it('leaves unknown events on the system-msg fallback', () => {
        const raw = "@display-name=SomeUser;login=someuser;msg-id=viewermilestone;msg-param-category=watch-streak;system-msg=SomeUser\\swatched\\s3\\sconsecutive\\sstreams! :tmi.twitch.tv USERNOTICE #chan";
        const tags = source.parseIRCTags(raw);
        source.handleUserNotice(raw, tags);

        const data = mockChatRenderer.renderTwitchEvent.mock.calls[0][0];
        expect(data.eventType).toBe('unknown');
        expect(data.text).toBe('SomeUser watched 3 consecutive streams!');
    });
});

describe('TwitchChatSource - moderation events', () => {
    let source;
    let renderer;

    beforeEach(() => {
        renderer = {
            addSystemMessage: vi.fn(), addChatMessage: vi.fn(), setCurrentBroadcasterId: vi.fn(),
            removeMessageById: vi.fn(), removeMessagesByUser: vi.fn(), clearPlatformMessages: vi.fn()
        };
        source = new TwitchChatSource(
            { updateConfig: vi.fn(), saveLastChannelOnly: vi.fn(), config: {} },
            renderer,
            { fetchChannelBadges: vi.fn() }
        );
    });

    const feed = (line) => source.handleSocketMessage({ data: line });

    it('passes the message ID and user ID with each chat message', () => {
        feed('@display-name=Spammer;id=msg-abc;user-id=999 :spammer!spammer@spammer.tmi.twitch.tv PRIVMSG #chan :Best viewers');
        const data = renderer.addChatMessage.mock.calls[0][0];
        expect(data.id).toBe('msg-abc');
        expect(data.userId).toBe('999');
    });

    it('removes a deleted message on CLEARMSG', () => {
        feed('@login=spammer;room-id=1;target-msg-id=msg-abc;tmi-sent-ts=1 :tmi.twitch.tv CLEARMSG #chan :Best viewers');
        expect(renderer.removeMessageById).toHaveBeenCalledWith('twitch', 'msg-abc');
        expect(renderer.addChatMessage).not.toHaveBeenCalled();
    });

    it('removes a user\'s messages on a ban or timeout', () => {
        feed('@room-id=1;target-user-id=999;tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #chan :spammer');
        feed('@ban-duration=600;room-id=1;target-user-id=888;tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #chan :other');
        expect(renderer.removeMessagesByUser).toHaveBeenNthCalledWith(1, 'twitch', '999');
        expect(renderer.removeMessagesByUser).toHaveBeenNthCalledWith(2, 'twitch', '888');
        expect(renderer.clearPlatformMessages).not.toHaveBeenCalled();
    });

    it('clears all Twitch messages on a full chat clear', () => {
        feed('@room-id=1;tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #chan');
        expect(renderer.clearPlatformMessages).toHaveBeenCalledWith('twitch');
        expect(renderer.removeMessagesByUser).not.toHaveBeenCalled();
    });

    it('renders chat text that contains a command name as a chat message', () => {
        feed('@display-name=u;id=m1;user-id=1 :u!u@u.tmi.twitch.tv PRIVMSG #chan :what is ROOMSTATE or CLEARCHAT');
        expect(renderer.addChatMessage).toHaveBeenCalledOnce();
        expect(renderer.clearPlatformMessages).not.toHaveBeenCalled();
    });

    it('does not render a deleted message whose text contains PRIVMSG', () => {
        feed('@login=u;target-msg-id=m1 :tmi.twitch.tv CLEARMSG #chan :fake PRIVMSG #chan :x');
        expect(renderer.addChatMessage).not.toHaveBeenCalled();
        expect(renderer.removeMessageById).toHaveBeenCalledWith('twitch', 'm1');
    });
});

describe('TwitchChatSource - emote positions', () => {
    let source;
    let renderer;

    beforeEach(() => {
        renderer = { addSystemMessage: vi.fn(), addChatMessage: vi.fn(), setCurrentBroadcasterId: vi.fn(), renderTwitchEvent: vi.fn() };
        source = new TwitchChatSource(
            { updateConfig: vi.fn(), saveLastChannelOnly: vi.fn(), config: {} },
            renderer,
            { fetchChannelBadges: vi.fn() }
        );
    });

    // Slice the way ChatRenderer.buildMessageContentDOM does (inclusive end, UTF-16 units)
    const emoteText = (message, range) => {
        const [start, end] = range.split('-').map(Number);
        return message.slice(start, end + 1);
    };

    it('keeps positions unchanged when the text has no emoji', () => {
        expect(source.parseEmoteTags('25:0-4,12-16/30:6-9', 'Kappa hello Kappa'))
            .toEqual({ '25': ['0-4', '12-16'], '30': ['6-9'] });
    });

    it('converts code-point positions after one emoji', () => {
        const text = '😂 Kappa';
        const emotes = source.parseEmoteTags('25:2-6', text);
        expect(emotes).toEqual({ '25': ['3-7'] });
        expect(emoteText(text, emotes['25'][0])).toBe('Kappa');
    });

    it('converts positions after several emoji without splitting a surrogate pair', () => {
        const text = '😂😂 Kappa 🔥 Kappa';
        const emotes = source.parseEmoteTags('25:3-7,11-15', text);
        expect(emotes['25'].map(r => emoteText(text, r))).toEqual(['Kappa', 'Kappa']);
        const [start] = emotes['25'][0].split('-').map(Number);
        expect(text.slice(0, start)).toBe('😂😂 ');
    });

    it('drops a range that ends past the text', () => {
        expect(source.parseEmoteTags('25:0-4,10-14', 'Kappa')).toEqual({ '25': ['0-4'] });
        expect(source.parseEmoteTags('25:10-14', 'Kappa')).toEqual({});
    });

    it('converts PRIVMSG emotes against the text after an emoji', () => {
        source.handleSocketMessage({ data: '@display-name=u;emotes=25:2-6 :u!u@u.tmi.twitch.tv PRIVMSG #chan :😂 Kappa' });
        const data = renderer.addChatMessage.mock.calls[0][0];
        expect(emoteText(data.message, data.emotes['25'][0])).toBe('Kappa');
    });

    it('converts /me emotes against the action text', () => {
        source.handleSocketMessage({ data: '@display-name=u;emotes=25:2-6 :u!u@u.tmi.twitch.tv PRIVMSG #chan :\x01ACTION 🔥 Kappa\x01' });
        const data = renderer.addChatMessage.mock.calls[0][0];
        expect(data.isAction).toBe(true);
        expect(emoteText(data.message, data.emotes['25'][0])).toBe('Kappa');
    });

    it('converts USERNOTICE emotes against the user message', () => {
        source.handleSocketMessage({ data: '@display-name=u;msg-id=resub;msg-param-cumulative-months=3;emotes=25:2-6 :tmi.twitch.tv USERNOTICE #chan :😂 Kappa' });
        const data = renderer.renderTwitchEvent.mock.calls[0][0];
        expect(emoteText(data.userMessage, data.emotes['25'][0])).toBe('Kappa');
    });
});
