// CoC7 Compact Chat Cards
const MODULE_ID = "coc7-compact-chat-cards";

// --- World settings (Keeper only) ---
const redrawChat = async () => {
  for (const message of game.messages.contents) {
    if (!document.querySelector(`.chat-message[data-message-id="${message.id}"]`)) continue;
    await ui.chat.updateMessage(message);
  }
};

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "rightClickRoll", {
    name: "COC7CCC.settings.rightClickRoll.name",
    hint: "COC7CCC.settings.rightClickRoll.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    requiresReload: true
  });
  game.settings.register(MODULE_ID, "playerEmpowerment", {
    name: "COC7CCC.settings.empowerment.name",
    hint: "COC7CCC.settings.empowerment.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: redrawChat
  });
  game.settings.register(MODULE_ID, "headerColorMode", {
    name: "COC7CCC.settings.headerColorMode.name",
    hint: "COC7CCC.settings.headerColorMode.hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      user: "COC7CCC.settings.headerColorMode.user",
      single: "COC7CCC.settings.headerColorMode.single"
    },
    default: "user",
    onChange: redrawChat
  });
  game.settings.register(MODULE_ID, "headerColor", {
    name: "COC7CCC.settings.headerColor.name",
    hint: "COC7CCC.settings.headerColor.hint",
    scope: "world",
    config: true,
    type: new foundry.data.fields.ColorField({ required: true, nullable: false, initial: "#707070" }),
    onChange: redrawChat
  });
});

// The Keeper's single header color, or null when headers use the user colors
const singleHeaderColor = () => {
  if (game.settings.get(MODULE_ID, "headerColorMode") !== "single") return null;
  const color = game.settings.get(MODULE_ID, "headerColor");
  return color?.css ?? String(color);
};

// CoC7's world setting "Use token image": on = token images in the chat cards, off = actor images
const useTokenImage = () => !!game.settings.get("CoC7", "useToken");
for (const hook of ["createSetting", "updateSetting"]) {
  Hooks.on(hook, (setting) => {
    if (setting.key === "CoC7.useToken" && game.ready) redrawChat();
  });
}

const empowered = () => !!game.settings.get(MODULE_ID, "playerEmpowerment");

// Player empowerment: the dice slider on combat cards. CoC7 only lets the Keeper's client change it,
// so a player's choice is sent to the Keeper's client, which sets CoC7's own slider there.
const SOCKET = `module.${MODULE_ID}`;
const COMBAT_CARDS = ["CoC7ChatCombatMelee", "CoC7ChatCombatRanged"];

