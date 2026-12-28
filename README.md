# CoC7 Compact Chat Cards

A [Foundry VTT](https://foundryvtt.com/) module that makes the chat cards of the [Call of Cthulhu 7th Edition system](https://github.com/Miskatonic-Investigative-Society/CoC7-FoundryVTT) cleaner and more compact. The module mainly changes the appearance of the cards and how they're laid out. The system’s data and workflows remain unchanged. Exceptions are listed under Features (ammo reload, automatic Sanity step, Player empowerment).

**Features**
- Restyled cards for skill, combined, opposed, combat and damage rolls
- Clickable dice boxes for bonus and penalty dice, also in the roll dialog
- Card headers with the actor or token image and player color
- Spell and book cards show the item’s image and name as a title
- Adds a ‘Reloading a shot’ button on ranged attack cards that sets the weapon's ammo to 1 so the shot can be fired. Toggle it off and the ammo goes back to 0.
- Respects the CoC7 setting ‘Disregard ammo count’: with it enabled, a single shot or burst with 0 ammo hits and rolls damage normally. The weapon's ammo is not changed.
- Sanity checks: after a failed roll the card goes straight to the Sanity loss (the ‘Involuntary action performed’ step is pressed automatically while a GM is connected).
<img width="3322" height="1869" alt="IMG_1823" src="https://github.com/user-attachments/assets/57235cb8-b460-4bb4-9a82-ae88a3033eaa" />

## Usage

The module follows two settings of the CoC7 system. Please check them after installing (**Game Settings → Call of Cthulhu 7th Edition**):

- **Use token image** (default: disabled): when this option is enabled, the module shows the token images on all chat cards (instead of the actor images).
- **Disregard Ammo count** (default: disabled): when this option is enabled, an empty weapon can be fired and ‘Reloading a shot’ doesn't change the weapon's ammo.

The module itself has these settings (**Game Settings → CoC7 Compact Chat Cards**):

- **Immediate roll on right click** (default: disabled): when this option is enabled, a right click on an attribute, characteristic or skill on a sheet immediately rolls at Regular difficulty. Shift + right click opens the opposed check with options. The sheet tooltips are changed to match.
- **Player empowerment** (default: disabled): when this option is enabled, players can make combined rolls without a connected GM and choose ‘Any’ or ‘All’ before rolling. They can also set the modifiers on their own melee and ranged attacks. While a GM is connected, they can also use the dice slider on their own combat cards (attack and response). ‘Automatic success’ stays with the GM.
- **Header colors** (default: user colors): colors all chat card headers either with each user's color or with one color for all.
- **Single header color** (default: dark grey): the color used for the 'One color for all' setting.

## Requirements

- Foundry VTT 14+ (tested with 14.371)
- Call of Cthulhu 7th Edition system 9.2+ (tested with 9.2)
- English, German, Spanish or French interface (The module has only been tested in English. The other languages should also work, since the chat cards are read through CoC7’s translation keys and labels for them are included.)

## Installation

In Foundry's setup screen, open **Add-on Modules**, click **Install Module** and paste this manifest URL:

```
https://github.com/Vogliadicone/coc7-compact-chat-cards/releases/latest/download/module.json
```

Then enable the module in your world under **Manage Modules**.

## Issues

If a chat card isn't displayed correctly, or if you would like me to add another language, please [open an issue](https://github.com/Vogliadicone/coc7-compact-chat-cards/issues).

## AI Usage Disclaimer

This module has been developed with the help of AI (Claude). The code has been reviewed and tested by me.

## License

[MIT](LICENSE). This is an unofficial fan module, not endorsed by Chaosium Inc.
