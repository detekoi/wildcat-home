---
title: "Wildcat Now Works on AltStream"
date: 2026-12-04
description: "WildcatSage, WildcatTTS, and the Chat Overlay now work in AltStream channels. You sign in with a bot token, so you do not need a Twitch account."
tags: [platform]
---

A lot of streamers I know are moving to [AltStream](https://altstream.online/), following the announcement of new leadership at Twitch that can make the platform unsafe for LGBTQIA+ and BIPOC streamers and viewers. WildcatSage, WildcatTTS, and the Chat Overlay now work in AltStream channels. You do not need a Twitch account for any of them, but core functionality at AltStream is tied to verification with a Discord or Twitch account.

An AltStream channel is its own channel with its own settings. If you stream on both platforms, you have two setups, and you can copy your Twitch one across (more on that below).

## The Chat Overlay

Setup is simple: open the [Chat Overlay](https://wildcat.chat/chat-overlay/), choose AltStream as the platform, and type your username. Badges, emotes, stickers, pronouns, and stream events load without any more setup.

An 18+ or login-only channel needs a bot token before AltStream will hand over its chat. You paste that token into the overlay settings inside OBS. It stays in that browser source and does not sync to the cloud.

## WildcatSage and WildcatTTS

Both bots are invite-only on AltStream, the same as on Twitch. If you want in, use the [contact form](https://parfaitfair.com/#contact) and tell me your AltStream username.

AltStream has no "Sign in with AltStream" button for outside apps yet, so sign-in works with a bot token that you make yourself:

1. In AltStream, go to Settings, then Channel Bots.
2. Type a bot name. You can use `WildcatBot` for Sage and `WildcatTTS` for TTS, but you can also use your own name, or whatever you like.
3. Select Generate Bot Token and copy it.
4. Paste it into the [Sage dashboard](https://bot.wildcat.chat/) or the [TTS dashboard](https://tts.wildcat.chat/).

Make one token for each bot. The name you type is the name the bot uses in your chat, with a BOT badge next to it. There is no bot account to invite and no mod step.

Treat the token like a password, because anyone who has it can open your dashboard. If it leaks, revoke it on the same AltStream page and make a new one. Save the token in a password manager or somewhere safe, because you cannot view it again after closing the dialog.

## What works

Sage answers commands and @ mentions. Custom commands, timed messages, quotes, and the chat games all work, and so does channel memory. `!so` uses AltStream's own shoutout card, and Sage can shout out raiders with it too. It can also say something in chat for Ko-fi tips, memberships, shop orders, and raids.

TTS reads chat in every mode except the ones built on cheers, and all the `!tts` commands work. It announces tips, memberships, shop orders, and raids. If a mod deletes a message while it is being read, the audio stops.

Channel points work for both bots, with one difference from Twitch: the bots cannot create rewards on AltStream. You create the reward under Settings > Channel Points, then pick it in the dashboard. That covers the Daily Check-In for Sage and the text-to-speech reward for TTS. When a redemption goes through, the bot marks it fulfilled. When the bot cannot use it (for example, a TTS message with a blocked link in it), the bot refunds the points.

Some Twitch things have no AltStream version: follow events, gift subs, cheers, the VIP role, ad notifications, and `!followage`. The dashboards hide the cards for those.

## Bringing your Twitch setup over

Each dashboard has an Import from Twitch card. It asks Twitch who you are, copies your settings to the AltStream channel, and leaves the Twitch channel alone.

For Sage that means custom commands, timed messages, quotes, personality, game settings, and the check-in text. For TTS it means voice, mode, banned words, pronunciations, and the reading options. Viewer data stays behind, because a viewer has a different ID on each platform. Check-in counts and game scores start again from zero.

Sage's import runs once and never replaces anything you already set, so do it before you change settings by hand.

After I imported my own channel, the check-in reply ended with `parfai14Parfait`. That is a Twitch emote, and on AltStream it shows up as plain text. Look through your imported commands for emote codes and swap them out.

## AltStream's rule about generative AI

AltStream's community guidelines forbid "Promotion or glorification of generative AI" (their wording). A model writes or speaks some of what these bots put out, so read that rule before you switch everything on. I do not know where AltStream staff draw the line, so this is the setup that I suggest to stay inside it.

Write your own text. Custom commands, the check-in reply, and timed messages can each use either a fixed response that you type or an AI prompt. On AltStream, use the fixed response. Then the words in chat are yours, and they are the same every time.

If you do leave AI replies on, turn on De-Slop. It is a switch in the Bot tab of the Sage dashboard, or a mod can type:

```
!deslop on
```

With it on, Sage drops the "clockable" LLM phrasing from what it writes. 

You can also switch off the parts that you do not need. Auto-chat and the stream event messages each have their own switch in the dashboard.

It's worth nothing that no content on any stream using Wildcat trains any AI models, ever.

## Setup guides

- [WildcatSage on AltStream](https://docs.wildcat.chat/sage-altstream.html)
- [WildcatTTS on AltStream](https://docs.wildcat.chat/tts-altstream.html)
- [Chat Overlay setup](https://docs.wildcat.chat/overlay-obs.html)

AltStream's API is still an early preview. I tested chat, commands, rewards, and shoutouts on a live channel, but not yet a real tip, membership, shop order, or raid. If one of those looks wrong in your channel, tell me through the contact form.