function setupPlayerSlider() {
  // A Keeper connects or leaves: redraw, so the players' sliders are (un)locked
  Hooks.on("userConnected", (user) => {
    if (user.isGM && !game.user.isGM && empowered()) redrawChat();
  });

  game.socket.on(SOCKET, async (data, senderId) => {
    if (data?.type !== "slider" || !empowered() || game.users.activeGM?.id !== game.user.id) return;
    const user = game.users.get(senderId ?? data.userId);
    const message = game.messages.get(data.messageId);
    const load = message?.flags?.CoC7?.load;
    const value = Number(data.value);
    if (!user || !COMBAT_CARDS.includes(load?.as) || !Number.isInteger(value) || Math.abs(value) > 2) return;
    let actor = null;
    try { actor = fromUuidSync(load.actorUuid ?? load.attackerUuid); } catch (e) { /* ignore */ }
    if (!(actor?.actor ?? actor)?.testUserPermission?.(user, "OWNER")) return;

    const selector = load.as === "CoC7ChatCombatRanged"
      ? `.ranged-targets-option[data-offset="${Number(data.offset)}"] input[type="range"]`
      : 'input[type="range"]';
    let range = document.querySelector(`.chat-message[data-message-id="${message.id}"]`)?.querySelector(selector);
    if (!range) {   // card not on the Keeper's screen: render it, CoC7 then adds its listeners
      const html = await message.renderHTML();
      await new Promise((resolve) => setTimeout(resolve, 100));
      range = html.querySelector(selector);
    }
    if (!range) return;   // already rolled: no slider any more
    range.value = value;
    range.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// Player empowerment: combined rolls are created on the player's own client, with or without a Keeper.
// The card itself is still built by CoC7 (its own socket handler), so the rules are unchanged.
function setupPlayerCombinedRolls() {
  if (game.user.isGM) return;
  const LOCAL = "cc-local";   // stands in for the Keeper while none is connected
  const NEW = "chatCombinedMessageNew";
  const JOIN = "chatCombinedMessageJoin";

  // CoC7 only sends its request if it finds a connected Keeper
  const find = game.users.find;
  game.users.find = function (...args) {
    const found = find.apply(this, args);
    if (found || !empowered() || !new Error().stack?.includes("requestKeeperAction")) return found;
    return { id: LOCAL };
  };

  const createLocal = (config) => {
    for (const handler of game.socket.listeners("system.CoC7")) {
      handler({ type: NEW, config, listener: game.user.id });
    }
  };

  // Same format as CoC7's roll strings: "actorUuid#type#key#modifiers"
  const parseRoll = (text) => {
    const m = text.match(/^([^#]+)#(attribute|characteristic|item|skill)#([^#]+)(?:#(.*))?$/);
    if (!m) return null;
    const mods = (m[4] ?? "").toLowerCase().split("#");
    const difficulty = mods.find((x) => /^\d+$/.test(x));
    let level = game.settings.get("CoC7", "defaultCheckDifficulty") === "unknown" ? -1 : 1;
    if (difficulty !== undefined) level = difficulty === "0" ? -1 : Number(difficulty);
    return {
      actorUuid: m[1],
      roll: {
        type: m[2], key: m[3], difficulty: level,
        poolModifier: parseInt(mods.find((x) => /^[+-]\d+$/.test(x)) ?? 0, 10),
        pushing: mods.includes("p"), flatDiceModifier: 0, flatThresholdModifier: 0
      }
    };
  };

  // The newest combined card of this actor that is still waiting for its roll
  const openCard = (actorUuid) => {
    const message = game.messages.contents.filter((x) => {
      const load = x.flags?.CoC7?.load;
      return load?.as === "CoC7ChatCombinedMessage" && load.cardOpen
        && load.actorUuids?.every((u) => u === actorUuid);
    }).at(-1);
    if (!message || Date.now() - message.timestamp > 86400000) return null;
    return message.content.includes('data-action="rollActor"') ? message : null;
  };

  const join = (options) => {
    const groups = new Map();
    for (const parsed of options.rollRequisites.map(parseRoll)) {
      if (!parsed) return ui.notifications.warn("CoC7.Errors.UnparsableRoll", { localize: true });
      if (!groups.has(parsed.actorUuid)) groups.set(parsed.actorUuid, []);
      groups.get(parsed.actorUuid).push(parsed.roll);
    }
    for (const [actorUuid, added] of groups) {
      let old = openCard(actorUuid);
      if (old && !old.isAuthor) old = null;
      const load = old?.flags.CoC7.load;
      const earlier = load?.actorRolls?.[actorUuid.replace(/\./g, "/")]?.rolls ?? [];
      if (old) {
        // CoC7 cannot extend the card from here: create it again with all rolls, then remove the old one
        const hook = Hooks.on("createChatMessage", (message, opts, userId) => {
          if (userId !== game.user.id || message.flags?.CoC7?.load?.as !== "CoC7ChatCombinedMessage") return;
          Hooks.off("createChatMessage", hook);
          old.delete();
        });
      }
      createLocal({
        actorRolls: {
          [actorUuid]: {
            build: 0, name: "-", portrait: "", playerOwnersOnline: [game.user.id],
            rolls: [...foundry.utils.deepClone(earlier), ...added]
          }
        },
        combinedFixed: load?.combinedFixed ?? false,
        combinedType: load?.combinedType ?? "",
        isCombat: load?.isCombat ?? options.isCombat ?? false
      });
    }
  };

  const emit = game.socket.emit;
  game.socket.emit = function (event, data, ...rest) {
    if (event === "system.CoC7" && data) {
      const combined = data.type === NEW || data.type === JOIN;
      if (combined && empowered()) {
        // A card that the Keeper started and that still waits for its roll: let the Keeper add to it
        const keepersCard = data.type === JOIN && data.listener !== LOCAL
          && data.options.rollRequisites.some((r) => {
            const card = openCard(r.split("#")[0]);
            return card && !card.isAuthor;
          });
        if (!keepersCard) {
          if (data.type === NEW) createLocal(data.config);
          else join(data.options);
          return this;
        }
      }
      // Everything else still needs a real Keeper
      if (data.listener === LOCAL) {
        ui.notifications.error("CoC7.ErrorMissingKeeperUser", { localize: true });
        return this;
      }
    }
    return emit.call(this, event, data, ...rest);
  };
}

// Everything starts on "ready": the card hooks then run after the hooks of the CoC7 system,
// and the canvas (token names and images) is available.
// Right-click quick roll (world setting). CoC7 rolls at Regular difficulty on Shift + left click and opens
// the opposed check on right click. The click is handed to CoC7's own handlers with Shift switched:
// right click = immediate roll, Shift + right click = opposed check with options.
const QUICK_ROLL = ".skill-name.rollable, .characteristic-name.rollable, .attribute-name.rollable";
const quickRollSheets = new WeakSet();

const onQuickRoll = (ev) => {
  // only real right clicks; Ctrl / Alt combinations keep their CoC7 behaviour
  if (!ev.isTrusted || ev.ctrlKey || ev.altKey || ev.metaKey) return;
  const target = ev.target.closest?.(QUICK_ROLL);
  // a skill flagged for development and the damage bonus do something else on left click
  if (!target || target.classList.contains("flagged4dev")) return;
  if (target.closest(".attribute")?.dataset.attrib === "db") return;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  const Click = target.ownerDocument.defaultView.MouseEvent;   // the sheet may be in its own window
  target.dispatchEvent(new Click(ev.shiftKey ? "contextmenu" : "click",
    { bubbles: true, cancelable: true, shiftKey: !ev.shiftKey, detail: 1 }));
};

// CoC7's sheet tooltips list the mouse buttons: swap them, using CoC7's own translated key names
function rewriteRollTooltips() {
  const read = (key) => foundry.utils.getProperty(game.i18n.translations, `CoC7.${key}`)
    ?? foundry.utils.getProperty(game.i18n._fallback, `CoC7.${key}`);
  const parse = (html) => {
    const box = document.createElement("div");
    box.innerHTML = html ?? "";
    return box;
  };
  const keyOf = (box, list, item) => box.querySelectorAll("ul")[list]?.children[item]?.querySelector("strong");
  const rightClick = keyOf(parse(read("ToolTipSkill")), 1, 0)?.innerHTML;

  // tooltip: position of "Shift + left click: immediate roll" in the first list
  for (const [key, index] of Object.entries({ ToolTipSkill: 1, ToolTipCombat: 1, ToolTipSanity: 2, ToolTipBasic: 1 })) {
    const box = parse(read(key));
    const immediate = keyOf(box, 0, index);
    if (!immediate || !rightClick) continue;   // unexpected text: leave it as it is
    immediate.innerHTML = rightClick;
    const opposed = keyOf(box, 1, 0);
    const opposedNow = keyOf(box, 1, 1);
    if (opposed && opposedNow) {
      opposed.innerHTML = opposedNow.innerHTML;
      opposedNow.closest("li").remove();   // the immediate opposed check is no longer on the mouse
    }
    foundry.utils.setProperty(game.i18n.translations, `CoC7.${key}`, box.innerHTML);
  }
}

function setupQuickRoll() {
  if (!game.settings.get(MODULE_ID, "rightClickRoll")) return;
  rewriteRollTooltips();
  // on the sheet itself (not on the document), so that detached windows work too
  Hooks.on("renderActorSheetV2", (app, element) => {
    if (quickRollSheets.has(element)) return;
    quickRollSheets.add(element);
    element.addEventListener("contextmenu", onQuickRoll, { capture: true });
  });
}

Hooks.once("ready", () => {
  setupQuickRoll();
  setupPlayerCombinedRolls();
  setupPlayerSlider();

  // CoC7 world setting "Disregard ammo count": the weapon may be fired with 0 ammo
  const disregardAmmo = () => {
    try { return !!game.settings.get("CoC7", "disregardAmmo"); } catch (e) { return false; }
  };

(() => {
  // Allow re-running after replacing an older version of this script
  if (window._coc7RollDialogCleanup) window._coc7RollDialogCleanup();

  const ICON = '<i class="fa-solid fa-dice-d10"></i>';

  function updateButton(form) {
    const input = form?.querySelector("input[name='poolModifier']");
    // The CSS colors the slider by this value
    const box = input?.closest(".bonus-penalty-box");
    if (box) box.dataset.v = input.value;
    const btn = form?.querySelector("button[data-action='ok']");
    if (!input || !btn) return;

    btn.dataset.label ??= (btn.querySelector("span")?.textContent ?? "Roll")
      .replace(/[!！]/g, "").trim();

    const v = Number(input.value);
    const n = Math.abs(v);
    const sign = v > 0 ? "+" : "−";
    btn.innerHTML =
      `<span>${btn.dataset.label}</span>${ICON}${ICON}` +
      (n ? `<span>${sign}</span>${ICON.repeat(n)}` : "");
  }

  // Slider changes -> update button text
  const onSlider = (ev) => {
    if (ev.target.matches?.("input[name='poolModifier'], select[name='cardType']")) {
      updateButton(ev.target.closest("form"));
    }
  };

  // Click anywhere in the box (except the slider) -> pick the nearest value
  const onClick = (ev) => {
    const box = ev.target.closest(".bonus-penalty-box");
    if (!box || ev.target.matches("input[type='range']")) return;

    const input = box.querySelector("input[name='poolModifier']");
    const spans = [...box.querySelectorAll(".bonus-penalty-labels")[0]?.children ?? []];
    if (!input || !spans.length) return;

    // Nearest label by horizontal distance (labels are in order -2 … +2)
    let best = 0, bestDist = Infinity;
    spans.forEach((s, i) => {
      const r = s.getBoundingClientRect();
      const d = Math.abs(ev.clientX - (r.left + r.width / 2));
      if (d < bestDist) { bestDist = d; best = i; }
    });

    input.value = Number(input.min) + best;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  // Initialise newly opened dialogs (CoC7's roll dialog is a DialogV2)
  const onDialog = (app, element) => {
    const form = element.querySelector("input[name='poolModifier']")?.closest("form");
    if (form) updateButton(form);
  };
  const dialogHook = Hooks.on("renderDialogV2", onDialog);

  document.addEventListener("input", onSlider);
  document.addEventListener("change", onSlider);
  document.addEventListener("click", onClick);

  window._coc7RollDialogCleanup = () => {
    document.removeEventListener("input", onSlider);
    document.removeEventListener("change", onSlider);
    document.removeEventListener("click", onClick);
    Hooks.off("renderDialogV2", dialogHook);
  };
})();

(() => {
  if (window._cocChatCardHook) Hooks.off("renderChatMessageHTML", window._cocChatCardHook);

  const autoPerformed = new Set();   // sanity cards whose involuntary action step was already pressed

  // --- Language ---
  // Texts of the system are compared with CoC7's own translation keys, the module's own labels
  // come from lang/*.json
  const L = (key) => game.i18n.localize(key);
  const T = (key, data) => (data ? game.i18n.format(`COC7CCC.${key}`, data) : L(`COC7CCC.${key}`));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const isTargetLine = (s) => s.trim().startsWith(`${L("CoC7.Target")}:`);
  // Success levels as CoC7 writes them on a roll, with the module's color class
  const successLevels = () => [["CriticalSuccess", "critical"], ["ExtremeSuccess", "extreme"],
    ["HardSuccess", "hard"], ["RegularSuccess", "regular"], ["Failure", "failure"], ["Fumble", "fumble"]]
    .map(([key, level]) => ({ level, text: L(`CoC7.${key}`) }));

  // Relative luminance (0 = black, 1 = white) of a #rrggbb color
  const luminance = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
    if (!m) return null;
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const DIE = '<i class="fa-solid fa-dice-d10"></i>';
  const diceSign = (v) => (v > 0 ? "+" : v < 0 ? "−" : "");

  // Dice box: one column per value from min to max, a track and a thumb at the current total.
  // Columns outside dimBelow..dimAbove are greyed out (not reachable with the current options).
  const diceBox = (total, { min = -2, max = 2, dimBelow = min, dimAbove = max, tip = "", readonly = false } = {}) => {
    const box = document.createElement("div");
    box.className = readonly ? "cc-dice-box cc-readonly" : "cc-dice-box";
    const row = document.createElement("div");
    row.className = "cc-dice-row";
    for (let v = min; v <= max; v++) {
      const dim = v < dimBelow || v > dimAbove;
      const col = document.createElement("span");
      col.className = "cc-dice-col" + (v === total ? " cc-on" : "") + (dim ? " cc-dim" : "");
      col.dataset.v = v;
      if (dim && tip) col.dataset.tooltip = tip;
      col.innerHTML = `<span class="cc-dice">${DIE.repeat(Math.abs(v) || 1)}</span>`
        + `<span class="cc-dice-num">${diceSign(v)}${Math.abs(v)}</span>`;
      row.append(col);
    }
    const track = document.createElement("div");
    track.className = "cc-dice-track";
    const thumb = document.createElement("div");
    thumb.className = "cc-dice-thumb";
    thumb.style.left = `${(100 * (total - min)) / (max - min)}%`;
    thumb.dataset.v = total;   // the CSS colors the thumb outline like the dice of this value
    track.append(thumb);
    box.append(row, track);
    return { box, row };
  };

  // Lowest element that contains all the given nodes
  const commonAncestor = (nodes) => {
    let a = nodes[0].parentElement;
    while (a && !nodes.every((n) => a.contains(n))) a = a.parentElement;
    return a;
  };

  // Make an element exactly as wide as the card body, like the boxes next to it.
  // Measures the real offset once the card is on screen, so no pixel guessing is needed.
  const alignToBody = (el, node) => {
    const run = () => {
      const body = el.querySelector(".message-content");
      if (!body || !node.isConnected) return true;
      const b = body.getBoundingClientRect();
      const n = node.getBoundingClientRect();
      if (!b.width || !n.width) return false;   // not visible yet
      const cs = getComputedStyle(body);
      const left = b.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
      const right = b.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
      const ns = getComputedStyle(node);
      node.style.setProperty("margin-left",
        `${parseFloat(ns.marginLeft) + left - n.left}px`, "important");
      node.style.setProperty("margin-right",
        `${parseFloat(ns.marginRight) + n.right - right}px`, "important");
      return true;
    };
    requestAnimationFrame(() => {
      if (run()) return;
      // Chat tab hidden: wait until the element gets a size, then align once
      const ro = new ResizeObserver(() => { if (run()) ro.disconnect(); });
      ro.observe(node);
    });
  };

  // Post-roll attack card: the skill button is gone, so look the skill up on the weapon
  // (fallback only: this is the weapon's MAIN skill, which may differ from the one actually used)
  const weaponSkill = (uuid) => {
    let item = null;
    try { item = fromUuidSync(uuid); } catch (e) { /* ignore */ }
    const main = item?.system?.skill?.main;
    if (main?.name) return main.name;
    const ref = main?.id;
    if (!ref) return "";
    let s = null;
    try { s = ref.includes(".") ? fromUuidSync(ref) : item?.actor?.items.get(ref); } catch (e) { /* ignore */ }
    return s?.name ?? "";
  };

  // Remembers the skill that was shown on the attack card before the roll
  // ("Fighting (Hammer)"), so it can't change to the weapon's default skill afterwards
  window._cocAtkSkill ??= new Map();

  // Looks for a skill reference in the CoC7 flags (any key containing "skill")
  const flagSkill = (load, actor) => {
    const seen = new Set();
    const walk = (o, depth = 0) => {
      if (!o || typeof o !== "object" || depth > 4 || seen.has(o)) return "";
      seen.add(o);
      for (const [k, v] of Object.entries(o)) {
        if (/skill/i.test(k)) {
          if (typeof v === "string" && v) {
            let s = null;
            try { s = v.includes(".") ? fromUuidSync(v) : actor?.items.get(v); } catch (e) { /* ignore */ }
            if (s?.type === "skill" && s.name) return s.name;
          } else if (typeof v?.name === "string" && v.name) return v.name;
        }
        if (v && typeof v === "object") {
          const r = walk(v, depth + 1);
          if (r) return r;
        }
      }
      return "";
    };
    return walk(load);
  };

  // Display name of a target / opponent = its TOKEN name. CoC7 stores the actor UUID for linked
  // tokens and then shows the actor name. getSpeaker() lets modules override the alias.
  const tokenName = (uuid, fallback = "") => {
    let doc = null;
    try { doc = uuid ? fromUuidSync(uuid) : null; } catch (e) { /* ignore */ }
    if (!doc) return fallback;
    const actor = doc.documentName === "Token" ? doc.actor : doc;
    const token = doc.documentName === "Token" ? doc
      : actor.token ?? canvas.scene?.tokens.find((t) => t.actorId === actor.id);
    if (token) return ChatMessage.getSpeaker({ actor, token }).alias || token.name;
    return actor.prototypeToken?.name || actor.name || fallback;
  };

  // Portrait of an actor / token according to CoC7's "Use token image"
  const portraitFor = (uuid) => {
    let doc = null;
    try { doc = uuid ? fromUuidSync(uuid) : null; } catch (e) { /* ignore */ }
    const actor = doc?.documentName === "Token" ? doc.actor : doc;
    if (actor?.documentName !== "Actor") return "";
    if (!useTokenImage()) return actor.img;
    const token = doc.documentName === "Token" ? doc
      : actor.token ?? canvas.scene?.tokens.find((t) => t.actorId === actor.id);
    const src = token?.texture?.src ?? actor.prototypeToken?.texture?.src;
    return !src || /\.(webm|mp4|m4v)$/i.test(src) || src.includes("*") ? actor.img : src;
  };
  // All portraits in the card body and header (not the weapon icons)
  const applyPortraits = (el) => {
    el.querySelectorAll(".message-content img").forEach((img) => {
      if (img.matches(".cc-att-icon, .left-portrait img, .cc-row-weapon img")) return;
      const src = portraitFor(img.dataset.actorUuid ?? img.closest("[data-actor-uuid]")?.dataset.actorUuid);
      if (src) img.setAttribute("src", src);
    });
  };

  // Player empowerment: give the attacker's player the Keeper's modifier buttons on melee and ranged
  // cards. CoC7 removes or disables them, so they are restored from the stored card content; CoC7 then
  // binds its own click handlers to them. "Automatic success" stays with the Keeper.
  const restoreModifiers = (el, message, load) => {
    if (game.user.isGM || !empowered()) return false;
    if (!["CoC7ChatCombatMelee", "CoC7ChatCombatRanged"].includes(load?.as)) return false;
    let attacker = null;
    try { attacker = fromUuidSync(load.actorUuid ?? load.attackerUuid); } catch (e) { /* ignore */ }
    if (!(attacker?.actor ?? attacker)?.isOwner) return false;

    const stored = document.createElement("template");
    stored.innerHTML = message.content;
    const mark = (node) => node.querySelectorAll("button[data-action]").forEach((b) => {
      b.disabled = false;
      b.dataset.ccRestored = "1";
    });

    if (load.as === "CoC7ChatCombatMelee") {
      // only the attacker's card before the roll has these
      const pool = [...el.querySelectorAll("button[data-action='togglePoolKey']")];
      pool.forEach((b) => { b.disabled = false; b.dataset.ccRestored = "1"; });
      return true;
    }

    el.querySelectorAll(".ranged-targets-option").forEach((opt) => {
      const source = stored.content
        .querySelector(`.ranged-targets-option[data-offset="${opt.dataset.offset}"] > .keeper-only-block`);
      if (!source) return;
      // talent links are not modifiers (and could tell about the target)
      source.querySelectorAll(".coc7-card-buttons").forEach((group) => {
        if (group.querySelector("button")) return;
        if (group.previousElementSibling?.matches("label")) group.previousElementSibling.remove();
        group.remove();
      });
      mark(source);
      opt.querySelector(":scope > .keeper-only-block")?.remove();
      opt.querySelector(":scope > .coc7-tags")?.before(source);
    });
    return true;
  };

  // Spell and book cards: the item's image and name as a title. CoC7 doesn't store the item on the
  // message, so it is found by its name among the speaker's spells and books.
  const addItemTitle = (el, message, load) => {
    const actor = ChatMessage.getSpeakerActor(message.speaker);
    if (!actor) return;
    const flavor = (message.flavor ?? "").trim();
    // the Sanity card of a Mythos tome may name the book in its content only
    const text = load?.as === "CoC7SanCheckCard" ? `${flavor} ${message.content}` : flavor;
    const item = actor.items.find((i) => i.type === "spell" && i.name === flavor)
      ?? actor.items.find((i) => i.type === "book" && text.includes(i.name));
    const target = el.querySelector(".flavor-text") ?? el.querySelector(".message-content");
    if (!item || !target) return;

    const head = document.createElement("div");
    head.className = "cc-item-head";
    const img = document.createElement("img");
    img.src = item.img;
    img.alt = "";
    const name = document.createElement("span");
    name.textContent = item.name;
    head.append(img, name);
    // a spell card's flavor is nothing but the name; book cards keep their sentence below the title
    if (item.type === "spell") target.matches(".flavor-text") ? target.replaceChildren(head) : target.prepend(head);
    else target.prepend(head);
    el.classList.add("cc-item-card");
  };

  // --- Ranged attack card (CoC7ChatCombatRanged) ---
  // The system's own buttons and slider stay in the DOM: the new controls only click / drive them,
  // so all rules and updates are still handled by CoC7.
  const styleRanged = (el, load, cardId, canModify, canSlide) => {
    const content = el.querySelector(".message-content");
    const head = content?.querySelector(".coc7-chat-header");
    if (!head || head.dataset.ccRows) return;
    head.dataset.ccRows = "1";

    const mk = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };
    const uuidDoc = (u) => { try { return u ? fromUuidSync(u) : null; } catch (e) { return null; } };
    const item = uuidDoc(load.itemUuid);
    const attacker = uuidDoc(load.actorUuid);
    const targets = Object.values(load.targets ?? {});
    const shots = Object.values(load.shots ?? {});

    // Header: "Rifle 50%" / "Firearms (Rifle/Shotgun)" and the target(s)
    const top = head.querySelector(":scope > .flexrow");
    const icon = [...(top?.querySelectorAll(".left-portrait img") ?? [])].at(-1);
    const title = top?.querySelector(".card-title");
    if (icon && title) {
      const skill = (load.burst || load.fullAuto) ? item?.system?.skillAlternative : item?.system?.skillMain;
      const skillName = shots[0]?.skillName ?? skill?.name;
      const pct = shots[0]?.dicePool?.threshold ?? skill?.system?.value;
      const line1 = mk("span", "cc-att-line1");
      line1.append(mk("span", "cc-att-name", title.textContent.trim()));
      if (pct != null) line1.append(" ", mk("span", "cc-att-pct", `${pct}%`));
      const text = mk("div", "cc-att-text");
      text.append(line1);
      if (skillName) text.append(mk("span", "cc-att-skill", skillName));
      icon.classList.add("cc-att-icon");
      const weapon = mk("div", "cc-row cc-att-weapon");
      weapon.append(icon, text);

      top.replaceWith(weapon);

      // Several targets: keep the system's portrait switcher (it shows / hides the target blocks)
      const strip = content.querySelector(".ranged-targets-portraits");
      if (strip && targets.length < 2) strip.classList.add("cc-hide");
    }

    // The system's own "Target: …" lines (shot and damage results) and portrait tooltips
    const renames = targets.filter((t) => t.uuid && t.name).map((t) => [t.name, tokenName(t.uuid, t.name)]);
    // The header already names the target (and follows the portrait switcher), and the system only
    // shows the active target's "Target: name (distance)" line, so that line is redundant.
    content.querySelectorAll("div, label").forEach((n) => {
      if (n.children.length) return;
      const text = n.textContent.trim();
      const hit = renames.find(([old]) => text.endsWith(`: ${old}`));
      const name = hit ? text.slice(0, -hit[0].length) + hit[1] : text;
      if (hit) n.textContent = name;
      if (isTargetLine(name)) n.classList.add("cc-hide");
    });
    // Multiple shots / full auto: "(0) Shot 3 bullets at target Cultist." -> token name
    content.querySelectorAll(".ranged-shots > div:not(.owner-and-keeper-block)").forEach((n) => {
      if (n.children.length) return;
      const text = n.textContent;
      const hit = renames.find(([old]) => text.includes(old));
      if (!hit) return;
      const i = text.lastIndexOf(hit[0]);
      n.textContent = text.slice(0, i) + hit[1] + text.slice(i + hit[0].length);
    });
    content.querySelectorAll(".ranged-damage .dice-formula").forEach((f) => {
      const text = [...f.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      const hit = text && renames.find(([old]) => text.textContent.trim().startsWith(`${old} `));
      if (hit) text.textContent = text.textContent.replace(hit[0], () => hit[1]);
    });
    // Damage result: "<name> takes N damage." / "(N mitigated)" on two lines
    content.querySelectorAll(".ranged-damage .dice-formula").forEach((f) => {
      f.classList.add("cc-dmg-line");
      const node = [...f.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      if (!node) return;
      const full = node.textContent.trim().replace(/\s+/g, " ");
      const m = full.match(/^(.*?)\s*(\([^()]*\))$/);
      const text = mk("span", "cc-dmg-text");
      (m ? [m[1], m[2]] : [full]).forEach((line) => text.append(mk("span", "", line)));
      node.replaceWith(text);
    });

    // A shot with 0 bullets (empty weapon, ammo disregarded) can hit but never does damage
    const warning = (text) => mk("div", "cc-ammo-warning", text);
    if (load.weaponRolled && !load.damageDealt && shots.length
        && shots.every((x) => Number(x.bulletsShot) < 1)) {
      content.querySelector(".ranged-results")?.append(warning(T("outOfAmmoShot")));
    }
    // Empty weapon (ammo not disregarded): CoC7 shows a disabled "Out of Ammo" button instead of Roll.
    // Not once bullets are queued (multiple shots / full auto): the queued shots can still be fired
    if (!load.weaponRolled && item && !(Number(load.totalBulletsFired) > 0) && !disregardAmmo()
        && (Number(item.system?.ammo) || 0) < 1) {
      const outOfAmmo = game.i18n.localize("CoC7.OutOfAmmo");
      [...content.querySelectorAll("button.coc7-disabled")]
        .filter((b) => b.textContent.trim() === outOfAmmo)
        .forEach((b) => {
          b.parentElement.before(warning(T("outOfAmmoReload")));
          b.classList.add("cc-hide");   // the hint replaces CoC7's own "Out of Ammo" box
        });
    }

    content.querySelectorAll(".switch-target").forEach((p) => {
      const t = targets[Number(p.dataset.offset)];
      if (t?.uuid) p.dataset.tooltip = tokenName(t.uuid, t.name);
    });

    // Roll / Shoot / damage buttons
    const bigButton = (b) => {
      b.classList.add("cc-act-btn", "cc-roll-btn");
      b.parentElement?.classList.add("cc-btn-strip");
    };
    content.querySelectorAll("button").forEach((b) => {
      if (["roll-range-damage", "deal-range-damage", "range-initiator-roll", "range-initiator-shoot"]
        .includes(b.dataset.action) || b.matches(".owner-and-keeper-block > .coc7-disabled")) bigButton(b);
      if (["useLuckForWeaponFailure", "luck"].includes(b.dataset.action)) b.classList.add("cc-wide-btn");
    });

    // Firing mode (single / multiple / burst / full auto). "Aiming" moves to the bonus dice.
    const aim = head.querySelector("button[data-set='aiming']");
    aim?.classList.add("cc-hide");
    const modes = head.querySelector(":scope > .coc7-card-buttons");
    if (modes) {
      modes.classList.add("cc-modes");
      const list = [...modes.querySelectorAll("button:not([data-set='aiming'])")];
      list.forEach((b) => b.classList.toggle("cc-pool-on", b.classList.contains("switched-on")));
      // a single mode is no choice
      if (list.length < 2) modes.classList.add("cc-hide");
      // one row for up to 3 modes, 2 x 2 for four (see .cc-modes in the CSS)
      modes.style.setProperty("--cc-mode-cols", list.length === 4 ? 2 : Math.max(list.length, 1));
    }

    // Results: "17 (Hard success)" -> colored label + neutral number, like the other cards
    content.querySelectorAll(".ranged-results .dice-formula").forEach((f) => {
      const m = f.textContent.trim().replace(/\s+/g, " ").match(/^(\d+)(.*?)\s*\((.+)\)$/);
      if (!m) return;
      const level = ["fumble", "critical"].find((k) => f.classList.contains(k))
        ?? (f.classList.contains("failure") ? "failure"
          : successLevels().find((x) => same(x.text, m[3]))?.level ?? "regular");
      const box = mk("div", "cc-result");
      box.append(mk("div", `cc-res-label cc-res-${level}`, m[3]),
        mk("div", "cc-res-num", m[1] + m[2]));
      f.classList.add("cc-hide");
      f.before(box);
    });

    // Target row: weapon, shots and the attacker's buttons come first, then the target with its range
    // and dice. The row sits in each target's own block (the system shows only the active one);
    // the attacker's buttons must stay in that block too, as CoC7 finds the target from it.
    const targetRows = new Map();
    // Several targets: the system's portrait switcher moves into the target row (in place of the
    // single portrait), so "who is targeted" and "switch target" are one section
    const strip = content.querySelector(".ranged-targets-portraits");
    const multi = targets.length > 1 && !!strip;
    const makeTargetRow = (t) => {
      const dist = t?.roundedDistance ? ` (${t.roundedDistance}${t.unit ? ` ${t.unit}` : ""})` : "";
      const row = mk("div", "cc-row cc-att-target");
      row.append(mk("span", "cc-att-targettext",
        `${L("CoC7.Target")}: ${t?.uuid ? tokenName(t.uuid, t.name) + dist : T("noneSelected")}`));
      if (multi) {
        row.append(mk("span", "cc-att-strip"));
      } else {
        const img = mk("img", "cc-att-portrait");
        img.src = (t?.uuid && t.img) || "icons/svg/mystery-man-black.svg";
        if (t?.uuid) img.dataset.actorUuid = t.uuid;
        row.append(img);
      }
      return row;
    };
    const blocks = [...content.querySelectorAll(".ranged-targets-option")];
    blocks.forEach((opt) => {
      const tRow = makeTargetRow(targets[Number(opt.dataset.offset)]);
      targetRows.set(opt, tRow);
      opt.prepend(tRow);
    });
    if (!blocks.length) head.after(makeTargetRow(null));

    // The system shows only the active target's block: the switcher (the real element, so its click
    // handlers survive) follows it, and the portrait of the active target gets a ring.
    const placeStrip = () => {
      if (!multi || !blocks.length) return;
      const act = blocks.find((b) => b.classList.contains("active")) ?? blocks[0];
      const slot = targetRows.get(act)?.querySelector(".cc-att-strip");
      if (!slot) return;
      if (strip.parentElement !== slot) slot.append(strip);
      strip.classList.remove("cc-hide");
      strip.querySelectorAll(".switch-target").forEach((p) =>
        p.classList.toggle("cc-sw-on", p.dataset.offset === act.dataset.offset));
    };
    placeStrip();
    if (multi) {
      strip.querySelectorAll(".switch-target").forEach((p) =>
        p.addEventListener("click", () => setTimeout(placeStrip, 0)));
      // the system switches blocks by class, however slowly (it may await first)
      const mo = new MutationObserver(placeStrip);
      blocks.forEach((b) => mo.observe(b, { attributes: true, attributeFilter: ["class"] }));
    }

    if (load.weaponRolled) return;

    const noMultiPenalty = attacker?.items?.some?.((i) => i.type === "talent"
      && i.system?.adjustments?.some((a) => a.type === "disableCombatPool"
        && a.config?.disable === "codedMultipleShots"));
    const sign = diceSign;

    // Target options in the same order as on the Keeper's card: [key, i18n label, fallback, bonus?]
    // (keys and labels as in CoC7's DICE_POOL_REASONS, so they follow the game language)
    const loc = (k, f) => (k && game.i18n.has(k) ? game.i18n.localize(k) : f);
    const TARGET_OPTIONS = [
      ["sizeBig", null, T("big"), true],
      ["sizeSmall", null, T("small"), false],
      ["surprisedRanged", "CoC7.combatCard.surprised", T("surprised"), true],
      ["cover", "CoC7.rangeCombatCard.Cover", T("underCover"), false],
      ["inMelee", "CoC7.rangeCombatCard.InMelee", T("inMelee"), false],
      ["fast", "CoC7.rangeCombatCard.FastMovingTarget", T("fast"), false],
      ["shootingInDark", "CoC7.rangeCombatCard.ShootingInDark", T("inDark"), false]
    ];

    // There is only one "Aiming" button: it sits in the visible target block's attacker grid
    const placeAim = () => {
      if (!aim || !(game.user.isGM || attacker?.isOwner)) return;
      const grid = content.querySelector(".ranged-targets-option.active .cc-attacker");
      if (!grid) return;
      aim.classList.remove("cc-hide", "switched-on");
      aim.classList.add("cc-bonus");
      aim.classList.toggle("cc-pool-on", !!load.aiming);
      if (!game.user.isGM) {
        aim.disabled = shots.length > 0;
        aim.classList.remove("keeper-only-control");
        grid.dataset.actorUuid = load.actorUuid;
      }
      grid.prepend(aim);
    };

    // "Reloading a shot" with an empty weapon: load one round (CoC7 then spends it when firing), and take it
    // back when the option is switched off again.
    // CoC7 draws the card (Roll button or "Out of Ammo") from the weapon's ammo when it handles the click, and
    // a normal update only arrives after the server round trip. So the new ammo is applied locally at once
    // (updateSource) and then saved; the listener runs in the capture phase, before CoC7's own handler.
    const setAmmo = (ammo, flag) => {
      const changes = { "system.ammo": ammo, [`flags.${MODULE_ID}.ccReloaded`]: flag };
      try { item.updateSource(changes); } catch (e) { console.warn(`${MODULE_ID} | local ammo update failed`, e); }
      item.update(changes, { diff: false }).catch((e) => console.warn(`${MODULE_ID} | ammo update failed`, e));
    };
    const reloadRound = (keys) => {
      if (!item || disregardAmmo()) return;   // ammo is disregarded: no need to touch the weapon
      const ammo = Number(item.system?.ammo) || 0;
      if (!keys.includes("reloading") && ammo < 1) {
        setAmmo(1, cardId);
      } else if (keys.includes("reloading") && ammo === 1 && item.flags?.[MODULE_ID]?.ccReloaded === cardId) {
        setAmmo(0, null);
      }
    };
    const bindReload = (btn, keys) => btn.addEventListener("click", () => reloadRound(keys), true);

    content.querySelectorAll(".ranged-targets-option").forEach((opt) => {
      const t = targets[Number(opt.dataset.offset)];
      if (!t) return;
      // The target is named in the header
      opt.querySelector(":scope > .coc7-chat-content:not(.keeper-only-block)")?.classList.add("cc-hide");

      const keys = t.poolKeys ?? [];
      const poolBtns = [...opt.querySelectorAll("button[data-action='toggleTargetKey']")];
      const pb = poolBtns.find((b) => b.dataset.set === "pointBlankRange");
      const bonusGroup = pb?.parentElement;
      const isBonus = (b) => b.parentElement === bonusGroup
        || ["sizeBig", "surprised", "surprisedRanged"].includes(b.dataset.set);
      const bonus = new Set(poolBtns.filter(isBonus).map((b) => b.dataset.set));
      const known = poolBtns.map((b) => b.dataset.set);

      // Same sum as the system uses: options, aiming, firing mode (+ the slider)
      const plus = poolBtns.length ? bonus
        : new Set(["pointBlankRange", "sizeBig", "surprised", "surprisedRanged"]);
      let mods = keys.filter((k) => !poolBtns.length || known.includes(k))
        .reduce((sum, k) => sum + (plus.has(k) ? 1 : -1), 0);
      if (load.aiming && !shots.length) mods++;
      if (load.multipleShots && !load.fullAuto && !noMultiPenalty) mods--;
      if (load.fullAuto) mods -= shots.length;
      const manual = Number(t.poolModifier) || 0;
      const clamp = (v) => Math.max(-2, Math.min(2, v));
      const raw = manual + mods;
      const total = clamp(raw);

      // Difficulty (as calculated by the system) and the dice tags below
      const bottom = opt.querySelector(":scope > .coc7-tags");
      const diffTag = bottom?.querySelector(":scope > span.tag");
      const diff = diffTag ? mk("div", "cc-diff-box", diffTag.textContent.trim()) : null;
      if (canModify) bottom?.classList.add("cc-hide");
      else diffTag?.classList.add("cc-hide");
      const keeper = opt.querySelector(":scope > .keeper-only-block");
      if (diff) bottom.after(diff);

      // Roll button with the dice
      const rb = opt.querySelector("button[data-action='range-initiator-roll'], button[data-action='range-initiator-shoot']");
      if (rb) {
        rb.classList.add("cc-att-roll");
        const label = rb.dataset.action === "range-initiator-shoot" ? T("shoot") : T("rollAttack");
        const n = Math.abs(total);
        rb.innerHTML = `<span>${label}</span><span class="cc-btn-dice">${DIE}${DIE}</span>`
          + (n ? `<span class="cc-btn-sign">${sign(total)}</span><span class="cc-btn-dice">${DIE.repeat(n)}</span>` : "");
      }

      // Players: CoC7 removes the Keeper block, so give the attacker's owner their own three choices.
      // The system binds its click handler to them because the parent carries the attacker's UUID.
      if (!game.user.isGM && !keeper && attacker?.isOwner && bottom) {
        const grid = mk("div", "cc-mods cc-attacker");
        grid.dataset.actorUuid = load.actorUuid;
        [["shootWithOffhand", T("offHand")], ["reloading", T("reloading")]].forEach(([set, text]) => {
          const b = mk("button", "cc-penalty" + (keys.includes(set) ? " cc-pool-on" : ""), text);
          b.type = "button";
          b.dataset.action = "toggleTargetKey";
          b.dataset.set = set;
          if (set === "reloading") bindReload(b, keys);
          grid.append(b);
        });
        // Target options: the Keeper's options, display only (like Outnumbered / Surprised on melee
        // cards). Built from the flags, because CoC7 strips the Keeper's buttons for players.
        // The card re-renders after every Keeper change, so the active ones follow automatically.
        const tGrid = mk("div", "cc-mods cc-readonly");
        TARGET_OPTIONS.forEach(([set, key, fallback, isBonusOpt]) => {
          const b = mk("button", (isBonusOpt ? "cc-bonus" : "cc-penalty")
            + (keys.includes(set) ? " cc-pool-on" : ""), loc(key, fallback));
          b.type = "button";
          b.disabled = true;
          b.tabIndex = -1;
          tGrid.append(b);
        });
        bottom.before(grid, targetRows.get(opt), tGrid);
        const { box } = diceBox(total, { readonly: true });
        bottom.after(box);          // above difficulty and roll button
        // the "Bonus Dice: 1" tag says the same as the box
        bottom.querySelectorAll(".tag").forEach((n) => {
          if (/:\s*\d+$/.test(n.textContent.trim())) n.classList.add("cc-hide");
        });
        return;
      }
      if (!canModify || !keeper) return;

      // Range dropdown. Its entries ARE the system's buttons: CoC7 reads event.currentTarget after
      // an await, which only works for real clicks, not for a scripted button.click().
      const rangeBtn = (set) => opt.querySelector(`button[data-action='toggleTargetValue'][data-set='${set}']`);
      const current = keys.includes("pointBlankRange") ? "pointBlankRange"
        : ["longRange", "extremeRange", "outOfRange"].find((k) => t[k]) ?? "baseRange";
      const entries = [[pb, "pointBlankRange", T("pointBlank")], [rangeBtn("baseRange"), "baseRange", T("base")],
        [rangeBtn("longRange"), "longRange", T("long")], [rangeBtn("extremeRange"), "extremeRange", T("extreme")],
        [rangeBtn("outOfRange"), "outOfRange", T("outOfRange")]].filter(([b]) => b);
      const oldRange = rangeBtn("baseRange")?.parentElement;
      const oldGroups = new Set(poolBtns.map((b) => b.parentElement));
      const toggle = mk("button", "cc-range-toggle", entries.find((e) => e[1] === current)?.[2] ?? T("base"));
      toggle.type = "button";
      const menu = mk("div", "cc-range-menu cc-hide");
      entries.forEach(([b, set, text]) => {
        b.textContent = text;
        b.classList.remove("switched-on");
        b.classList.toggle("cc-current", set === current);
        menu.append(b);
      });
      toggle.addEventListener("click", () => menu.classList.toggle("cc-hide"));
      const drop = mk("div", "cc-range-drop");
      drop.append(toggle, menu);
      const section = mk("div", "cc-range-line");
      section.append(mk("span", "cc-section-title", T("range")), drop);
      oldRange?.classList.add("cc-hide");

      // Dice options, grouped by whom they describe. "Aiming" is the system's own button.
      const isAttacker = (b) => /off.?hand|reload/i.test(b.dataset.set);
      const order = ["sizeBig", "sizeSmall"];
      const rank = (b) => (order.indexOf(b.dataset.set) + 1) || 99;
      const options = poolBtns.filter((b) => b !== pb).sort((a, b) => rank(a) - rank(b));
      options.forEach((b) => {
        b.classList.add(isBonus(b) ? "cc-bonus" : "cc-penalty");
        b.classList.toggle("cc-pool-on", keys.includes(b.dataset.set));
        if (b.dataset.set === "sizeBig") b.textContent = T("big");
        if (b.dataset.set === "sizeSmall") b.textContent = T("small");
      });
      const targetGrid = mk("div", "cc-mods");
      const attackerGrid = mk("div", "cc-mods cc-attacker");
      targetGrid.append(...options.filter((b) => !isAttacker(b)));
      attackerGrid.append(...options.filter(isAttacker));
      // order: attacker's buttons (Aiming, off-hand, reload), target, range, then the target's options
      keeper.before(attackerGrid, targetRows.get(opt), section);
      keeper.prepend(targetGrid);
      oldGroups.forEach((g) => {
        if (!g) return;
        g.classList.add("cc-hide");
        if (g.previousElementSibling?.matches("label")) g.previousElementSibling.classList.add("cc-hide");
      });

      // "Reloading a shot" with an empty weapon: load one round (CoC7 then spends it when firing)
      const reload = options.find((b) => b.dataset.set === "reloading");
      if (reload) bindReload(reload, keys);

      // Slider: shows the final number of dice
      const range = opt.querySelector("input[type='range']");
      const old = range?.closest(".bonus-penalty-selector");
      if (!range || !old) return;
      const lo = clamp(-2 + mods), hi = clamp(2 + mods);   // reachable with the manual -2 … +2
      const { box, row } = diceBox(total,
        { dimBelow: lo, dimAbove: hi, tip: T("changeOptions"), readonly: !canSlide });
      if (old.previousElementSibling?.matches("label")) old.previousElementSibling.classList.add("cc-hide");
      old.before(box);
      box.append(range);                            // range stays the system's input
      old.classList.add("cc-hide");
      range.style.setProperty("pointer-events", "none", "important");
      // "Bonus Dice: 3" tag for surplus dice
      const extra = box.parentElement.querySelector(":scope > .coc7-tags");
      extra?.classList.add("cc-hide");
      // More than two penalty dice: CoC7 raises the difficulty instead, so say why
      if (raw < -2 && diff && !t.outOfRange) {
        diff.append(mk("small", "", ` ${T("raised", { count: -raw })}`));
      }

      if (canSlide) box.addEventListener("click", (ev) => {
        const cols = [...row.children].map((c) => {
          const r = c.getBoundingClientRect();
          return Math.abs(ev.clientX - (r.left + r.width / 2));
        });
        const want = cols.indexOf(Math.min(...cols)) - 2;
        const next = clamp(want - mods);
        if (clamp(next + mods) === total) return;
        if (!game.user.isGM) {
          game.socket.emit(SOCKET, { type: "slider", userId: game.user.id, messageId: cardId,
            offset: opt.dataset.offset, value: next });
          return;
        }
        range.value = next;
        range.dispatchEvent(new Event("change", { bubbles: true }));
      });
    });
    placeAim();
    content.querySelectorAll(".ranged-targets-portraits .switch-target").forEach((p) =>
      p.addEventListener("click", () => setTimeout(placeAim, 0)));
  };

  if (window._cocChatCardPreHook) Hooks.off("preCreateChatMessage", window._cocChatCardPreHook);
  window._cocChatCardPreHook = Hooks.on("preCreateChatMessage", (message) => {
    const load = message.flags?.CoC7?.load;
    if (load?.as !== "CoC7ChatDamage" || !load.rollDamage || load.targetUuid) return;
    if (game.user.targets?.size !== 1) return;
    const token = [...game.user.targets][0].document;
    const actor = token.actor;
    if (!actor) return;
    const box = document.createElement("div");
    box.innerHTML = message.content;
    const img = box.querySelector(".right-portrait img");
    if (!img) return;
    img.setAttribute("data-actor-uuid", actor.uuid);
    img.setAttribute("src", token.texture.src);
    img.setAttribute("data-tooltip", token.name);
    message.updateSource({
      content: box.innerHTML,
      "flags.CoC7.load.targetUuid": actor.uuid,
      "flags.CoC7.load.targetArmor": actor.system?.attribs?.armor?.value ?? "0",
      "flags.CoC7.load.actorUuids": [load.attackerUuid, actor.uuid]
    });
  });

  window._cocChatCardHook = Hooks.on("renderChatMessageHTML", (message, html) => {
    const el = html instanceof HTMLElement ? html : html[0];
    if (!el) return;

    // Hidden / blind rolls: Foundry already swaps in a placeholder for this user.
    // Never rebuild such a card from the CoC7 flags, that could leak the roll.
    if (message.isContentVisible === false) return;

    // Button lookup that survives other languages: match the CoC7 data-action / data-set
    // attribute first, fall back to the (English) button text.
    const isBtn = (b, keys, re) =>
      keys.includes(b.dataset.action) || keys.includes(b.dataset.set)
      || (!!re && re.test(b.textContent.trim()));
    const DEFENSE_KEYS = ["dodge", "setFightBack", "setManeuvers", "setNoResponse"];
    const DEFENSE_RE = /^(dodging|fighting back|maneuvering|no response)$/i;
    const isDefenseBtn = (b) => b.dataset.action !== "targetRoll" && isBtn(b, DEFENSE_KEYS, DEFENSE_RE);
    const isDamageRollBtn = (b) => isBtn(b, ["rollDamage"], /^roll damage/i);
    const isCriticalBtn = (b) => isBtn(b, ["isCritical"], /^critical$/i);
    const isImpaleBtn = (b) => isBtn(b, ["isImpale"], /^impale$/i);
    const isAutoBtn = (b) => isBtn(b, ["isAutoSuccess"], /^automatic success$/i);
    const isInflictBtn = (b) => isBtn(b, ["dealDamage"], /^inflict pain/i);

    // --- Actor / token behind the message ---
    const sp = message.speaker ?? {};
    const token = sp.scene && sp.token
      ? game.scenes.get(sp.scene)?.tokens.get(sp.token)
      : null;

    // Combat cards have an empty speaker: take the actor from the CoC7 flags instead
    const load = message.flags?.CoC7?.load;
    const flagUuid = load?.actorUuid ?? load?.attackerUuid ?? load?.actorUuids?.[0];
    let flagActor = null;
    if (!sp.actor && !token && flagUuid) {
      try { flagActor = fromUuidSync(flagUuid); } catch (e) { /* ignore */ }
    }
    const actor = token?.actor ?? game.actors.get(sp.actor) ?? flagActor;

    let img = token?.texture?.src;
    if (!img && actor) {
      // Unlinked token actors know their token; otherwise look on the current scene
      const t = actor.token ?? canvas.scene?.tokens.find((tk) => tk.actorId === actor.id);
      img = t?.texture?.src ?? actor.prototypeToken?.texture?.src;
    }
    if (!img || /\.(webm|mp4|m4v)$/i.test(img) || img.includes("*")
        || !useTokenImage()) img = actor?.img;

    // --- Opposed roll card: no speaker, portraits are shown in the body ---
    // Combined roll card: same row markup, but one actor -> it gets the normal card header instead
    const isCombined = load?.as === "CoC7ChatCombinedMessage";
    // Player empowerment: the player who created the card picks "Any" / "All" himself, but only until
    // the dice are rolled. Afterwards only the Keeper can change it (CoC7's own buttons).
    if (isCombined && !game.user.isGM && empowered() && message.isAuthor && load.cardOpen
        && !load.combinedFixed
        && (!load.combinedType || el.querySelector("button[data-action='rollActor']"))) {
      el.querySelectorAll("button[data-set='combinedType']").forEach((b) => b.parentElement.remove());
      const strip = document.createElement("div");
      strip.className = "coc7-card-buttons flexrow";
      for (const [value, key] of [["any", "CoC7.Any"], ["all", "CoC7.All"]]) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.set = "combinedType";
        b.textContent = L(key);
        b.classList.toggle("switched-on", load.combinedType === value);
        b.addEventListener("click", () => {
          const box = document.createElement("template");
          box.innerHTML = message.content;
          box.content.querySelectorAll("button[data-set='combinedType']").forEach((x) =>
            x.classList.toggle("switched-on", x.dataset.value === value));
          message.update({
            content: box.innerHTML,
            flavor: `${L("CoC7.CombinedRollCard")} (${L(key)})`,
            "flags.CoC7.load.combinedType": value
          });
        });
        strip.append(b);
      }
      el.querySelector(".coc7-group-actor-roll")?.before(strip);
    }

    const first = isCombined ? null
      : (el.querySelector(".coc7-group-actor-roll.attacker")
        ?? el.querySelector(".coc7-group-actor-roll"));
    el.classList.toggle("cc-opposed", !!first);
    el.classList.toggle("cc-combined", isCombined);
    if (first) {
      // Header: fixed title (actor names sit next to the portraits)
      const sender = el.querySelector(".message-sender");
      if (sender) sender.textContent = T("opposedRoll");

      // Actor name above the tags of each participant
      el.querySelectorAll(".coc7-group-actor-roll").forEach((row) => {
        const details = row.querySelector(".roll-details");
        const portrait = row.querySelector("img.portrait");
        // the system names the ACTOR ("Mykola Petrenko"): show the TOKEN name ("Kolya") like everywhere else
        const uuid = row.querySelector("[data-actor-uuid]")?.dataset.actorUuid;
        const actorName = tokenName(uuid, portrait?.dataset.tooltip?.trim() ?? "");
        if (!details || !actorName || details.querySelector(".cc-actor-name")) return;
        if (portrait) portrait.dataset.tooltip = actorName;
        const label = document.createElement("div");
        label.className = "cc-actor-name";
        label.textContent = actorName;
        details.prepend(label);
      });

      // Keeper toggle: no longer a second title.
      // "Opposed roll card"            -> "Opposed check"
      // "Opposed roll card (undefined)" -> "Opposed check"
      // "Opposed roll card (Attack …)" -> "Attack …"
      el.querySelectorAll("button[data-set='isCombat']").forEach((btn) => {
        for (const n of btn.childNodes) {
          if (n.nodeType !== Node.TEXT_NODE || !n.textContent.trim()) continue;
          const m = n.textContent.trim()
            .match(new RegExp(`^${esc(L("CoC7.OpposedRollCard"))}\\s*(?:\\((.*)\\))?$`, "i"));
          if (!m) continue;
          const type = m[1]?.trim();
          const label = type && type.toLowerCase() !== "undefined" ? type : T("opposedCheck");
          n.textContent = ` ${label}`;
        }
      });

      // Tie banner: move it below both rolls (above "Close card" while that button exists)
      const body = el.querySelector(".message-content");
      const tieText = game.i18n.localize("CoC7.Tie");
      const tieTag = [...(body?.querySelectorAll(":scope > .coc7-tags > .tag") ?? [])]
        .find((n) => n.textContent.trim() === tieText);
      const closeBlock = body
        ?.querySelector("button[data-set='cardOpen']")
        ?.closest(".keeper-only-block");
      if (tieTag) {
        let tieRow = tieTag.parentElement;
        if (tieRow.children.length > 1) {
          tieRow = document.createElement("div");
          tieRow.className = "coc7-tags";
          tieRow.append(tieTag);
        }
        if (closeBlock) closeBlock.before(tieRow);
        else body.append(tieRow);   // closed card: no button left
      }
    }

    if (first) {
      // Who has to act? An NPC (no player owner) is rolled by the GM: "Waiting on GM"
      // The "-" box that can be clicked is the roll button: highlight it and call it "Roll"
      el.querySelectorAll(".coc7-group-actor-roll").forEach((row) => {
        const u = row.querySelector("[data-actor-uuid]")?.dataset.actorUuid;
        let d = null;
        try { d = u ? fromUuidSync(u) : null; } catch (e) { /* ignore */ }
        const who = d?.actor ?? d;
        const leaves = [...row.querySelectorAll("*")].filter((n) => !n.children.length);
        leaves.filter((n) => same(n.textContent, L("CoC7.WaitingOnUser"))).forEach((n) => {
          if (who && who.hasPlayerOwner === false) n.textContent = T("waitingOnGM");
        });
        leaves.filter((n) => /^[-−–]$/.test(n.textContent.trim())).forEach((n) => {
          const box = n.closest("button, [data-action], .clickable");
          if (!box || !row.contains(box)) return;
          box.classList.add("cc-roll-cta");
          n.textContent = T("roll");
        });
      });
    }

    if (load?.as === "CoC7ChatCombatMelee" && load.targetUuid) {
      let a = null;
      try { a = fromUuidSync(load.targetUuid); } catch (e) { /* ignore */ }
      el.querySelectorAll(".coc7-chat-description .coc7-tags > .tag").forEach((n) => {
        if (a && n.textContent.trim() === a.name) n.textContent = tokenName(load.targetUuid, a.name);
      });
    }

    // Sanity check card: header = actor | title | creature. Not a combat card, although it has
    // one "(60%)" button and takes its actor from the flags like the combat cards
    const isSan = load?.as === "CoC7SanCheckCard";

    const isRanged = load?.as === "CoC7ChatCombatRanged";
    el.classList.toggle("cc-ranged", isRanged);
    const restored = restoreModifiers(el, message, load);
    // the slider needs a connected Keeper (see setupPlayerSlider)
    const canSlide = game.user.isGM || (restored && !!game.users.activeGM);
    if (isRanged) styleRanged(el, load, message.id, game.user.isGM || restored, canSlide);

    // --- Combat cards: the first portrait in the body duplicates the header avatar ---
    // (not on sanity cards: there the first image is the creature)
    if (!first && !isSan && flagActor && (!isRanged || el.querySelector(".double-portrait"))) {
      el.querySelector(".message-content img")?.classList.add("cc-dup-portrait");
    }

    // --- Combat cards: header ---
    let targetName = null;
    const PCT = /^(.*?)\s*:?\s*\((\d+\s*%)\)\s*$/;
    const head = el.querySelector(".coc7-chat-header");
    // Attack card = exactly one "Skill: (77%)" button (cards with several buttons keep the old layout)
    const pctBtns = [...el.querySelectorAll(".message-content button")]
      .filter((b) => !b.children.length && PCT.test(b.textContent.trim()));
    // Real attack card only: it has the weapon header (icon + title). Other single-% cards
    // (e.g. a Constitution check after a major wound) keep their normal label.
    // Not the Constitution check that follows a major wound (CoC7ConCheck) and not a check card
    // without a weapon header: the attack card has the attackerRoll button or the weapon title.
    const isAttack = pctBtns.length === 1 && !isSan && load?.as !== "CoC7ConCheck"
      && (!!el.querySelector('[data-action="attackerRoll"]') || !!head?.querySelector(".card-title"));
    // Attack card after the roll: the skill button is gone, the data comes from the message flags
    const isPostAttack = !isAttack
      && load?.as === "CoC7ChatCombatMelee"
      && load?.participant === 0;
    // Response card of the attacked: Dodging / Fighting Back / Maneuvering / No Response
    const isDefense = !isAttack && !isPostAttack
      && [...el.querySelectorAll(".message-content button")]
        .some(isDefenseBtn);

    // Damage card: "Docker takes 1D8+DB from Sledge hammer"
    const damageLine = (verb, link) => new RegExp(
      `^(.+?)\\s+${esc(L(verb))}\\s+(.+?)\\s+${esc(L(link))}\\s+(.+)$`, "i");
    const TAKES = damageLine("CoC7.meleeCombatDamageTakes", "CoC7.meleeCombatDamageFrom");
    // Without a target the system writes "Mykola Petrenko deals 1D8+DB with Sledge hammer"
    const DEALS = damageLine("CoC7.meleeCombatDamageDeals", "CoC7.meleeCombatDamageWith");
    const normTxt = (n) => n.textContent.trim().replace(/\s+/g, " ");
    const takesHit = (n) => TAKES.test(normTxt(n)) || DEALS.test(normTxt(n));
    const takesLine = (first || isAttack || isPostAttack || isDefense) ? null
      : [...el.querySelectorAll(".message-content *")]
        .find((n) => takesHit(n) && ![...n.children].some(takesHit));
    // takes[1] = target (TAKES) or attacker (DEALS), takes[2] = damage formula
    const takes = takesLine ? (TAKES.exec(normTxt(takesLine)) ?? DEALS.exec(normTxt(takesLine))) : null;
    const dealsOnly = !!takesLine && !TAKES.test(normTxt(takesLine));
    const isDamage = !!takes && !isAttack && !isPostAttack && !isDefense;
    // Response card of the attacked after the roll (dodge / fighting back result)
    const isPostDefense = !isAttack && !isPostAttack && !isDefense && !isDamage
      && load?.participant === 1;
    // Label of the roll button: the attacked rolls a response, not an attack
    const rollLabel = load?.participant === 1 ? T("roll") : T("rollAttack");

    // Cards of the attacked: the response card (before / after the roll) and the result card
    // ("Cultist dodged!"). Everything on the attacker's side is the attack, ranged and damage cards.
    // The result card has no participant flag of its own, so it counts as "attacked" by elimination.
    const isCombatCard = !isSan && (/^CoC7Chat(Combat|Melee)/i.test(load?.as ?? "") || !!flagActor);
    const isResponder = load?.as === "CoC7ConCheck" || load?.participant === 1
      || (isCombatCard && !first && !isRanged && !isAttack && !isPostAttack && !isDamage);

    // --- Header: always the TOKEN name, as Foundry itself does (speaker alias). getSpeaker() lets
    // modules override the alias; the actor name may be an internal one ("WRONG") ---
    if (!first && actor) {
      const sender = el.querySelector(".message-sender");
      if (sender) {
        sender.textContent = token
          ? (ChatMessage.getSpeaker({ token }).alias || token.name)
          : tokenName(actor.uuid, actor.name);
      }
    }

    if (isSan && head && !head.dataset.ccRows) {
      head.dataset.ccRows = "1";   // also removes the two divider lines (CSS)
      const creature = head.querySelector(".right-portrait img");
      if (creature) {
        const row = document.createElement("div");
        row.className = "cc-row cc-att-target";
        const name = document.createElement("span");
        name.className = "cc-att-targettext";
        name.textContent = tokenName(load.sourceUuid, creature.dataset.tooltip ?? "");
        creature.classList.add("cc-att-portrait");
        if (load.sourceUuid) creature.dataset.actorUuid ??= load.sourceUuid;
        delete creature.dataset.tooltip;   // the name is written next to it
        row.append(name, creature);        // the original <img>, so its click handler survives
        head.replaceChildren(row);
      } else {
        head.classList.add("cc-hide");     // no creature: nothing to show
      }
    }

    if (!first && !isRanged && head && !head.dataset.ccRows) {
      const icon = [...head.querySelectorAll(".left-portrait img")].at(-1);
      const title = head.querySelector(".card-title");
      let target = head.querySelector(".right-portrait img");
      if (icon && title) {
        head.dataset.ccRows = "1";
        const desc = [...head.querySelectorAll(":scope > .coc7-chat-description")];
        const label = isResponder ? T("attacker") : L("CoC7.Target");
        const nameOf = (portrait) => {
          let a = null;
          try { a = fromUuidSync(portrait.dataset.actorUuid); } catch (e) { /* ignore */ }
          return tokenName(portrait.dataset.actorUuid, a?.name ?? portrait.dataset.tooltip ?? "");
        };

        // No target selected -> "None" + the mystery man
        if (!target) {
          target = document.createElement("img");
          target.src = "icons/svg/mystery-man-black.svg";
        }
        const noTarget = !target.dataset.actorUuid
          && /mystery-man/i.test(target.getAttribute("src") ?? "");
        targetName = noTarget ? T("noneSelected") : nameOf(target);

        const mk = (tag, cls, text) => {
          const n = document.createElement(tag);
          n.className = cls;
          if (text !== undefined) n.textContent = text;
          return n;
        };

        if (isAttack || isPostAttack || isPostDefense || isDamage) {
          let pctText, skillText, rowLabel = label, rowName = targetName;
          if (isAttack) {
            const m = PCT.exec(pctBtns[0].textContent.trim());
            pctText = m[2].replace(/\s+/g, "");
            skillText = m[1].trim();
            // Remember the skill actually chosen, for the card after the roll
            window._cocAtkSkill.set(message.id, skillText);
            if (window._cocAtkSkill.size > 200) window._cocAtkSkill.delete(window._cocAtkSkill.keys().next().value);
          } else if (isDamage) {
            // "Sledge hammer 1D8+DB" / "Damage" / "Target: Cultist"
            pctText = takes[2].trim();
            skillText = T("damage");
            rowLabel = L("CoC7.Target");
            // portrait name > name from the "takes" text > "None selected" ("deals" text names the attacker)
            rowName = !noTarget ? targetName : (dealsOnly ? targetName : takes[1].trim());
            takesLine.classList.add("cc-hide");
          } else {
            // Post-roll attack or response card: percentage from the flags
            const t = load?.dicePool?.threshold;
            pctText = t != null ? `${t}%` : "";
            skillText = isPostAttack
              // skill shown before the roll > skill from the flags > weapon's main skill
              ? (window._cocAtkSkill.get(message.id)
                 || flagSkill(load, actor)
                 || weaponSkill(load?.itemUuid))
              : (weaponSkill(load?.itemUuid) || (isPostDefense ? title.textContent.trim() : ""));
          }

          // Row 1: weapon icon | "Sledge hammer 77%" / "Fighting (Hammer)"
          const line1 = mk("span", "cc-att-line1");
          line1.append(mk("span", "cc-att-name", title.textContent.trim()));
          if (pctText) line1.append(" ", mk("span", "cc-att-pct", pctText));
          const text = mk("div", "cc-att-text");
          text.append(line1);
          if (skillText) text.append(mk("span", "cc-att-skill", skillText));
          icon.classList.add("cc-att-icon");
          const weapon = mk("div", "cc-row cc-att-weapon");
          weapon.append(icon, text);

          // Row 2: "Target: Cultist" + portrait, right aligned
          target.classList.add("cc-att-portrait");
          const tRow = mk("div", "cc-row cc-att-target");
          tRow.append(mk("span", "cc-att-targettext", `${rowLabel}: ${rowName}`), target);

          head.replaceChildren(weapon, tRow, ...desc);
        } else if (isDefense) {
          // Row 1: "Combat Response", left aligned
          const titleRow = mk("div", "cc-row cc-def-title");
          const line1 = mk("span", "cc-att-line1");
          line1.append(mk("span", "cc-att-name", T("combatResponse")));
          titleRow.append(line1);

          // Row 2: "Attacker: Mykola Petrenko" + portrait, right aligned
          target.classList.add("cc-att-portrait");
          const tRow = mk("div", "cc-row cc-att-target");
          tRow.append(mk("span", "cc-att-targettext", `${label}: ${targetName}`), target);

          head.replaceChildren(titleRow, tRow, ...desc);
        } else {
          // Old layout (damage cards, defender cards)
          const row = (image, text, cls) => {
            const r = mk("div", `cc-row ${cls}`);
            r.append(image, mk("span", "cc-row-text", text));   // move the original <img>, so its click handlers survive
            return r;
          };
          head.replaceChildren(
            row(target, `${label}: ${targetName}`, "cc-row-target"),
            row(icon, title.textContent.trim(), "cc-row-weapon"),
            ...desc
          );
        }
      }

      // The old "Target: Docker" line is now redundant
      const isTarget = (n) => isTargetLine(n.textContent);
      [...el.querySelectorAll(".message-content *")]
        .filter((n) => !n.closest(".cc-row") && isTarget(n) && ![...n.children].some(isTarget))
        .forEach((n) => n.classList.add("cc-hide"));
    }

    // --- Combat cards: buttons ---
    if (!first && !isRanged) {
      const buttons = [...el.querySelectorAll(".message-content button")];

      // Every active toggle button (Dodging, Critical, Impale, Surprised …) gets the same green style
      buttons.forEach((b) => b.classList.toggle("cc-pool-on",
        b.classList.contains("switched-on") || b.getAttribute("aria-pressed") === "true"));

      // Hide the "Combat" toggle
      const isCombat = (n) => same(n.textContent, L("CoC7.Combat"));
      [...el.querySelectorAll(".message-content *")]
        .filter((n) => !n.closest(".cc-row") && isCombat(n) && ![...n.children].some(isCombat))
        .forEach((n) => (n.closest("button, label, a") ?? n).classList.add("cc-hide"));

      // Attack / response button: "Fighting (Hammer): (77%)" -> "Roll attack" (attack card) or "Fighting (Hammer) 77%"
      const rollBtn = buttons.find((b) => !b.children.length && PCT.test(b.textContent.trim()));
      if (rollBtn) {
        const m = PCT.exec(rollBtn.textContent.trim());
        rollBtn.textContent = isAttack ? rollLabel : `${m[1]} ${m[2].replace(/\s+/g, "")}`;
        rollBtn.classList.add("cc-act-btn", "cc-roll-btn");
        if (isAttack) rollBtn.classList.add("cc-att-roll");
        rollBtn.parentElement?.classList.add("cc-btn-strip");
        const auto = buttons.find(isAutoBtn);
        if (auto) {
          auto.classList.add("cc-auto-btn");
          rollBtn.before(auto);
        }
      }

      buttons.filter((b) => b.dataset.action === "targetRoll").forEach((b) => {
        b.classList.add("cc-act-btn", "cc-roll-btn");
        b.parentElement?.classList.add("cc-btn-strip");
      });

      // Damage card (before rolling): compact "Critical", tidier "Roll damage" button
      buttons.filter(isCriticalBtn)
        .forEach((b) => b.classList.add("cc-auto-btn"));
      buttons.filter(isDamageRollBtn).forEach((b) => {
        b.textContent = b.textContent.trim()
          .replace(new RegExp(`^(${esc(L("CoC7.RollDamage"))}):\\s*`, "i"), "$1 ");
        b.classList.add("cc-act-btn", "cc-roll-btn");
        b.parentElement?.classList.add("cc-btn-strip");
        const up = b.parentElement?.parentElement;
        if (up && !up.classList.contains("message-content")) up.classList.add("cc-btn-strip");
      });

      // Damage card (after rolling): "Inflict pain" is the button to click, so give it the full size
      buttons.filter(isInflictBtn)
        .forEach((b) => b.classList.add("cc-act-btn", "cc-roll-btn", "cc-inflict"));

      // Damage card without a target: CoC7 swaps "Inflict pain" for an actor picker (applyValue)
      // that silently takes the selected token, usually the attacker himself. The card says
      // "Target: None selected", so no damage is applied at all.
      if (load?.as === "CoC7ChatDamage" && !load.targetUuid) {
        const NO_TARGET = T("noTargetDamage");
        buttons.filter((b) => b.dataset.action === "applyValue").forEach((b) => {
          b.classList.add("cc-no-target");
          b.setAttribute("aria-disabled", "true");
          b.dataset.tooltip = NO_TARGET;
        });
        // Capture phase on the card: runs before CoC7's own click listener on the button
        if (!el.dataset.ccNoTargetGuard) {
          el.dataset.ccNoTargetGuard = "1";
          el.addEventListener("click", (ev) => {
            if (!ev.target.closest?.("button[data-action='applyValue']")) return;
            ev.preventDefault();
            ev.stopImmediatePropagation();
            ui.notifications.warn(NO_TARGET);
          }, true);
        }
      }

      // Remove padding / margin / background from every wrapper between a button and the card body
      const flush = (from) => {
        for (let p = from; p && !p.matches(".message-content"); p = p.parentElement) {
          p.classList.add("cc-flush");
        }
      };

      // "Spend 10 luck to avoid negative consequences": same width and spacing as the boxes above
      buttons.filter((b) => ["luck", "useLuckForWeaponFailure"].includes(b.dataset.action)).forEach((b) => {
        b.classList.add("cc-wide-btn");
        flush(b.parentElement);
      });

      // Button groups -> 2-column grid, exactly as wide as the card body
      const gridify = (btns) => {
        if (!btns.length) return;
        let grid = commonAncestor(btns);
        // a single button sits in its own cell: climb through single-child wrappers
        while (grid?.parentElement && !grid.parentElement.matches(".message-content")
               && grid.parentElement.children.length === 1) grid = grid.parentElement;
        if (!grid || grid.matches(".message-content")) return;
        // wrappers between the buttons and the grid disappear (display: contents)
        btns.forEach((b) => {
          for (let p = b.parentElement; p && p !== grid; p = p.parentElement) {
            p.classList.add("cc-contents");
          }
        });
        grid.classList.add("cc-btn-grid");

        // Empty spacer elements would take grid cells and push the buttons into other columns
        const cells = (node) => [...node.children]
          .flatMap((c) => (c.classList.contains("cc-contents") ? cells(c) : [c]));
        cells(grid)
          .filter((c) => !c.matches("button") && !c.querySelector("button") && !c.textContent.trim())
          .forEach((c) => c.classList.add("cc-hide"));

        flush(grid.parentElement);
        alignToBody(el, grid);
      };

      // Response card: Dodging / No Response / Fighting Back / Maneuvering
      gridify(buttons.filter(isDefenseBtn));

      // Combined roll card: "Any" / "All" side by side (the active one is green via cc-pool-on)
      gridify(buttons.filter((b) => b.dataset.set === "combinedType"));

      // Combined roll card: "Roll !" like the other roll buttons
      buttons.filter((b) => b.dataset.action === "rollActor").forEach((b) => {
        b.textContent = T("roll");
        b.classList.add("cc-act-btn", "cc-roll-btn");
        b.parentElement?.classList.add("cc-btn-strip");
      });

      // Damage card (before rolling): "Critical" / "Impale", flush with "Roll damage"
      const dmgBtn = buttons.find(isDamageRollBtn);
      const critBtn = buttons.find(isCriticalBtn);
      const impBtn = buttons.find(isImpaleBtn);
      if (dmgBtn && critBtn) {
        const dmgGroup = [critBtn, impBtn].filter(Boolean);
        dmgGroup.forEach((b) => b.classList.add("cc-auto-btn"));
        gridify(dmgGroup);
      }

      // Sanity card, failed roll: go straight to "Roll Sanity Loss". The involuntary action is still
      // announced by the card's text ("You lost self-control for a moment"). One client only (the active GM)
      // presses CoC7's own button; without a GM the button stays.
      const step = isSan && game.users.activeGM
        ? el.querySelector("button[data-action='involuntaryActionPerformed']") : null;
      if (step) {
        step.classList.add("cc-hide");
        if (game.users.activeGM.id === game.user.id && !autoPerformed.has(message.id)) {
          autoPerformed.add(message.id);
          setTimeout(() => step.click(), 100);   // after CoC7 has attached its click handler
        }
        setTimeout(() => step.classList.remove("cc-hide"), 3000);   // show it again if that did not work
      }

      // Sanity card: every button like the other roll buttons, full width. CoC7 puts some in pairs
      // ("Reset creature's history" / "Keep creature's data"): stack them, half the width is too narrow
      if (isSan) {
        buttons.forEach((b) => {
          b.classList.add("cc-act-btn", "cc-roll-btn", "cc-san-btn");
          b.parentElement?.classList.add("cc-stack");
          flush(b.parentElement);
        });
      }
    }

    // --- Damage card (before rolling): armor belongs to the target -> move it into the header, below the target row ---
    if (isDamage && head) {
      const msg = el.querySelector(".message-content");
      const input = msg?.querySelector("input[type='number'], input[type='text']");
      const dmg = [...(msg?.querySelectorAll("button") ?? [])]
        .find(isDamageRollBtn);
      if (input && dmg && !head.contains(input)) {
        // The armor row = highest ancestor of the input that does not also hold the "Roll damage" button
        let row = input;
        while (row.parentElement && !row.parentElement.matches(".message-content")
               && !row.parentElement.contains(dmg)) row = row.parentElement;
        row.classList.add("cc-armor-row");
        head.append(row);
      }

      // After the roll the input is gone and only the text "Armor:5" remains: same place, same look
      const ARMOR = new RegExp(`^${esc(L("CoC7.Armor"))}\\s*:\\s*(?=\\d)`, "i");
      if (!dmg && msg) {
        const leaf = [...msg.querySelectorAll("*")].find((n) => !head.contains(n)
          && !n.children.length && ARMOR.test(n.textContent.trim()));
        if (leaf) {
          leaf.textContent = leaf.textContent.trim().replace(ARMOR, `${L("CoC7.Armor")}: `);
          const row = document.createElement("div");
          row.className = "cc-armor-row";
          row.append(leaf);
          head.append(row);
        }
      }
    }

    // --- Combat cards: bonus/penalty slider -> colored dice box ---
    if (!first && !isRanged) {
      const msg = el.querySelector(".message-content");
      const range = msg?.querySelector("input[type='range']");
      if (range && !range.closest(".cc-dice-box")) {
        const leaves = (re) => [...msg.querySelectorAll("*")]
          .filter((n) => !n.children.length && re.test(n.textContent.trim()));
        const min = Number(range.min || -2), max = Number(range.max || 2);
        const slider = Number(range.value);
        let current = slider;   // slider value the system knows about (range.value itself shows the total)

        // Outnumbered / Surprised each add 1 bonus die on top of the slider (net result, capped)
        const poolBtns = [...msg.querySelectorAll("button")]
          .filter((b) => ["outnumbered", "surprised"].includes(b.dataset.set));

        // Outnumbered / Surprised: tag the strip that holds both buttons (full width, see CSS)
        if (poolBtns.length) {
          let strip = poolBtns[0].parentElement;
          // buttons wrapped individually -> go one level up
          if (poolBtns.length > 1 && poolBtns[1].parentElement !== strip) strip = strip?.parentElement;
          if (strip && !strip.matches(".message-content")) strip.classList.add("cc-pool-strip");
        }

        // Active buttons get "cc-pool-on" (green in the CSS)
        const isOn = (b) => b.classList.contains("switched-on")
          || b.getAttribute("aria-pressed") === "true";
        poolBtns.forEach((b) => b.classList.toggle("cc-pool-on", isOn(b)));
        const nOn = poolBtns.filter(isOn).length;
        const clamp = (v) => Math.max(min, Math.min(max, v));
        const total = clamp(slider + nOn);

        // Hide the "2 bonus" box
        const tag = leaves(new RegExp(
          `^\\d+\\s+(${esc(L("CoC7.DiceModifierBonus"))}|${esc(L("CoC7.DiceModifierPenalty"))})`, "i"))[0];
        if (tag) {
          let h = tag;
          while (h.parentElement && h.parentElement.children.length === 1
                 && !h.parentElement.matches(".message-content")) h = h.parentElement;
          h.classList.add("cc-hide");
        }

        // Old slider container = highest ancestor without buttons
        let old = range;
        while (old.parentElement && !old.parentElement.matches(".message-content")
               && !old.parentElement.querySelector("button")) old = old.parentElement;

        // Build the box
        const { box, row } = diceBox(total, { min, max, dimBelow: min + nOn,   // not reachable while Outnumbered/Surprised are on
          tip: T("switchOffOutnumbered"), readonly: !canSlide });
        old.before(box);
        range.value = total;            // thumb shows the total (visual only, no event)
        // The native slider stays in the DOM (hidden) so the system still gets its events.
        box.append(range);
        range.style.setProperty("pointer-events", "none", "important");   // the box handles all clicks

        // Roll button: "Roll attack ◆◆ + ◆" like in the roll dialog
        const rb = msg.querySelector("button.cc-att-roll");
        if (rb) {
          const n = Math.abs(total);
          rb.innerHTML = `<span>${rollLabel}</span><span class="cc-btn-dice">${DIE}${DIE}</span>`
            + (n ? `<span class="cc-btn-sign">${total > 0 ? "+" : "−"}</span>`
                 + `<span class="cc-btn-dice">${DIE.repeat(n)}</span>` : "");
        }

        // Hide the old labels / "Additional Dice" heading
        const scope = old === range ? box.parentElement : old;
        if (old !== range) old.classList.add("cc-hide");
        const words = (...keys) => keys.map((k) => esc(L(k))).join("|");
        leaves(new RegExp(`^(${words("CoC7.AdditionalPoolModifier", "CoC7.PenaltyDice")})$`, "i"))
          .forEach((n) => n.classList.add("cc-hide"));
        [...(scope?.querySelectorAll("*") ?? [])]
          .filter((n) => !box.contains(n) && !n.children.length
                         && (same(n.textContent, L("CoC7.BonusDice")) || /^[−+-]?\d$/.test(n.textContent.trim()))
                         && !n.closest("button") && old === range)
          .forEach((n) => n.classList.add("cc-hide"));

        // Click anywhere in the box -> nearest value. Outnumbered/Surprised are
        // subtracted, so the total stays at the chosen value (max +2).
        if (canSlide) box.addEventListener("click", (ev) => {
          let best = 0, bestDist = Infinity;
          [...row.children].forEach((c, i) => {
            const r = c.getBoundingClientRect();
            const d = Math.abs(ev.clientX - (r.left + r.width / 2));
            if (d < bestDist) { bestDist = d; best = i; }
          });
          const want = min + best;
          const next = clamp(want - nOn);
          if (next === current) return;   // already selected: no redundant system update
          if (!game.user.isGM) {   // the card is redrawn once the Keeper's client has saved it
            game.socket.emit(SOCKET, { type: "slider", userId: game.user.id, messageId: message.id, value: next });
            return;
          }
          current = next;
          range.value = next;
          range.dispatchEvent(new Event("input", { bubbles: true }));
          range.dispatchEvent(new Event("change", { bubbles: true }));
        });
      }
    }

    let author = message.author ?? message.user;
    // Combat cards (attack, response, damage) and CON checks: the color of the user who plays the acting
    // character (its active owning player, else the Keeper). The card's author is only the user whose
    // client created the card, or who rolled last, so it can be the wrong one before the roll.
    if (load?.as === "CoC7ConCheck" || isSan || /^CoC7Chat(Combat|Melee|Ranged|Damage)/i.test(load?.as ?? "")) {
      let doc = null;
      try { doc = fromUuidSync(load.actorUuid ?? load.attackerUuid ?? message.speaker?.actor); } catch (e) { /* ignore */ }
      const responder = doc?.actor ?? doc ?? actor;
      author = game.users?.find?.((u) => u.active && !u.isGM && responder?.testUserPermission?.(u, "OWNER"))
        ?? game.users?.activeGM ?? game.users?.find?.((u) => u.isGM) ?? author;
    }

    // Combined / opposed cards are created by the Keeper's client, so the author is the GM.
    // The Keeper who created the card keeps his OWN user color and name. Everybody else sees the card in
    // the color of the player whose character acts (first participant), from the start.
    // (A card that a player started was created by the Keeper's client too: the module marks it.)
    const ownCard = !!message.author?.id && message.author.id === game.user?.id
      && !message.flags?.[MODULE_ID]?.startedByPlayer;
    if (!ownCard && author?.isGM && (isCombined || first)) {
      let who = actor;
      if (first) {
        const u = first.querySelector("[data-actor-uuid]")?.dataset.actorUuid;
        let d = null;
        try { d = u ? fromUuidSync(u) : null; } catch (e) { /* ignore */ }
        who = d?.actor ?? d ?? null;
      }
      const owners = who ? game.users.filter((u) => !u.isGM && who.testUserPermission?.(u, "OWNER")) : [];
      author = owners.find((u) => u.active) ?? owners[0] ?? author;
    }

    // Absolute URL: a relative path inside a CSS variable is resolved against the stylesheet's folder
    if (img) el.style.setProperty("--cc-img", `url(${JSON.stringify(new URL(img, document.baseURI).href)})`);
    if (author?.name) el.style.setProperty("--cc-player", JSON.stringify(author.name));
    const userColor = author?.color ? author.color.css ?? String(author.color) : null;
    if (userColor) el.style.setProperty("--cc-color", userColor);
    // The Keeper's single color replaces the user color in the header only
    const headerColor = singleHeaderColor();
    if (headerColor) el.style.setProperty("--cc-head-color", headerColor);
    else el.style.removeProperty("--cc-head-color");
    // Light header color -> dark header text
    const lum = luminance(headerColor ?? userColor);
    el.classList.toggle("cc-light-header", lum !== null && lum > 0.4);
    el.classList.add("cc-card");
    // Opposed cards show the portraits in the body, so no avatar in the header
    el.classList.toggle("cc-has-img", !!img && !first);

    // --- Flavor text: "Skill check (80%) - difficulty" -> "Skill 80%" + "difficulty" ---
    const flavor = el.querySelector(".flavor-text");
    const content = el.querySelector(".message-content");
    if (flavor && content && !flavor.dataset.ccDone) {
      flavor.dataset.ccDone = "1";
      const m = flavor.textContent.trim()
        .match(/^(.*?)\s*\((\d+\s*%)\)\s*(?:[-–—]\s*(.*))?$/);
      if (isCombined) {
        // "Combined roll card (Any)" -> "Combined roll"
        const line1 = document.createElement("span");
        line1.className = "cc-skill";
        const name = document.createElement("span");
        name.className = "cc-name";
        name.textContent = T("combinedRoll");
        line1.append(name);
        flavor.replaceChildren(line1);

        // Once the card is closed the Any/All buttons are gone: show the rule as a subtitle
        const rule = { any: T("anyRule"), all: T("allRule") }[load?.combinedType];
        if (rule && !el.querySelector("button[data-set='combinedType']")) {
          const line2 = document.createElement("span");
          line2.className = "cc-diff";
          line2.textContent = rule;
          flavor.append(line2);
        }
      } else if (m) {
        // drop the word "check": whatever follows {name} in CoC7's "{name} check ({value}%) …"
        const word = L("CoC7.CheckResult").match(/\{name\}\s*([^({]*)/)?.[1].trim();
        const skill = (word ? m[1].replace(new RegExp(`\\s+${esc(word)}$`, "i"), "") : m[1]).trim();

        const line1 = document.createElement("span");
        line1.className = "cc-skill";
        const name = document.createElement("span");
        name.className = "cc-name";
        name.textContent = skill;
        const pct = document.createElement("span");
        pct.className = "cc-pct";
        pct.textContent = m[2].replace(/\s+/g, "");
        line1.append(name, " ", pct);
        flavor.replaceChildren(line1);

        if (m[3]) {
          const line2 = document.createElement("span");
          line2.className = "cc-diff";
          line2.textContent = m[3].trim();
          flavor.append(line2);
        }
      }
      content.prepend(flavor);   // move out of the colored header
    }

    // --- Combat cards: "17 HARD SUCCESS" -> colored label + neutral number, like skill cards ---
    if (!first) {
      const levels = successLevels();
      const RES = new RegExp(`^(\\d+)\\s+(${levels.map((x) => esc(x.text)).join("|")})$`, "i");
      const hit = (n) => RES.test(n.textContent.trim().replace(/\s+/g, " "));
      const boxes = [...el.querySelectorAll(".message-content *")].filter(
        (n) => hit(n) && ![...n.children].some(hit) && !n.classList.contains("cc-result")
      );
      for (const box of boxes) {
        const m = RES.exec(box.textContent.trim().replace(/\s+/g, " "));
        const found = levels.find((x) => same(x.text, m[2]));
        const label = document.createElement("div");
        label.className = `cc-res-label cc-res-${found.level}`;
        label.textContent = found.text;
        const num = document.createElement("div");
        num.className = "cc-res-num";
        num.textContent = m[1];
        box.classList.add("cc-result");
        box.replaceChildren(label, num);
      }
    }

    // --- Sanity card: one colored result only. Once the INT check is there, the SAN result turns neutral ---
    if (load?.as === "CoC7SanCheckCard") {
      const rolls = [...el.querySelectorAll(".message-content .dice-roll.no-dice-formula")];
      rolls.forEach((r, i) => r.classList.toggle("cc-old-result", i < rolls.length - 1));
    }

    // --- Combined roll: overall "Success" / "Failure" box ---
    // Some views get no (or an empty) overall result from the system: work it out from the single rolls and
    // the rule of the card (any / all rolls must succeed).
    if (isCombined && content && !content.querySelector(".cc-total")) {
      const sysTotal = content.querySelector(":scope > .dice-roll > .dice-total");
      const hasSys = !!sysTotal && sysTotal.textContent.trim() !== "";
      if (!hasSys) {
        // rule: from the flags, else from the active Any / All button
        let rule = String(load?.combinedType ?? "").toLowerCase();
        if (rule !== "any" && rule !== "all") {
          const on = [...content.querySelectorAll("button[data-set='combinedType']")]
            .find((b) => b.classList.contains("switched-on") || b.classList.contains("cc-pool-on")
              || b.getAttribute("aria-pressed") === "true");
          rule = !on ? "" : same(on.textContent, L("CoC7.All")) ? "all"
            : same(on.textContent, L("CoC7.Any")) ? "any" : "";
        }
        // result of every single roll (class names + text, so it works with any markup)
        const rows = [...content.querySelectorAll(".coc7-group-actor-roll .dice-result")];
        const nodes = rows.length ? rows : [...content.querySelectorAll(".coc7-group-actor-roll .dice-total")];
        const verdict = (n) => {
          const txt = [n, ...n.querySelectorAll("*")]
            .map((x) => String(x.className?.baseVal ?? x.className ?? "")).join(" ") + " " + n.textContent;
          // class names are English in every language, the visible text is not
          const has = (lv) => successLevels().some((x) => lv.includes(x.level)
            && txt.toLowerCase().includes(x.text.toLowerCase()));
          if (/fail|fumble/i.test(txt) || has(["failure", "fumble"])) return false;
          if (/success|critical|extreme|hard|regular/i.test(txt) || has(["critical", "extreme", "hard", "regular"])) return true;
          return null;
        };
        const ok = nodes.map(verdict).filter((v) => v !== null);
        // still waiting for a roll ("-" placeholder or the Roll button)?
        const pending = [...content.querySelectorAll(".coc7-faux-button")]
          .some((f) => {
            const x = f.textContent.trim();
            return /^[-−–]?$/.test(x) || same(x, T("roll")) || same(x, T("waitingOnGM"))
              || x.startsWith(L("CoC7.WaitingOnUser"));
          })
          || !!content.querySelector("button[data-action='rollActor']");
        if (ok.length && !pending && (rule === "any" || rule === "all")) {
          const win = rule === "any" ? ok.some(Boolean) : ok.every(Boolean);
          const total = document.createElement("div");
          total.className = `cc-total ${win ? "cc-total-success" : "cc-total-failure"}`;
          total.textContent = win ? L("CoC7.Success") : L("CoC7.Failure");
          sysTotal?.classList.add("cc-hide");   // an empty system box would only leave a gap
          const closeBlock = content.querySelector("button[data-set='cardOpen']")?.closest(".keeper-only-block");
          if (closeBlock) closeBlock.before(total); else content.append(total);
        }
      }
    }

    // --- Attacked's melee cards: no skill description ("Allows an investigator ...", with its
    // headings such as "Opposing skill/difficulty level") ---
    // The markup is not known, so find the description by its long plain text / its headings and hide
    // the whole block that holds them. Result sentences ("X dodged!") are short or match the result
    // words, the skill name / tags / buttons / boxes are neither long text nor headings.
    if (!first && !isRanged && isResponder && content && load?.as !== "CoC7ConCheck") {   // (the response card before the roll counts as isAttack: it has one % button)
      const sentences = ["CoC7.DodgeSuccess", "CoC7.ManeuverSuccess", "CoC7.AttackSuccess"]
        .map((k) => L(k).replace("{name}", "").trim()).filter(Boolean).map(esc);
      const RESULT = new RegExp(
        [...sentences, "dodged", "fought back", "maneuver", "succe", "fail"].join("|"), "i");
      const skip = ".cc-row, button, .cc-result, .cc-dice-box, .cc-hide, .tag, .flavor-text";
      // Known markup: the description text sits in .coc7-chat-description > .overflowable
      // (the tags next to it stay)
      content.querySelectorAll(".coc7-chat-description > .overflowable").forEach((n) => n.classList.add("cc-hide"));
      const triggers = [...content.querySelectorAll("h1, h2, h3, h4, h5, h6")]
        .filter((n) => !n.closest(skip));
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent.replace(/\s+/g, " ").trim();
        if (t.length < 50) continue;
        if (t.length < 90 && RESULT.test(t)) continue;
        if (n.parentElement && !n.parentElement.closest(skip)) triggers.push(n.parentElement);
      }
      // Something worth keeping inside the block (result, boxes, buttons, rows)?
      const KEEP = "button, input, .cc-row, .cc-result, .cc-dice-box, .cc-res-label, .dice-roll, .dice-result, .dice-total, .dice-formula";
      const isDescBlock = (n) => /descr/i.test(n.className?.toString?.() ?? "");
      const blocks = new Set();
      triggers.forEach((t) => {
        let p = t, best = null;
        while (p.parentElement && p.parentElement !== content && !p.parentElement.matches(".coc7-chat-header")) {
          p = p.parentElement;
          if (p.querySelector(KEEP)) break;
          if (isDescBlock(p)) { best = p; break; }
          best = p;           // highest wrapper without anything to keep
        }
        blocks.add(best ?? t);
      });
      blocks.forEach((blk) => {
        if (blk === content) return;   // (no isConnected check: the card is not in the page yet)
        // the tags ("Dodging") stay: move them out of the hidden block
        blk.querySelectorAll(".coc7-tags").forEach((tags) => blk.after(tags));
        blk.classList.add("cc-hide");
      });
    }

    applyPortraits(el);
    addItemTitle(el, message, load);
    // CoC7 only listens to a button if its parent names an actor this user owns (set after all moves)
    el.querySelectorAll("button[data-cc-restored]").forEach((b) => {
      b.parentElement.dataset.actorUuid = load.actorUuid ?? load.attackerUuid;
    });
  });
})();

  // Combined / opposed cards that a player starts are created by the Keeper's client on request.
  // Mark them, so the Keeper's view can tell them from the cards he started himself.
  if (game.user.isGM) {
    const CARD_OF = {
      chatCombinedMessageNew: "CoC7ChatCombinedMessage", chatCombinedMessageJoin: "CoC7ChatCombinedMessage",
      chatOpposedMessageNew: "CoC7ChatOpposedMessage", chatOpposedMessageJoin: "CoC7ChatOpposedMessage"
    };
    let requests = [];
    if (window._cocSocketHandler) game.socket.off("system.CoC7", window._cocSocketHandler);
    window._cocSocketHandler = (data) => {
      // A request that arrives over the socket always comes from another user
      if (data?.listener !== game.user.id || !CARD_OF[data.type]) return;
      requests.push({ as: CARD_OF[data.type], time: Date.now() });
    };
    game.socket.on("system.CoC7", window._cocSocketHandler);
    if (window._cocMarkHook) Hooks.off("preCreateChatMessage", window._cocMarkHook);
    window._cocMarkHook = Hooks.on("preCreateChatMessage", (message, data, options, userId) => {
      if (userId !== game.user.id) return;
      requests = requests.filter((r) => Date.now() - r.time < 15000);
      const i = requests.findIndex((r) => r.as === message.flags?.CoC7?.load?.as);
      if (i < 0) return;
      requests.splice(i, 1);
      message.updateSource({ [`flags.${MODULE_ID}.startedByPlayer`]: true });
    });
  }

  // "Disregard ammo count": CoC7 then lets the Roll button appear and queues multiple shots / full auto
  // correctly, but a single shot or burst is still capped at min(ammo, bullets). With 0 ammo a hit has
  // 0 bullets and "Roll damage" does nothing. When the card is saved, raise such a shot to the bullets it
  // normally fires (1, or the weapon's burst size). The weapon's ammo is not touched.
  if (window._cocAmmoHook) Hooks.off("preUpdateChatMessage", window._cocAmmoHook);
  window._cocAmmoHook = Hooks.on("preUpdateChatMessage", (message, changes) => {
    if (!disregardAmmo()) return;
    const get = (k) => foundry.utils.getProperty(changes, `flags.CoC7.load.${k}`)
      ?? changes[`flags.CoC7.load.${k}`] ?? message.flags?.CoC7?.load?.[k];
    const shots = foundry.utils.getProperty(changes, "flags.CoC7.load.shots") ?? changes["flags.CoC7.load.shots"];
    if (!Array.isArray(shots) || !shots.length) return;
    if (get("as") !== "CoC7ChatCombatRanged" || !get("weaponRolled") || get("fullAuto") || get("multipleShots")) return;
    let item = null;
    try { item = fromUuidSync(get("itemUuid")); } catch (e) { /* ignore */ }
    const burst = get("burst") ? Number(item?.system?.usesPerRound?.burst || 1) : 1;
    const bullets = Number.isFinite(burst) && burst > 0 ? burst : 1;
    for (const shot of shots) {
      if (Number(shot.bulletsShot) < bullets) shot.bulletsShot = bullets;
    }
  });

  // The chat log was drawn before "ready": redraw the messages that are already there
  (async () => {
    for (const message of game.messages.contents) {
      if (!document.querySelector(`.chat-message[data-message-id="${message.id}"]`)) continue;
      await ui.chat.updateMessage(message);
    }
  })();
});
