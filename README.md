# My Assistant

A personal AI assistant with two "masters":
- **Vanessa**: assistant (messages, reminders, calls, to-do lists, Gmail/Drive, PC control)
- **Mark**: project manager who opens and closes AI "divisions" (marketing, creative...)

Status: **Phase 1 started**. Core, modules, to-do and chat with Vanessa work. Vanessa's personality is in `config/agents/vanessa.md`.

## Start it

```
cd C:\Users\User\my-assistant
npm.cmd start
```
Then open **http://localhost:3000** in Chrome. Stop it with **Ctrl + C**.

## Where things are

| Folder / file | What it is |
|---|---|
| `core/` | The small, stable heart. Rarely changes. |
| `modules/` | One folder per feature. Add, remove or switch off freely. |
| `modules/_template/` | Copy this to make a new module. |
| `config/modules.json` | Which modules are **on/off** (the app's toggles edit this too). |
| `config/models.json` | Which AI model plays which role. One line to upgrade. |
| `apps/pwa/` | The app screen (phone + laptop). |
| `.env` | **Your secret keys. Never uploaded.** Make it from `.env.example`. |
| `data/` | Local test data (moves to Supabase in Phase 1). Never uploaded. |

## Switching a feature on/off
Use the toggle in the app, or edit `config/modules.json`: `"enabled": true` / `false`.
A module that's missing a key from `.env` is skipped with a warning. Nothing else breaks.

## Adding a feature
1. Copy `modules/_template` to `modules/<new-name>`.
2. Edit its `module.json` and `index.ts` (or ask Claude to).
3. Switch it on.

## Safety rules built in
- Modules can't reach into each other. They only talk through events.
- Anything that sends, deletes or spends is marked `needsApproval`.
- If the API credit runs out, the AI **pauses** and resumes after you top up. It doesn't crash.
- The server only listens on this PC until we deliberately put it online.
