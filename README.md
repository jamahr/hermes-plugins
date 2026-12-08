[![Three phone screens: Hermes asks for an API key, Hermes sends a password you tap Reveal on, and the password shown once.](secure-share/docs/images/01-phone-ask-send-reveal.png)](secure-share/)

# Hermes plugins

**Small, tested plugins for a self-hosted Hermes Agent.**

[Hermes Agent](https://hermes-agent.nousresearch.com) is the open-source AI agent from Nous Research that you run on your own server.

**Who it is for:** people who run their own Hermes. One folder per plugin, each with its own README and tests.

[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![status: prototype](https://img.shields.io/badge/status-prototype-informational)

> **Prototype:** built with AI, not security-audited. Each plugin's README has a Limits section.

## Plugins

| Plugin | What it does | Status | Install |
|---|---|---|---|
| [secure-share](secure-share/) | One-time links that keep your passwords and API keys out of the agent chat. | prototype | `cp -r secure-share ~/.hermes/plugins/secure-share && hermes plugins enable secure-share` |
| [artifact-hub](artifact-hub/) | A private home for HTML artifacts and Spaces, on the dashboard and desktop. | prototype | `cp -r artifact-hub ~/.hermes/plugins/artifact-hub && hermes plugins enable artifact-hub` |
| [project-home](project-home/) | A Projects hub for Hermes Desktop: project notes, instructions, context files, memory and scheduled tasks in one place. | prototype | `cp -r project-home ~/.hermes/plugins/project-home && hermes plugins enable project-home` |
| [hermes-focus](hermes-focus/) | A FOCUS tab for Hermes Desktop that triages your chats into Now, Waiting, Snoozed and Backlog. | prototype | `d="${HERMES_HOME:-$HOME/.hermes}/plugins"; mkdir -p "$d" && [ ! -e "$d/hermes-focus" ] && cp -R hermes-focus "$d/" && hermes plugins enable hermes-focus` (server half, first install; replacing and the tab: see its README) |
| [hermes-spaces](hermes-spaces/) | Spaces: a bot, a living HTML view it keeps current, and an Ask panel beside it, on Hermes Desktop. | prototype | `cp -r hermes-spaces ~/.hermes/plugins/hermes-spaces && hermes plugins enable hermes-spaces` |

## Using a plugin

1. Clone this repo.
2. Copy the plugin folder into `~/.hermes/plugins/`.
3. Run `hermes plugins enable <name>` and restart the dashboard if the plugin's README says so.

On the Mac app, plugins with a Desktop half (artifact-hub, project-home, hermes-focus, hermes-spaces) install from **Capabilities → Plugins → Install from Git** with `jamahr/hermes-plugins/<name>`.

Read the plugin's own README first, especially its Limits section.

## Security

See [SECURITY.md](SECURITY.md). This repo handles secrets, so please report problems privately.

## License

MIT. See [LICENSE](LICENSE).
