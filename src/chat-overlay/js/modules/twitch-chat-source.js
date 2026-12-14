/**
 * Chat Connection Module
 * Handles WebSocket connection to Twitch IRC and message parsing
 */

import { ChatSource } from './chat-source.js';
import { UIHelpers } from './ui-helpers.js';

export class TwitchChatSource extends ChatSource {
    constructor(configManager, chatRenderer, badgeManager, cheermoteManager, thirdPartyEmoteManager = null) {
        super();
        this.configManager = configManager;
        this.chatRenderer = chatRenderer;
        this.badgeManager = badgeManager;
        this.cheermoteManager = cheermoteManager;
        this.thirdPartyEmoteManager = thirdPartyEmoteManager;
        this.socket = null;
        this.channel = '';
        this.lastJoinedChannel = ''; // Survives socket close so same-channel reconnects keep channel emotes
        this.currentBroadcasterId = null;
        this.isConnecting = false;
        this.isExplicitDisconnect = false;
        this.reconnectAttempts = 0;
        this.reconnectTimer = null;
        this.INITIAL_RECONNECT_DELAY = 1000;
        this.MAX_RECONNECT_DELAY = 30000;
    }

    /**
     * Connect to Twitch chat
     */
    async connect(channelName) {
        if (this.isConnecting) return;
        this.isConnecting = true;

        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;

        // Detach handlers before closing any existing socket. close() is async, so a
        // still-bound onclose would fire after the new socket exists and tear it down
        // (nulling this.socket and clearing this.channel on a live connection), and a
        // still-bound onopen would do the same for a socket left in CONNECTING.
        if (this.socket) {
            try {
                this.socket.onopen = null;
                this.socket.onclose = null;
                this.socket.onerror = null;
                this.socket.onmessage = null;
                this.socket.close();
            } catch (e) {}
            this.socket = null;
        }

        const normalizedChannel = channelName.trim().toLowerCase();
        if (!normalizedChannel) {
            this.chatRenderer.addSystemMessage('Please enter a valid channel name');
            this.isConnecting = false;
            return;
        }

        if (this.lastJoinedChannel !== normalizedChannel) {
            this.currentBroadcasterId = null; // Reset broadcaster ID on channel change
            this.thirdPartyEmoteManager?.clearChannelEmotes();
        }
        this.channel = normalizedChannel;
        this.lastJoinedChannel = normalizedChannel;

        this.chatRenderer.addSystemMessage(`Connecting to ${this.channel}'s chat...`, true);
        this.emitConnectionChange(false, this.channel, 'connecting');
        this.socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');

        this.socket.onopen = () => this.handleSocketOpen();
        this.socket.onclose = (event) => this.handleSocketClose(event);
        this.socket.onerror = (error) => this.handleSocketError(error);
        this.socket.onmessage = (event) => this.handleSocketMessage(event);
    }

