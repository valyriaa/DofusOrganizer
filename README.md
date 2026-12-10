![Logo](app/assets/images/logo/124.png)
---

# Organizer-Dofus

[![Discord](https://img.shields.io/badge/Discord-%235865F2.svg?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/dofus-organizer)

![Logo](media/screen1.png)

---

*Windows-only*

**An experimental, educational and scriptable framework for Dofus Unity and Dofus Retro.**
an experimental environment for exploring scripting, process interaction, runtime instrumentation and extensible tooling around Dofus clients.

> **This project is NOT designed, intended or maintained for botting.**
>
> It is an educational project intended for experimentation, research and learning. It does not aim to automate gameplay or provide unfair advantages.

---

## Illustration

![IDE](media/ide.png) 

![Video](media/movements.gif) 

>
> In this example, the agent uses the Map/Navigator Apis in [game-skills](agents/skills/organizer-dofus/game-skills/map-api.md)

![Video](media/fm.gif) 

>
> In this example, the agent uses the Fm controller Apis in [game-skills](agents/skills/organizer-dofus/game-skills/smithmagic/retro-smithmagic.md)

---

## Overview

**Organizer-Dofus** is a free and open-source experimental framework built around two game environments:

- **Dofus Unity (Dofus 3)**
- **Dofus Retro**

The project provides a scriptable runtime, an isolated JavaScript execution environment and a collection of experimental APIs that allow exploring interactions with supported game processes.

For the local MCP server and OpenCode-compatible agent skill, see [agent integration](agents/README.md).

---


## Scripting environment

One of the main components of Organizer-Dofus is its JavaScript scripting runtime, implemented using Node.js `vm.createContext()`.

Each script executes inside its own isolated VM context and receives a predefined collection of APIs.

Scripts can use asynchronous operations, event handlers, timers, logging and different storage mechanisms.

### Available global APIs

| API | Description |
|---|---|
| `Environment` | Information about the current execution environment and associated process. |
| `Debug` | Script logging with `info()`, `warn()` and `error()`. |
| `Cache` | Persistent, account-scoped runtime cache. |
| `Temp` | Temporary, account-scoped cache. |
| `StaticCache` | Shared cache across script instances. |
| `Http` | Basic HTTP GET and POST requests. |
| `Proccess` | Experimental process interaction wrapper. |
| `Net` | Experimental networking interface; incomplete. |
| `Queue` | Queue utility exposed to scripts. |
| `GamePacket` | Game packet utility exposed to scripts. |
| `Electron` | Dofus Retro-only CDP access (`available`, `evaluate()`, `send()`). See the [Electron scripting example](agents/skills/organizer-dofus/references/scripting.md#electron-dofus-retro-only). |
| `Il2cpp` | Unity runtime/version and metadata inspection via `status()`, `unityVersion()`, `assemblies()`, `classes()`, `class()`, `fields()`, `methods()`, `properties()`, `relationships()`, `enumValues()` and `staticField()`. See the [Il2cpp scripting example](agents/skills/organizer-dofus/references/scripting.md#il2cpp) and [extended discovery examples](agents/skills/organizer-dofus/references/il2cpp.md). |
| `Buffer` | Node.js Buffer implementation. |

> More Examples in [skills/organizer-dofus/references](agents/skills/organizer-dofus/references/scripting.md)

---

## Current integrations

- **Dofus Unity:** versioned protocol export and mapping status, IL2CPP metadata inspection, and version-gated outgoing packet handling.
- **Dofus Retro:** text-protocol parsing/encoding, shared versioned mapping metadata, local map extraction, and mapping-gated outgoing packet handling.
- **External agents:** an authenticated, app-hosted MCP Streamable HTTP server with live-state and recording workflows. See [agent integration](agents/README.md).

---

## Installation & Usage

Organizer-Dofus currently targets Windows and relies on native dependencies for its experimental process and runtime integrations.

### Dependencies

- [**Frida**](https://frida.re/) — Dynamic instrumentation.
- [**MinHook**](https://github.com/TsudaKageyu/minhook) — API hooking.
- [**OpenCV**](https://github.com/opencv/opencv) — Image and frame processing.

### OpenCV & MinHook builds

The versions and release sources for OpenCV and MinHook can be customized using environment variables:

- `MIN_HOOK_RELEASES` – URL for MinHook releases.
- `MIN_HOOK_VERSION` – Specific MinHook version.
- `MIN_HOOK_PATH` – Local path to a prebuilt MinHook.
- `OPENCV_VERSION` – OpenCV version.
- `OPENCV_RELEASES` – URL for OpenCV releases.

**Requirements:**

- Node.js 20 or higher.
- C++ build tools (Microsoft Visual Studio 2022 or newer).

### Build (choose architecture)

```bash
git clone "https://github.com/valyriaa/DofusOrganizer"
cd app/
npm install
npm run build:core:ia32
```

Or:

```bash
git clone "https://github.com/valyriaa/DofusOrganizer"
cd app/
npm install
npm run build:core:x64
```

### Run the application

```bash
npm start
```

---

## Packaging

For 32-bit:

```bash
npm run package:ia32
```

For 64-bit:

```bash
npm run package:x64
```

---

## Development status

The project has been developed incrementally, using a combination of different AI/LLM models and manually written code.

The priority was experimentation and exploring the framework's possibilities rather than maintaining a finalized architecture.

As a result, parts of the codebase are inconsistent, experimental, poorly structured or unnecessarily complex.

A broader refactoring effort may happen in the future, potentially involving:

- A cleaner and more consistent architecture.
- Better separation between game integrations and the scripting runtime.
- Improved documentation and examples.
- Better testing and error handling.

---

## Community

Contributions, suggestions, discussions and technical experimentation are welcome.

Feel free to open issues or submit pull requests.

Questions? Join the community on [**Discord**](https://discord.gg/invite/dofus-organizer).

---

## Disclaimer & Trademarks

Organizer-Dofus is an independent, community-driven, educational and open-source project.

**Dofus, Dofus Retro, Dofus Unity and all associated names, logos, characters, assets and trademarks are the exclusive property of Ankama Games and their respective owners.**

Organizer-Dofus is not affiliated with, endorsed by, sponsored by or officially associated with Ankama Games.

This project does not claim ownership of any Ankama intellectual property. All trademarks and game-related intellectual property remain with their respective owners.

The project is provided for educational and experimental purposes only.

---

## License

Organizer-Dofus is **free and open source**. Contributions are welcome!
