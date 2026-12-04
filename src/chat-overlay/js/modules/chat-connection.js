import { TwitchChatSource } from './twitch-chat-source.js';
import { YouTubeChatSource } from './youtube-chat-source.js';
import { AltStreamChatSource } from './altstream-chat-source.js';

export class ChatConnection {
    constructor(configManager, chatRenderer, badgeManager, cheermoteManager, thirdPartyEmoteManager = null) {
        this.twitch = new TwitchChatSource(configManager, chatRenderer, badgeManager, cheermoteManager, thirdPartyEmoteManager);
        this.youtube = new YouTubeChatSource(configManager, chatRenderer);
        this.altstream = new AltStreamChatSource(configManager, chatRenderer);
        this.callbacks = [];
        this.twitch.onConnectionChange((c, t, s, a) => this.emit('twitch', c, t, s, a));
        this.youtube.onConnectionChange((c, t, s, a) => this.emit('youtube', c, t, s, a));
        this.altstream.onConnectionChange((c, t, s, a) => this.emit('altstream', c, t, s, a));
    }

    get currentBroadcasterId() {
        return this.twitch.currentBroadcasterId;
    }

    connectTwitch(channel) { return this.twitch.connect(channel); }
    connectYouTube(target) { return this.youtube.connect(target); }
    connectAltStream(channel, opts) { return this.altstream.connect(channel, opts); }
    disconnectTwitch() { this.twitch.disconnect(); }
    disconnectYouTube() { this.youtube.disconnect(); }
    disconnectAltStream() { this.altstream.disconnect(); }

    isTwitchConnected() { return this.twitch.isConnected(); }
    isYouTubeConnected() { return this.youtube.isConnected(); }
    isAltStreamConnected() { return this.altstream.isConnected(); }
    isTwitchActive() { return this.twitch.isActive(); }
    isYouTubeActive() { return this.youtube.isActive(); }
    isAltStreamActive() { return this.altstream.isActive(); }
    getPlatformState(platform) { return this[platform]?.getState?.() || 'disconnected'; }
    getTwitchChannel() { return this.twitch.getCurrentTarget(); }
    getYouTubeTarget() { return this.youtube.getCurrentTarget(); }
    getAltStreamChannel() { return this.altstream.getCurrentTarget(); }

    // Legacy methods for backwards compat
    connect(channel) { return this.connectTwitch(channel); }
    disconnect() { this.disconnectTwitch(); }
    isConnected() { return this.isTwitchConnected(); } // Fallback to Twitch status
    getCurrentChannel() { return this.getTwitchChannel(); }

    onConnectionChange(cb) { this.callbacks.push(cb); }
    emit(platform, connected, target, state, attempt) {
        for (const cb of this.callbacks) cb(platform, connected, target, state, attempt);
    }
}
