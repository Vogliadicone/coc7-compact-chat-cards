# CoC7 Compact Chat Cards

A [Foundry VTT](https://foundryvtt.com/) module that makes the chat cards of the [Call of Cthulhu 7th Edition system](https://github.com/Miskatonic-Investigative-Society/CoC7-FoundryVTT) cleaner and more compact. The module mainly changes the appearance of the cards and how they're laid out. The system’s data and workflows remain unchanged.

**Features**
- Restyled cards for skill, combined, opposed, combat and damage rolls
- Clickable dice boxes for bonus and penalty dice, also in the roll dialog
- Card headers with the token image and player color
- Adds a ‘Reloading a shot’ button on ranged attack cards sets the weapon's ammo to 1 so the shot can be fired. Toggle it off and the ammo goes back to 0.
- Respects the CoC7 setting ‘Disregard ammo count’: with it enabled, a single shot or burst with 0 ammo hits and rolls damage normally. The weapon's ammo is not changed.
- Sanity checks: after a failed roll the card goes straight to the Sanity loss (the ‘Involuntary action performed’ step is pressed automatically while a GM is connected).
<img width="3322" height="1869" alt="IMG_1823" src="https://github.com/user-attachments/assets/57235cb8-b460-4bb4-9a82-ae88a3033eaa" />

## Requirements

- Foundry VTT 14+ (tested with 14.371)
- Call of Cthulhu 7th Edition system 9.2+ (tested with 9.2)
- English or German interface (The module has only been tested in English. German should also work, since the chat cards are read through CoC7’s translation keys and German labels are included.)

## Installation

In Foundry's setup screen, open **Add-on Modules**, click **Install Module** and paste this manifest URL:

```
https://github.com/Vogliadicone/coc7-compact-chat-cards/releases/latest/download/module.json
```

Then enable the module in your world under **Manage Modules**.

## Issues

If a chat card isn't displayed correctly, or if you would like me to add another language, please [open an issue](https://github.com/Vogliadicone/coc7-compact-chat-cards/issues).

## License

[MIT](LICENSE). This is an unofficial fan module, not endorsed by Chaosium Inc.