    /**
     * Handle WebSocket open event
     */
    async handleSocketOpen() {
        // Use timeout to ensure socket is ready before sending commands
        setTimeout(async () => {
            if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
                console.warn("[socket.onopen timeout] Socket closed before sending commands.");
                this.isConnecting = false;
                return;
            }

            this.socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership');
            this.socket.send(`PASS SCHMOOPIIE`); // Use anonymous PASS
            this.socket.send(`NICK justinfan${Math.floor(Math.random() * 999999)}`);
            this.socket.send(`JOIN #${this.channel}`);

            this.configManager.updateConfig('lastChannel', this.channel);
            this.configManager.updateConfig('lastTwitchChannel', this.channel);
            this.configManager.saveLastChannelOnly(this.channel, UIHelpers.getUrlParameter('scene') || 'default');

            this.emitConnectionChange(true, this.channel);

            this.chatRenderer.addSystemMessage(
                this.reconnectAttempts > 0 ? `Reconnected to ${this.channel}'s chat.` : `Connected to ${this.channel}'s chat`,
                true
            );
            this.reconnectAttempts = 0; // Reset on successful connection
            this.isConnecting = false;

            // Fetch global badges on successful connection
            await this.badgeManager.fetchGlobalBadges();
            if (this.configManager.config.thirdPartyEmotes !== false && this.thirdPartyEmoteManager) {
                this.thirdPartyEmoteManager.fetchGlobalEmotes().catch(err =>
                    console.warn('Failed to fetch global third-party emotes:', err)
                );
            }
            // Channel badges, cheermotes, and third-party emotes will be fetched on ROOMSTATE with the broadcaster ID
        }, 50); // Small delay can sometimes help ensure readiness
    }

    /**
     * Handle WebSocket close event
     */
    handleSocketClose(event) {
        console.log(`WebSocket connection closed. Code: ${event.code}, Reason: ${event.reason}, Clean: ${event.wasClean}`);
        this.isConnecting = false;
        const lastConnectedChannel = this.channel; // Store before clearing
        this.socket = null;
        this.channel = '';
        this.currentBroadcasterId = null;

        if (!this.isExplicitDisconnect) {
            // Announce once per outage, not once per attempt: reconnects are unlimited,
            // so a message per attempt would grow without bound during a long outage.
            if (this.reconnectAttempts === 0) {
                this.chatRenderer.addSystemMessage('Connection lost. Attempting to reconnect...');
            }
            this.scheduleReconnect(lastConnectedChannel); // increments reconnectAttempts
            // Report the channel we're returning to, not '', so the settings panel can
            // name it while reconnecting.
            this.emitConnectionChange(false, lastConnectedChannel, 'reconnecting', this.reconnectAttempts);
        } else {
            this.chatRenderer.addSystemMessage('Disconnected from chat.');
            this.emitConnectionChange(false, '', 'disconnected');
            this.isExplicitDisconnect = false; // Reset flag
        }
    }

    /**
     * Handle WebSocket error event
     */
    handleSocketError(error) {
        console.error('WebSocket Error:', error);
        this.chatRenderer.addSystemMessage('Error connecting to chat. Check console for details.');
        this.isConnecting = false;
        this.emitConnectionChange(false, this.channel, 'error');
        // Let socket.onclose handle potential reconnection logic
    }

    /**
     * Handle WebSocket message event
     */
    handleSocketMessage(event) {
        const messages = event.data.split('\r\n');
        messages.forEach(message => {
            if (!message) return;

            if (message.startsWith('PING ') || message === 'PING') { // Handle PING/PONG keepalive
                this.socket?.send('PONG :tmi.twitch.tv');
                return;
            }

            const tags = this.parseIRCTags(message);
            // Match the command exactly. A substring test would match chat text,
            // so a message that contains "ROOMSTATE" or "PRIVMSG" would be misrouted.
            const command = this.parseIRCCommand(message);

            // Handle ROOMSTATE for broadcaster_id and fetching channel badges
            if (command === 'ROOMSTATE') {
                if (tags['room-id'] && tags['room-id'] !== this.currentBroadcasterId) {
                    this.currentBroadcasterId = tags['room-id'];
                    console.log(`Switched to room/broadcaster ID: ${this.currentBroadcasterId}`);
                    this.chatRenderer.setCurrentBroadcasterId(this.currentBroadcasterId);
                    this.badgeManager.fetchChannelBadges(this.currentBroadcasterId); // Fetch badges for the new room
                    // Fetch channel-specific cheermotes (includes global + channel custom)
                    if (this.cheermoteManager) {
                        this.cheermoteManager.fetchCheermotes(this.currentBroadcasterId).catch(err =>
                            console.warn('Failed to fetch channel cheermotes:', err)
                        );
                    }
                    if (this.thirdPartyEmoteManager && this.configManager.config.thirdPartyEmotes !== false) {
                        this.thirdPartyEmoteManager.fetchChannelEmotes(this.currentBroadcasterId).catch(err =>
                            console.warn('Failed to fetch channel third-party emotes:', err)
                        );
                    }
                }
                return; // ROOMSTATE messages don't need further processing as chat messages
            }

            if (command === 'PRIVMSG') { // Handle chat messages
                this.handlePrivMsg(message, tags);
            } else if (command === 'USERNOTICE') { // Handle sub/resub/gift/raid events
                this.handleUserNotice(message, tags);
            } else if (command === 'CLEARMSG') { // A moderator deleted one message
                this.handleClearMsg(tags);
            } else if (command === 'CLEARCHAT') { // A ban, a timeout, or a full chat clear
                this.handleClearChat(tags);
            }
        });
    }

    /**
     * Return the command of a raw IRC line (e.g. "PRIVMSG"), skipping the tags
     * and the source prefix. Tag values never contain spaces (IRCv3 escapes them
     * as \s), so the first space always ends the tag section.
     */
    parseIRCCommand(message) {
        let rest = message;
        if (rest.startsWith('@')) {
            const space = rest.indexOf(' ');
            if (space === -1) return '';
            rest = rest.slice(space + 1);
        }
        if (rest.startsWith(':')) {
            const space = rest.indexOf(' ');
            if (space === -1) return '';
            rest = rest.slice(space + 1);
        }
        return rest.split(' ', 1)[0];
    }

    /**
     * CLEARMSG: a moderator deleted a single message.
     * @see https://dev.twitch.tv/docs/chat/irc/#clearmsg
     */
    handleClearMsg(tags) {
        const targetMsgId = tags['target-msg-id'];
        if (targetMsgId) this.chatRenderer.removeMessageById?.('twitch', targetMsgId);
    }

    /**
     * CLEARCHAT: with target-user-id, a user was banned or timed out, so remove
     * that user's messages. Without it, a moderator cleared the whole chat, so
     * remove every Twitch message and leave other platforms alone.
     * @see https://dev.twitch.tv/docs/chat/irc/#clearchat
     */
    handleClearChat(tags) {
        const targetUserId = tags['target-user-id'];
        if (targetUserId) {
            this.chatRenderer.removeMessagesByUser?.('twitch', targetUserId);
        } else {
            this.chatRenderer.clearPlatformMessages?.('twitch');
        }
    }

    /**
     * Parse IRC v3 tags
     */
    parseIRCTags(message) {
        const tags = {};
        if (message.startsWith('@')) {
            try {
                const tagPart = message.slice(1, message.indexOf(' '));
                tagPart.split(';').forEach(tag => {
                    // Split on the first '=' only: IRCv3 tag values may contain '='
                    const eqIdx = tag.indexOf('=');
                    if (eqIdx !== -1) {
                        const key = tag.slice(0, eqIdx);
                        if (key) tags[key] = tag.slice(eqIdx + 1);
                    }
                });
            } catch (err) {
                console.error('Error parsing IRC tags:', err);
            }
        }
        return tags;
    }

    /**
     * Decode IRCv3 tag value escape sequences
     * @see https://ircv3.net/specs/extensions/message-tags.html#escaping-values
     */
    unescapeTagValue(value) {
        if (!value) return '';
        return value
            .replace(/\\s/g, ' ')
            .replace(/\\:/g, ';')
            .replace(/\\r/g, '\r')
            .replace(/\\n/g, '\n')
            .replace(/\\\\/g, '\\');
    }

    /**
     * Parse emote tag string into a structured object
     * Shared by handlePrivMsg and handleUserNotice
     *
     * Twitch gives emote positions in Unicode code points, but the renderer
     * slices strings by UTF-16 code units. An emoji such as 😂 is one code point
     * and two code units, so each one before an emote would shift it. When the
     * message text is given, the positions are converted to code units here.
     * @param {string} emotesTag - Raw emotes tag value (e.g. "25:0-4,12-16/30:6-9")
     * @param {string|null} message - The text that the positions refer to
     * @returns {Object|null} - Parsed emotes object or null
     */
    parseEmoteTags(emotesTag, message = null) {
        if (!emotesTag) return null;
        try {
            // cpToUtf16[i] is the code-unit index of code point i; the last entry is the full length
            let cpToUtf16 = null;
            if (typeof message === 'string') {
                cpToUtf16 = [];
                let utf16Idx = 0;
                for (const ch of message) {
                    cpToUtf16.push(utf16Idx);
                    utf16Idx += ch.length;
                }
                cpToUtf16.push(utf16Idx);
            }

            const emotes = {};
            emotesTag.split('/').forEach(group => {
                if (!group?.includes(':')) return;
                const [emoteId, positions] = group.split(':');
                if (!emoteId || !positions) return;
                const ranges = [];
                for (const pos of positions.split(',')) {
                    if (!pos?.includes('-')) continue;
                    if (!cpToUtf16) {
                        ranges.push(pos);
                        continue;
                    }
                    const [start, end] = pos.split('-').map(n => parseInt(n, 10));
                    if (!isNaN(start) && !isNaN(end) && start >= 0 && start <= end && end + 1 < cpToUtf16.length) {
                        ranges.push(`${cpToUtf16[start]}-${cpToUtf16[end + 1] - 1}`);
                    }
                }
                if (ranges.length > 0) emotes[emoteId] = ranges;
            });
            return emotes;
        } catch (err) {
            console.error('Error parsing emotes:', err, emotesTag);
            return null;
        }
    }

    /**
     * Handle PRIVMSG (chat message)
     */
    handlePrivMsg(message, tags) {
        // Extract username (prefer display-name tag)
        let username = tags['display-name'] || message.match(/:(.*?)!/)?.[1] || 'Anonymous';

        // Extract message content
        let messageContent = this.extractTrailingParam(message, 'PRIVMSG');

        // If broadcasterId hasn't been set yet (e.g. from ROOMSTATE), try to get it from PRIVMSG tags
        if (!this.currentBroadcasterId && tags['room-id']) {
            this.currentBroadcasterId = tags['room-id'];
            console.log(`Got broadcaster ID from PRIVMSG: ${this.currentBroadcasterId}`);
            this.chatRenderer.setCurrentBroadcasterId(this.currentBroadcasterId);
            this.badgeManager.fetchChannelBadges(this.currentBroadcasterId);
            if (this.thirdPartyEmoteManager && this.configManager.config.thirdPartyEmotes !== false) {
                this.thirdPartyEmoteManager.fetchChannelEmotes(this.currentBroadcasterId).catch(err =>
                    console.warn('Failed to fetch channel third-party emotes:', err)
                );
            }
        }

        // Detect /me (ACTION) messages: IRC format is \x01ACTION <msg>\x01
        let isAction = false;
        if (messageContent.startsWith('\x01ACTION ') && messageContent.endsWith('\x01')) {
            isAction = true;
            messageContent = messageContent.slice(8, -1); // Strip \x01ACTION  and trailing \x01
        } else if (messageContent.startsWith('ACTION ') && messageContent.endsWith('\x01')) {
            // Sometimes the leading \x01 is already stripped
            isAction = true;
            messageContent = messageContent.slice(7, -1);
        } else if (messageContent.startsWith('\x01ACTION ')) {
            // Sometimes the trailing \x01 is already stripped
            isAction = true;
            messageContent = messageContent.slice(8);
        } else if (messageContent.startsWith('ACTION ')) {
            // Both control chars stripped
            isAction = true;
            messageContent = messageContent.slice(7);
        }

        // Parse emotes after the ACTION wrapper is gone: Twitch counts /me
        // emote positions from the start of the action text.
        const emotes = this.parseEmoteTags(tags.emotes, messageContent);

        this.chatRenderer.addChatMessage({
            platform: 'twitch',
            id: tags.id || null,
            userId: tags['user-id'] || null,
            username,
            message: messageContent,
            color: tags.color || null,
            emotes,
            tags,
            isAction
        });
    }

    /**
     * Extract the trailing parameter (the text after " :") of a channel command
     * such as PRIVMSG or USERNOTICE. Anchors on the first occurrence of the
     * command + channel so the same string appearing inside the user's text
     * cannot truncate it.
     * @returns {string} The trailing text, or '' if the line has none
     */
    extractTrailingParam(message, command) {
        const re = new RegExp(`(?:^|\\s)${command}\\s+#\\S+\\s+:(.*)$`, 's');
        return message.match(re)?.[1] ?? '';
    }

    /**
     * Handle USERNOTICE (sub, resub, gift sub, raid, announcement, etc.)
     * These events arrive via IRC when twitch.tv/commands capability is requested.
     */
    handleUserNotice(message, tags) {
        const msgId = tags['msg-id'];
        if (!msgId) return;

        const displayName = tags['display-name'] || tags.login || 'Someone';
        const systemMsg = this.unescapeTagValue(tags['system-msg']);

        // Extract optional user message (e.g. resub share text)
        const userMessage = this.extractTrailingParam(message, 'USERNOTICE');

        // Parse emotes against the text that gets rendered: the user message, or the
        // system-msg fallback that announcements use when the user message is empty
        const emotes = this.parseEmoteTags(tags.emotes, userMessage || systemMsg);

        // Sub plan display name
        const subPlanMap = { 'Prime': 'Prime', '1000': 'Tier 1', '2000': 'Tier 2', '3000': 'Tier 3' };
        const subPlan = subPlanMap[tags['msg-param-sub-plan']] || tags['msg-param-sub-plan'] || '';

        let eventData = null;

        switch (msgId) {
            case 'sub':
                eventData = {
                    eventType: 'sub',
                    icon: 'star',
                    text: `${displayName} subscribed${subPlan ? ` with ${subPlan}` : ''}!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;

            case 'resub': {
                const months = tags['msg-param-cumulative-months'] || '?';
                const showStreak = tags['msg-param-should-share-streak'] === '1';
                const streak = tags['msg-param-streak-months'];
                let text = `${displayName} resubscribed for ${months} months${subPlan ? ` with ${subPlan}` : ''}!`;
                if (showStreak && streak) {
                    text += ` (${streak} month streak)`;
                }
                eventData = {
                    eventType: 'resub',
                    icon: 'star',
                    text, userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'subgift': {
                const recipient = tags['msg-param-recipient-display-name'] || 'someone';
                eventData = {
                    eventType: 'subgift',
                    icon: 'gift',
                    text: `${displayName} gifted a ${subPlan || 'Tier 1'} sub to ${recipient}!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'submysterygift': {
                const giftCount = tags['msg-param-mass-gift-count'] || '?';
                eventData = {
                    eventType: 'submysterygift',
                    icon: 'gift',
                    text: `${displayName} is gifting ${giftCount} ${subPlan || 'Tier 1'} subs to the community!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'raid': {
                const viewerCount = tags['msg-param-viewerCount'] || '?';
                eventData = {
                    eventType: 'raid',
                    icon: 'swords',
                    text: `${displayName} is raiding with ${viewerCount} viewers!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'announcement': {
                const announcementColor = tags['msg-param-color'] || 'PRIMARY';
                eventData = {
                    eventType: 'announcement',
                    icon: 'megaphone',
                    text: `${displayName}`,
                    announcementColor,
                    userMessage: userMessage || systemMsg,
                    emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'bitsbadgetier': {
                const threshold = tags['msg-param-threshold'] || '?';
                eventData = {
                    eventType: 'bitsbadgetier',
                    icon: 'gem',
                    text: `${displayName} earned a new ${threshold} Bits badge!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'giftpaidupgrade': {
                const sender = tags['msg-param-sender-name'] || tags['msg-param-sender-login'] || 'someone';
                eventData = {
                    eventType: 'giftpaidupgrade',
                    icon: 'star',
                    text: `${displayName} is continuing their gifted sub from ${sender}!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            case 'primepaidupgrade':
                eventData = {
                    eventType: 'primepaidupgrade',
                    icon: 'star',
                    text: `${displayName} converted from Prime to a ${subPlan || 'paid'} sub!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;

            case 'modiversary': {
                // Twitch's system-msg for this event omits the username
                // ("has been a moderator for 6 months!"), so build our own text.
                const months = tags['msg-param-months'] || '?';
                eventData = {
                    eventType: 'modiversary',
                    icon: 'shield',
                    text: `${displayName} has been a moderator for ${months} months!`,
                    userMessage, emotes, tags,
                    color: tags.color || null
                };
                break;
            }

            default:
                // Unknown USERNOTICE type — render with system-msg fallback
                if (systemMsg) {
                    eventData = {
                        eventType: 'unknown',
                        icon: 'info',
                        text: systemMsg,
                        userMessage, emotes, tags,
                        color: tags.color || null
                    };
                }
                break;
        }

        if (eventData) {
            eventData.platform = 'twitch';
            this.chatRenderer.renderTwitchEvent(eventData);
        }
    }

    /**
     * Disconnect from chat
     */
    disconnect() {
        if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
            this.isExplicitDisconnect = true;
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
            this.reconnectAttempts = 0;
            this.socket.close();
        } else {
            // No live socket, but a reconnect may still be armed: during backoff
            // this.socket is null. Cancel it, or an explicit disconnect would be
            // undone by a retry the user can no longer stop.
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
            this.reconnectAttempts = 0;
            this.channel = '';
            this.isExplicitDisconnect = false;
            this.emitConnectionChange(false, '', 'disconnected');
        }
    }

    /**
     * Schedule a reconnection attempt
     */
    scheduleReconnect(channelToReconnect) {
        // Retry indefinitely, as YouTubeChatSource does. A capped attempt count meant any
        // outage longer than the total backoff ended Twitch chat for the rest of the stream.
        const delay = Math.min(
            this.INITIAL_RECONNECT_DELAY * Math.pow(2, this.reconnectAttempts),
            this.MAX_RECONNECT_DELAY
        );

        this.reconnectAttempts++;
        console.log(`Scheduling reconnect attempt ${this.reconnectAttempts} in ${delay}ms`);

        this.reconnectTimer = setTimeout(() => {
            if (!this.isExplicitDisconnect && channelToReconnect) {
                console.log(`Attempting to reconnect to ${channelToReconnect}...`);
                this.connect(channelToReconnect);
            }
        }, delay);
    }

    /**
     * Check if connected
     */
    isConnected() {
        return this.socket && this.socket.readyState === WebSocket.OPEN;
    }

    /**
     * Check if currently connected, connecting, or actively attempting to reconnect.
     */
    isActive() {
        return this.isConnected() || this.isConnecting || this.reconnectTimer !== null;
    }

    /**
     * Get current channel
     */
    getCurrentChannel() {
        return this.channel;
    }

    getCurrentTarget() {
        return this.channel;
    }
}


